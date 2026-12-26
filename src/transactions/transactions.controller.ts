import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { TierGuard } from '../auth/guards/tier.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from '../users/entities/user.entity';
import {
  ApiErrorResponseDto,
  AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION,
} from '../common/errors/api-error-response.dto';
import { ApiUuidParam } from '../common/decorators/api-uuid-param.decorator';
import { ApiPaginatedResponse } from '../common/decorators/api-paginated-response.decorator';
import { Paginated } from '../common/dto/paginated-response.dto';
import { TransactionsService } from './transactions.service';
import { TransactionMapper } from './transaction.mapper';
import { CreateTransactionDto } from './dto/create-transaction.dto';
import { UpdateTransactionDto } from './dto/update-transaction.dto';
import { QueryTransactionsDto } from './dto/query-transactions.dto';
import { LEDGER_INSTALLMENT_STATUS_RULE } from '../installments/dto/installment-response.dto';
import {
  TransactionDetailResponseDto,
  TransactionResponseDto,
} from './dto/transaction-response.dto';

const ERR = ApiErrorResponseDto;
const NOT_OWNER = 'ACCESS_DENIED: transação de outro usuário';
const NOT_FOUND = 'TRANSACTION_NOT_FOUND: transação inexistente';
// POST/PATCH releem o detalhe depois do commit, fora da trava: exclusão concorrente nesse
// intervalo (corrida rara, aceita — api-contract.md) responde 404 embora a escrita tenha ocorrido
const REREAD_NOT_FOUND =
  'TRANSACTION_NOT_FOUND: transação excluída por outra requisição entre a gravação e a ' +
  'releitura do detalhe (a escrita aconteceu; corrida rara)';
const INVALID_ID = 'VALIDATION_FAILED / BAD_REQUEST: corpo inválido ou id não-UUID';
const CONFLICT = 'CONCURRENT_UPDATE: conflito com outra requisição simultânea; tente de novo';
// `enumName` descarta a description da propriedade no OpenAPI ($ref): a regra fica na operação
const PAYMENT_METHOD_RULE =
  'paymentMethod: com cardId só credit_card (padrão; outra forma → 422 ' +
  'CARD_REQUIRES_CREDIT_CARD_METHOD); sem cardId pix (padrão), cash, debit, transfer ou boleto ' +
  '(credit_card → 422 CREDIT_CARD_METHOD_REQUIRES_CARD). Na entrada (POST), paymentMethod null = ' +
  'omitido (C28). Só na resposta, null = transação legada sem forma informada.';
const PAYMENT_METHOD_NULL_RULE = 'paymentMethod null = transação legada sem forma informada.';
const INSTALLMENT_STATUS_RULE = `installments[].status: ${LEDGER_INSTALLMENT_STATUS_RULE}.`;

@ApiTags('transactions')
@ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
// Sem @RequiresTier na classe: transações simples são BASIC. A exigência de INTERMEDIATE
// para cartão/parcelas e de PREMIUM para splits é aplicada no service.
@UseGuards(AuthGuard, TierGuard)
@Controller('transactions')
export class TransactionsController {
  constructor(private readonly transactionsService: TransactionsService) {}

  @Post()
  @ApiOperation({
    summary: 'Cria uma transação (com cardId: compra no cartão com parcelas, D29)',
    description:
      `${PAYMENT_METHOD_RULE} Responde o detalhe (itens, parcelas e splits), lido depois de ` +
      `gravar. ${INSTALLMENT_STATUS_RULE}`,
  })
  @ApiCreatedResponse({ type: TransactionDetailResponseDto })
  @ApiBadRequestResponse({
    type: ERR,
    description:
      'VALIDATION_FAILED: corpo inválido (ex.: totalAmountCents não inteiro); ' +
      'TRANSACTION_INVALID_CARD: cartão inexistente ou de outro usuário (genérico, D30)',
  })
  @ApiForbiddenResponse({
    type: ERR,
    description:
      'PLAN_REQUIRED (details.requiredPlan = intermediate): cardId exige o plano de cartões',
  })
  @ApiNotFoundResponse({ type: ERR, description: REREAD_NOT_FOUND })
  @ApiConflictResponse({ type: ERR, description: `${CONFLICT} (compra no cartão)` })
  @ApiUnprocessableEntityResponse({
    type: ERR,
    description:
      'ITEMS_TOTAL_MISMATCH (Σ itens ≠ total), INSTALLMENTS_REQUIRE_CARD, ' +
      'CARD_REQUIRES_CREDIT_CARD_METHOD, CREDIT_CARD_METHOD_REQUIRES_CARD, CARD_ARCHIVED (D12) ou ' +
      'TOTAL_LESS_THAN_INSTALLMENTS (total em centavos < nº de parcelas, D29)',
  })
  async create(
    @CurrentUser() user: User,
    @Body() dto: CreateTransactionDto,
  ): Promise<TransactionDetailResponseDto> {
    const saved = await this.transactionsService.create(user.id, user.plan, dto);
    return this.detail(saved.id, user.id);
  }

  @Get()
  @ApiOperation({
    summary: 'Lista as transações (resumo, paginado, mais recentes primeiro)',
    description: PAYMENT_METHOD_NULL_RULE,
  })
  @ApiPaginatedResponse(TransactionResponseDto)
  @ApiBadRequestResponse({
    type: ERR,
    description: 'VALIDATION_FAILED: filtro inválido (ex.: dateFrom fora de YYYY-MM-DD)',
  })
  async findAll(
    @CurrentUser() user: User,
    @Query() query: QueryTransactionsDto,
  ): Promise<Paginated<TransactionResponseDto>> {
    const page = await this.transactionsService.findAll(user.id, query);
    return { ...page, data: page.data.map((tx) => TransactionMapper.toDto(tx)) };
  }

  @Get(':id')
  @ApiUuidParam()
  @ApiOperation({
    summary: 'Detalha uma transação com itens, parcelas (status derivado) e splits',
    description: `${PAYMENT_METHOD_NULL_RULE} ${INSTALLMENT_STATUS_RULE}`,
  })
  @ApiOkResponse({ type: TransactionDetailResponseDto })
  @ApiBadRequestResponse({ type: ERR, description: 'BAD_REQUEST: id não-UUID' })
  @ApiForbiddenResponse({ type: ERR, description: NOT_OWNER })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  findOne(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TransactionDetailResponseDto> {
    return this.detail(id, user.id);
  }

  @Patch(':id')
  @ApiUuidParam()
  @ApiOperation({
    summary: 'Edita uma transação (valor/data recalculam as parcelas, D24/D26)',
    description:
      'paymentMethod só troca entre formas à vista (pix, cash, debit, transfer, boleto); compra ' +
      'no cartão (credit_card) não troca de forma e nenhuma vira credit_card ' +
      '(PAYMENT_METHOD_CHANGE_NOT_ALLOWED). Responde o detalhe, lido depois de gravar. ' +
      INSTALLMENT_STATUS_RULE,
  })
  @ApiOkResponse({ type: TransactionDetailResponseDto })
  @ApiBadRequestResponse({ type: ERR, description: INVALID_ID })
  @ApiForbiddenResponse({ type: ERR, description: NOT_OWNER })
  @ApiNotFoundResponse({
    type: ERR,
    description:
      `${NOT_FOUND}; ${REREAD_NOT_FOUND}; ` +
      'CARD_NOT_FOUND: cartão da compra não encontrado no recálculo',
  })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  @ApiUnprocessableEntityResponse({
    type: ERR,
    description:
      'ITEMS_TOTAL_MISMATCH / SPLITS_EXCEED_TOTAL (itens ou splits ≠ novo total), ' +
      'TOTAL_LESS_THAN_INSTALLMENTS (D29), PURCHASE_COVERED_IN_CLOSED_INVOICE (D20), ' +
      'PURCHASE_DATE_IN_CLOSED_INVOICE (D24), CARD_REQUIRED_FOR_RECALC (legado sem cartão) ou ' +
      'PAYMENT_METHOD_CHANGE_NOT_ALLOWED',
  })
  async update(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTransactionDto,
  ): Promise<TransactionDetailResponseDto> {
    await this.transactionsService.update(id, user.id, dto);
    return this.detail(id, user.id);
  }

  @Delete(':id')
  @ApiUuidParam()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Exclui uma transação (bloqueada com split pendente)' })
  @ApiNoContentResponse({ description: 'Transação excluída (com itens, parcelas e splits)' })
  @ApiBadRequestResponse({ type: ERR, description: 'BAD_REQUEST: id não-UUID' })
  @ApiForbiddenResponse({ type: ERR, description: NOT_OWNER })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  @ApiConflictResponse({
    type: ERR,
    description: `TRANSACTION_HAS_PENDING_SPLITS: alguém ainda deve parte da transação; ${CONFLICT}`,
  })
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.transactionsService.remove(id, user.id);
  }

  /**
   * Detalhe (C6) lido **depois** que a escrita commitou — fora da trava/transação dela: o razão
   * (status das parcelas) é lido no snapshot próprio de `findDetail`. Splits com o contato
   * resumido: sem telefone nem userId.
   */
  private async detail(id: string, userId: string): Promise<TransactionDetailResponseDto> {
    const { transaction, installmentStates } = await this.transactionsService.findDetail(
      id,
      userId,
    );
    return TransactionMapper.toDetailDto(transaction, installmentStates);
  }
}
