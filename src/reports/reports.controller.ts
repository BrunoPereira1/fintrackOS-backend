import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { TierGuard } from '../auth/guards/tier.guard';
import { RequiresTier } from '../auth/decorators/requires-tier.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Plan } from '../users/enums/plan.enum';
import { User } from '../users/entities/user.entity';
import {
  ApiErrorResponseDto,
  AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION,
} from '../common/errors/api-error-response.dto';
import { ReportsService } from './reports.service';
import { InvoiceParamsDto, MonthParamDto } from './dto/report-params.dto';
import {
  INVOICE_STATUS_RULE,
  InvoiceResponseDto,
  ITEM_STATUS_RULE,
} from './dto/invoice-response.dto';
import {
  MonthlySummaryResponseDto,
  PAYMENT_METHOD_NULL_RULE,
} from './dto/monthly-summary-response.dto';
import { ReceivablesQueryDto, ReceivablesResponseDto } from './dto/receivables.dto';

const ERR = ApiErrorResponseDto;

// Sem @RequiresTier na classe: resumo e fatura não exigem plano (rebaixado lê o que já tem; a
// posse do cartão é checada no service); receivables exige PREMIUM (rebaixado recebe 403).
@ApiTags('reports')
@ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
@UseGuards(AuthGuard, TierGuard)
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  /** Fatura do cartão que vence no mês informado. */
  @Get('cards/:cardId/invoices/:month')
  @ApiOperation({
    summary: 'Fatura do cartão que vence em month (razão: itens, encargos, pagamentos, centavos)',
    description: `${INVOICE_STATUS_RULE} ${ITEM_STATUS_RULE}`,
  })
  @ApiOkResponse({ type: InvoiceResponseDto })
  @ApiBadRequestResponse({
    type: ERR,
    description: 'VALIDATION_FAILED: cardId não-UUID ou month fora de YYYY-MM',
  })
  @ApiForbiddenResponse({ type: ERR, description: 'ACCESS_DENIED: cartão de outro usuário' })
  @ApiNotFoundResponse({ type: ERR, description: 'CARD_NOT_FOUND: cartão inexistente' })
  getInvoice(
    @CurrentUser() user: User,
    @Param() params: InvoiceParamsDto,
  ): Promise<InvoiceResponseDto> {
    return this.reportsService.getInvoice(user.id, params.cardId, params.month);
  }

  /** Resumo do mês em regime de caixa. */
  @Get('monthly-summary/:month')
  @ApiOperation({
    summary:
      'Resumo do mês em regime de caixa (centavos; receivablesPendingCents null abaixo de premium)',
    description:
      `byPaymentMethod: ${PAYMENT_METHOD_NULL_RULE}. byCategory: category null = sem ` +
      'categoria. byCard: cardId/cardName null = cartão removido.',
  })
  @ApiOkResponse({ type: MonthlySummaryResponseDto })
  @ApiBadRequestResponse({ type: ERR, description: 'VALIDATION_FAILED: month fora de YYYY-MM' })
  getMonthlySummary(
    @CurrentUser() user: User,
    @Param() params: MonthParamDto,
  ): Promise<MonthlySummaryResponseDto> {
    return this.reportsService.getMonthlySummary(user.id, user.plan, params.month);
  }

  /** "Quem me deve": splits por contato. Premium (rebaixado recebe 403). */
  @Get('receivables')
  @RequiresTier(Plan.PREMIUM)
  @ApiOperation({
    summary:
      'Quem me deve: splits por contato (contactId alheio/inexistente → vazio, nunca 404/403)',
  })
  @ApiOkResponse({ type: ReceivablesResponseDto })
  @ApiBadRequestResponse({
    type: ERR,
    description: 'VALIDATION_FAILED: status fora de pending/paid/all ou contactId não-UUID',
  })
  @ApiForbiddenResponse({
    type: ERR,
    description: 'PLAN_REQUIRED (details.requiredPlan = premium): exige o plano Premium',
  })
  getReceivables(
    @CurrentUser() user: User,
    @Query() query: ReceivablesQueryDto,
  ): Promise<ReceivablesResponseDto> {
    return this.reportsService.getReceivables(user.id, query);
  }
}
