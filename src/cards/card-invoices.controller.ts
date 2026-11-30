import {
  Body,
  Controller,
  Delete,
  HttpCode,
  HttpStatus,
  Param,
  Post,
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
import { CardInvoicesService } from './card-invoices.service';
import { CardInvoiceEntryParamsDto, CardInvoiceParamsDto } from './dto/card-invoice-params.dto';
import { CreateInvoicePaymentDto } from '../invoices/dto/create-invoice-payment.dto';
import { CreateInvoiceChargeDto } from '../invoices/dto/create-invoice-charge.dto';
import {
  InvoiceChargeResponseDto,
  InvoicePaymentResponseDto,
} from '../invoices/dto/invoice-entry-response.dto';

const ERR = ApiErrorResponseDto;
const NOT_OWNER = 'ACCESS_DENIED: cartão de outro usuário';
const CONFLICT = 'CONCURRENT_UPDATE: conflito com outra requisição simultânea; tente de novo';
const NOT_ACCEPTING =
  'INVOICE_NOT_ACCEPTING_ENTRIES: só a fatura aberta atual ou uma já fechada aceita lançamento (D9)';
const BAD_PARAMS = 'VALIDATION_FAILED: cardId/id não-UUID ou month fora de YYYY-MM';

// Sem @RequiresTier: pagar, lançar encargo e desfazer valem para qualquer plano (D8 — sem isso
// o razão do rebaixado fica errado). A posse do cartão é verificada sob trava no service.
// Cartão arquivado também aceita (D12), então CARD_ARCHIVED nunca sai destas rotas.
@ApiTags('cards')
@ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
@UseGuards(AuthGuard, TierGuard)
@Controller('cards/:cardId/invoices/:month')
export class CardInvoicesController {
  constructor(private readonly cardInvoicesService: CardInvoicesService) {}

  /** Pagamento (parcial, total ou a maior) da fatura que vence em `month` (D2, D7, D9). */
  @Post('payments')
  @ApiOperation({
    summary: 'Registra pagamento (parcial, total ou a maior) da fatura que vence em month',
  })
  @ApiCreatedResponse({ type: InvoicePaymentResponseDto })
  @ApiBadRequestResponse({
    type: ERR,
    description: `${BAD_PARAMS} ou corpo inválido; PAYMENT_DATE_IN_FUTURE: paidOn depois de hoje (D7)`,
  })
  @ApiForbiddenResponse({ type: ERR, description: NOT_OWNER })
  @ApiNotFoundResponse({ type: ERR, description: 'CARD_NOT_FOUND: cartão inexistente' })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  @ApiUnprocessableEntityResponse({ type: ERR, description: NOT_ACCEPTING })
  addPayment(
    @CurrentUser() user: User,
    @Param() params: CardInvoiceParamsDto,
    @Body() dto: CreateInvoicePaymentDto,
  ): Promise<InvoicePaymentResponseDto> {
    return this.cardInvoicesService.addPayment(params.cardId, user.id, params.month, dto);
  }

  @Delete('payments/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Desfaz um pagamento de fatura (sempre permitido, D8)' })
  @ApiNoContentResponse({ description: 'Pagamento removido' })
  @ApiBadRequestResponse({ type: ERR, description: BAD_PARAMS })
  @ApiForbiddenResponse({ type: ERR, description: NOT_OWNER })
  @ApiNotFoundResponse({
    type: ERR,
    description:
      'CARD_NOT_FOUND: cartão inexistente; INVOICE_PAYMENT_NOT_FOUND: pagamento inexistente nesse cartão/mês',
  })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  removePayment(
    @CurrentUser() user: User,
    @Param() params: CardInvoiceEntryParamsDto,
  ): Promise<void> {
    return this.cardInvoicesService.removePayment(params.cardId, user.id, params.month, params.id);
  }

  /** Encargo (juros/IOF/multa/mora) informado pelo usuário (D3, D9). */
  @Post('charges')
  @ApiOperation({ summary: 'Lança encargo (juros/IOF/multa/mora) na fatura que vence em month' })
  @ApiCreatedResponse({ type: InvoiceChargeResponseDto })
  @ApiBadRequestResponse({ type: ERR, description: `${BAD_PARAMS} ou corpo inválido` })
  @ApiForbiddenResponse({ type: ERR, description: NOT_OWNER })
  @ApiNotFoundResponse({ type: ERR, description: 'CARD_NOT_FOUND: cartão inexistente' })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  @ApiUnprocessableEntityResponse({ type: ERR, description: NOT_ACCEPTING })
  addCharge(
    @CurrentUser() user: User,
    @Param() params: CardInvoiceParamsDto,
    @Body() dto: CreateInvoiceChargeDto,
  ): Promise<InvoiceChargeResponseDto> {
    return this.cardInvoicesService.addCharge(params.cardId, user.id, params.month, dto);
  }

  @Delete('charges/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Desfaz um encargo de fatura (sempre permitido, D8)' })
  @ApiNoContentResponse({ description: 'Encargo removido' })
  @ApiBadRequestResponse({ type: ERR, description: BAD_PARAMS })
  @ApiForbiddenResponse({ type: ERR, description: NOT_OWNER })
  @ApiNotFoundResponse({
    type: ERR,
    description:
      'CARD_NOT_FOUND: cartão inexistente; INVOICE_CHARGE_NOT_FOUND: encargo inexistente nesse cartão/mês',
  })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  removeCharge(
    @CurrentUser() user: User,
    @Param() params: CardInvoiceEntryParamsDto,
  ): Promise<void> {
    return this.cardInvoicesService.removeCharge(params.cardId, user.id, params.month, params.id);
  }
}
