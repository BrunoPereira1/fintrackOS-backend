import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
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
import { InstallmentsService } from './installments.service';
import { InstallmentMapper } from './installment.mapper';
import { QueryInstallmentsDto } from './dto/query-installments.dto';
import { UpdateInstallmentDto } from './dto/update-installment.dto';
import {
  InstallmentResponseDto,
  LEDGER_INSTALLMENT_STATUS_RULE,
} from './dto/installment-response.dto';

const ERR = ApiErrorResponseDto;
// `enumName` descarta a description da propriedade no OpenAPI ($ref): a regra fica na operação
const STATUS_RULE = `status: ${LEDGER_INSTALLMENT_STATUS_RULE}.`;
const NOT_FOUND = 'INSTALLMENT_NOT_FOUND: parcela inexistente ou de outro usuário';
const INVALID_ID = 'VALIDATION_FAILED / BAD_REQUEST: id não-UUID ou corpo inválido';

@ApiTags('installments')
@ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
// Sem plano mínimo: parcelas só existem se o usuário já teve cartão (INTERMEDIATE). Rebaixado
// continua lendo. Status derivado do razão da fatura; o PATCH só vale para órfã legada (D18).
@UseGuards(AuthGuard, TierGuard)
@Controller('installments')
export class InstallmentsController {
  constructor(private readonly installmentsService: InstallmentsService) {}

  @Get()
  @ApiOperation({
    summary: 'Lista as parcelas (status derivado do razão da fatura, paginado, por vencimento)',
    description:
      'cardId inexistente ou de outro usuário → 200 com lista vazia (D28). dateFrom/dateTo ' +
      `filtram o vencimento. ${STATUS_RULE}`,
  })
  @ApiPaginatedResponse(InstallmentResponseDto)
  @ApiBadRequestResponse({
    type: ERR,
    description: 'VALIDATION_FAILED: filtro inválido (ex.: dateFrom fora de YYYY-MM-DD)',
  })
  async findAll(
    @CurrentUser() user: User,
    @Query() query: QueryInstallmentsDto,
  ): Promise<Paginated<InstallmentResponseDto>> {
    const page = await this.installmentsService.findAll(user.id, query);
    return { ...page, data: page.data.map((i) => InstallmentMapper.toDto(i)) };
  }

  @Get(':id')
  @ApiUuidParam()
  @ApiOperation({
    summary: 'Detalha uma parcela com status e valores derivados do razão',
    description: STATUS_RULE,
  })
  @ApiOkResponse({ type: InstallmentResponseDto })
  @ApiBadRequestResponse({ type: ERR, description: INVALID_ID })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  async findOne(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<InstallmentResponseDto> {
    return InstallmentMapper.toDto(await this.installmentsService.findOne(id, user.id));
  }

  /** Marca paga/pendente só parcela órfã legada (transação sem cartão — D18). */
  @Patch(':id')
  @ApiUuidParam()
  @ApiOperation({
    summary: 'Marca o status de uma parcela órfã legada (D18)',
    description: `Só parcela sem cartão; parcela de cartão é paga na fatura (D4). ${STATUS_RULE}`,
  })
  @ApiOkResponse({ type: InstallmentResponseDto })
  @ApiBadRequestResponse({
    type: ERR,
    description: `${INVALID_ID} (status ausente, null ou fora de pending/paid/overdue)`,
  })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  @ApiUnprocessableEntityResponse({
    type: ERR,
    description:
      'CARD_INSTALLMENT_PAID_VIA_INVOICE: parcela de cartão; registre o pagamento na fatura ' +
      '(POST /v1/cards/:cardId/invoices/:month/payments)',
  })
  async update(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateInstallmentDto,
  ): Promise<InstallmentResponseDto> {
    return InstallmentMapper.toDto(await this.installmentsService.update(id, user.id, dto));
  }
}
