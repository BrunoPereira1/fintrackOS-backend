import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsEnum, IsString, MaxLength, ValidateIf } from 'class-validator';
import { PreferredLanguage } from '../entities/user.entity';
import { DocumentType } from '../enums/document-type.enum';
import { IsValidDocument } from '../../common/validators/document.validator';

// `ValidateIf(v !== undefined)` em vez de `IsOptional`: só `undefined` é "não enviado"; `null`
// explícito vira 400 VALIDATION_FAILED. Nenhum campo do perfil é limpável: `display_name` é NOT NULL
// DEFAULT '' no banco e `string` no contrato ("" até o titular informar); documento/tipo, quando
// informados, não podem ser removidos por esta rota.
const sent = (_: unknown, value: unknown) => value !== undefined;

export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'Bruno Silva', maxLength: 100 })
  @ValidateIf(sent)
  @IsString()
  @MaxLength(100)
  displayName?: string;

  @ApiPropertyOptional({ enum: PreferredLanguage, enumName: 'PreferredLanguage' })
  @ValidateIf(sent)
  @IsEnum(PreferredLanguage)
  preferredLanguage?: PreferredLanguage;

  @ApiPropertyOptional({ enum: DocumentType, enumName: 'DocumentType', example: 'cpf' })
  @ValidateIf(sent)
  @IsEnum(DocumentType)
  documentType?: DocumentType;

  @ApiPropertyOptional({
    example: '123.456.789-09',
    maxLength: 32,
    description:
      'CPF (11 dígitos), CNPJ (14) ou passaporte (6–20 letras/dígitos); validado no servidor. Aceita com ou sem formatação.',
  })
  @ValidateIf(sent)
  @IsString()
  @MaxLength(32)
  @IsValidDocument()
  document?: string;
}
