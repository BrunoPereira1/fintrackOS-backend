import { ApiProperty } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export const ACCOUNT_DELETION_CONFIRMATION = 'EXCLUIR';

/**
 * Só a **forma** é validada aqui (string ≤ 20; campo extra → 400 `VALIDATION_FAILED` pelo
 * `ValidationPipe`). O valor exato é conferido no controller, antes de qualquer efeito: diferente
 * de "EXCLUIR" ou ausente → 400 `ACCOUNT_DELETION_CONFIRMATION` (D36). Por isso o validador é
 * `@IsOptional` mas o Swagger documenta o campo como obrigatório (o cliente sempre o envia).
 */
export class DeleteAccountDto {
  @ApiProperty({
    example: ACCOUNT_DELETION_CONFIRMATION,
    maxLength: 20,
    description: `Deve ser exatamente "${ACCOUNT_DELETION_CONFIRMATION}" (diferente ou ausente → 400 ACCOUNT_DELETION_CONFIRMATION)`,
  })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  confirmation?: string;
}
