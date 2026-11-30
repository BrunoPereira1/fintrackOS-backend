import { ApiProperty } from '@nestjs/swagger';
import { PaymentMethod } from '../../transactions/entities/transaction.entity';
import { ApiCentsProperty } from '../../common/decorators/api-cents-property.decorator';

// `enumName` vira $ref e descarta a description da propriedade: a regra vai na operação
export const PAYMENT_METHOD_NULL_RULE = 'paymentMethod null = forma não informada (legado)';

/** Totais do mês em centavos: spentCents = cardInstallmentsCents + cardChargesCents + upfrontCents. */
export class SummaryTotalsDto {
  @ApiCentsProperty(236274, 'Parcelas de cartão do mês + encargos do mês + à vista do mês')
  spentCents!: number;
  @ApiCentsProperty(180000, 'Parcelas de cartão com vencimento no mês')
  cardInstallmentsCents!: number;
  @ApiCentsProperty(
    1234,
    'Encargos (juros/IOF/multa) lançados nas faturas do mês; fora de byCategory',
  )
  cardChargesCents!: number;
  @ApiCentsProperty(
    55040,
    'Transações à vista (sem parcelas: pix, dinheiro, débito, transferência, boleto ou ' +
      'legado sem forma), pagas na data da compra',
  )
  upfrontCents!: number;
}

/** Parcelas do mês por **valor** derivado (D21): parcialmente coberta conta nas duas partes. */
export class SummaryInstallmentsDto {
  @ApiCentsProperty(90000, 'Σ parte coberta pelos pagamentos de fatura') paidCents!: number;
  @ApiCentsProperty(90000, 'Σ parte não coberta (inclui a vencida)') pendingCents!: number;
  @ApiCentsProperty(0, 'Σ parte não coberta com vencimento antes de hoje') overdueCents!: number;
}

export class CategoryAmountDto {
  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Mercado',
    description: 'null = sem categoria',
  })
  category!: string | null;
  @ApiCentsProperty(42030) amountCents!: number;
}

export class CardAmountDto {
  @ApiProperty({
    nullable: true,
    type: String,
    format: 'uuid',
    description: 'null = cartão removido',
  })
  cardId!: string | null;
  @ApiProperty({ nullable: true, type: String }) cardName!: string | null;
  @ApiCentsProperty(98000) amountCents!: number;
}

/** Forma de pagamento da transação à vista; `paymentMethod` null = legado sem forma informada. */
export class PaymentMethodAmountDto {
  @ApiProperty({
    enum: PaymentMethod,
    enumName: 'PaymentMethod',
    example: PaymentMethod.PIX,
    nullable: true,
  })
  paymentMethod!: PaymentMethod | null;
  @ApiCentsProperty(32050) amountCents!: number;
}

/** Resumo do mês em regime de caixa (§7); dinheiro em centavos inteiros (C3). */
export class MonthlySummaryResponseDto {
  @ApiProperty({ example: '2026-03' }) month!: string;
  @ApiProperty({ type: SummaryTotalsDto }) totals!: SummaryTotalsDto;
  @ApiProperty({ type: SummaryInstallmentsDto }) installments!: SummaryInstallmentsDto;
  @ApiCentsProperty(
    155040,
    'Informativo: pagamentos de fatura com paidOn no mês (legado sem data fica fora) + à vista',
  )
  paidInMonthCents!: number;
  @ApiProperty({
    type: [CategoryAmountDto],
    description: 'Parcelas + à vista por categoria (Σ = spentCents − cardChargesCents)',
  })
  byCategory!: CategoryAmountDto[];
  @ApiProperty({
    type: [CardAmountDto],
    description:
      'Parcelas + encargos do mês por cartão (Σ = cardInstallmentsCents + cardChargesCents)',
  })
  byCard!: CardAmountDto[];
  @ApiProperty({
    type: [PaymentMethodAmountDto],
    description:
      'Transações à vista do mês por forma de pagamento, do maior valor (Σ = upfrontCents); ' +
      `${PAYMENT_METHOD_NULL_RULE}`,
  })
  byPaymentMethod!: PaymentMethodAmountDto[];
  @ApiProperty({
    nullable: true,
    type: 'integer',
    example: 15050,
    description:
      'Splits pendentes das transações do mês, em centavos (somente plano premium; senão null)',
  })
  receivablesPendingCents!: number | null;
}
