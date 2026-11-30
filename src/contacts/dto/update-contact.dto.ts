import { ApiPropertyOptional, OmitType, PartialType } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MaxLength, ValidateIf } from 'class-validator';
import { CreateContactDto } from './create-contact.dto';

export class UpdateContactDto extends PartialType(
  OmitType(CreateContactDto, ['name', 'email', 'phone'] as const),
) {
  // `name` é NOT NULL: no PATCH pode faltar, mas `null` precisa falhar (o @IsOptional do
  // PartialType deixaria passar).
  @ApiPropertyOptional({ example: 'João Silva' })
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @Matches(/\S/, { message: 'name must not be blank' })
  @MaxLength(255)
  name?: string;

  // `email`/`phone` (colunas anuláveis): `null` explícito **limpa** o campo (exceção registrada
  // em patterns.md). Redeclarados só para o Swagger dizer `nullable`; validadores = os do create.
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    maxLength: 254,
    example: 'joao@email.com',
    description: 'Único por usuário (sem caixa); null limpa o e-mail',
  })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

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
