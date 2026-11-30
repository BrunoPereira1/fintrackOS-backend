import { ApiProperty } from '@nestjs/swagger';
import { PaymentMethod, TransactionType } from '../entities/transaction.entity';
import { TransactionInstallmentResponseDto } from '../../installments/dto/transaction-installment-response.dto';
import { TransactionSplitResponseDto } from '../../splits/dto/transaction-split-response.dto';

export class TransactionItemResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'Arroz 5kg' }) name!: string;
  @ApiProperty({ type: 'integer', example: 2 }) quantity!: number;

  @ApiProperty({ type: 'integer', example: 2490, description: 'Preço unitário em centavos' })
  unitPriceCents!: number;
}

/** Resumo da transação (só a listagem `GET /transactions`): sem itens, parcelas nem splits (C6). */
export class TransactionResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'Supermercado Extra' }) description!: string;

  @ApiProperty({ type: 'integer', example: 25090, description: 'Total em centavos' })
  totalAmountCents!: number;

  @ApiProperty({
    type: 'string',
    format: 'date',
    example: '2026-04-01',
    description: 'Data de calendário (YYYY-MM-DD)',
  })
  date!: string;

  @ApiProperty({ enum: TransactionType, enumName: 'TransactionType' }) type!: TransactionType;

  @ApiProperty({ type: String, nullable: true, example: 'Alimentação' })
  category!: string | null;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: 'null = transação sem cartão (ou de cartão removido, legado)',
  })
  cardId!: string | null;

  @ApiProperty({
    enum: PaymentMethod,
    enumName: 'PaymentMethod',
    example: PaymentMethod.PIX,
    nullable: true,
    description: 'null = transação legada sem forma informada',
  })
  paymentMethod!: PaymentMethod | null;

  @ApiProperty() createdAt!: Date;
  @ApiProperty() updatedAt!: Date;
}

/**
 * Detalhe: resumo + itens, parcelas e splits tipados (C6). Resposta de `GET /transactions/:id`
 * e também de `POST`/`PATCH /transactions` (relido depois que a escrita commitou).
 */
export class TransactionDetailResponseDto extends TransactionResponseDto {
  @ApiProperty({ type: [TransactionItemResponseDto] }) items!: TransactionItemResponseDto[];

  @ApiProperty({
    type: [TransactionInstallmentResponseDto],
    description: 'Parcelas pela ordem do número; vazia em compra sem cartão',
  })
  installments!: TransactionInstallmentResponseDto[];

  @ApiProperty({ type: [TransactionSplitResponseDto] }) splits!: TransactionSplitResponseDto[];
}
