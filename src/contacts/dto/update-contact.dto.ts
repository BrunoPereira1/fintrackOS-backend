import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, ValidateIf } from 'class-validator';
import { NON_BLANK_REGEX } from '../../common/validators/non-blank';
import { CreateContactDto } from './create-contact.dto';

export class UpdateContactDto extends PartialType(
  OmitType(CreateContactDto, ['name', 'email', 'phone'] as const),
) {
  // `name` é NOT NULL: no PATCH pode faltar, mas `null` precisa falhar (o @IsOptional do
  // PartialType deixaria passar).
  @ApiPropertyOptional({ example: 'João Silva', maxLength: 255, pattern: NON_BLANK_REGEX.source })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(NON_BLANK_REGEX, { message: 'name must not be blank' })
  @MaxLength(255)
  name?: string;

  // C27: o e-mail pode faltar no PATCH, mas não é removível — `null`/`""` → 400 (o @IsOptional do
  // PartialType deixaria `null` passar e limpar o campo).
  @ApiPropertyOptional({
    type: String,
    format: 'email',
    maxLength: 254,
    example: 'joao@email.com',
    description: 'Único por usuário (sem caixa); depois de informado só pode ser trocado (C27)',
  })
  @ValidateIf((_, value) => value !== undefined)
  @IsEmail()
  @MaxLength(254)
  email?: string;

  // `phone` (coluna anulável): `null` explícito **limpa** o campo (exceção registrada em
  // patterns.md). Redeclarado para o Swagger dizer `nullable`; validadores = os do create.
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 32,
    example: '+55 11 91234-5678',
    description: 'null limpa o telefone',
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string | null;
}
