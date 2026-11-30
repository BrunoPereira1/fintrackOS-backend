import { ApiProperty } from '@nestjs/swagger';
import { IsEnum } from 'class-validator';
import { InstallmentStatus } from '../installment-status.enum';

/**
 * Só para parcela órfã legada (D18); parcela de cartão → 422 (pagamento é da fatura).
 * `status` é obrigatório: ausente ou `null` → 400 VALIDATION_FAILED (nunca 500).
 */
export class UpdateInstallmentDto {
  @ApiProperty({
    enum: InstallmentStatus,
    enumName: 'InstallmentStatus',
    example: InstallmentStatus.PAID,
  })
  @IsEnum(InstallmentStatus)
  status!: InstallmentStatus;
}
