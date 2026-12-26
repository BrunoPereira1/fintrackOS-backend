import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, MaxLength, ValidateIf } from 'class-validator';
import { CreateTransactionDto } from './create-transaction.dto';
import { PaymentMethod } from '../entities/transaction.entity';

// Não permite alterar cardId, installmentsCount nem itens após criação. `paymentMethod` só troca
// entre formas à vista (regra no service).
// skipNullProperties: false → só `undefined` é "não enviado"; `null` explícito passa pela
// validação e vira 400 (sem isso, `totalAmountCents: null` viraria 500 na conversão e
// `description`/`date`/`type: null` violariam NOT NULL no banco).
export class UpdateTransactionDto extends PartialType(
  OmitType(CreateTransactionDto, [
    'cardId',
    'installmentsCount',
    'items',
    'category',
    'paymentMethod',
  ] as const),
  { skipNullProperties: false },
) {
  /** Coluna nullable: `null` continua limpando a categoria, como antes do contrato v1. */
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 255,
    example: 'Alimentação',
  })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  category?: string | null;

  /**
   * Redeclarado porque o `@IsOptional()` herdado deixaria `null` passar e apagar a forma
   * (`null` é só legado). Omitido = não muda; `null` → 400.
   */
  @ApiPropertyOptional({
    enum: PaymentMethod,
    enumName: 'PaymentMethod',
    example: PaymentMethod.PIX,
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(PaymentMethod)
  paymentMethod?: PaymentMethod;
}
