import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsEnum, IsString, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { DocumentType } from '../../users/enums/document-type.enum';
import { IsValidDocument } from '../../common/validators/document.validator';

export class RegisterDto {
  @ApiProperty({ example: 'bruno@exemplo.com', format: 'email', maxLength: 254 })
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ example: 'Senha@123', minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password!: string;

  // `ValidateIf(v !== undefined)` em vez de `IsOptional`: omitido é "sem nome" (''), mas `null`
  // explícito vira 400 VALIDATION_FAILED — mesma regra do PATCH /users/me
  @ApiPropertyOptional({ example: 'Bruno Silva', maxLength: 100 })
  @ValidateIf((_: unknown, value: unknown) => value !== undefined)
  @IsString()
  @MaxLength(100)
  displayName?: string;

  @ApiProperty({ enum: DocumentType, enumName: 'DocumentType', example: 'cpf' })
  @IsEnum(DocumentType)
  documentType!: DocumentType;

  @ApiProperty({
    example: '123.456.789-09',
    maxLength: 32,
    description:
      'CPF (11 dígitos), CNPJ (14) ou passaporte (6–20 letras/dígitos); validado no servidor. Aceita com ou sem formatação.',
  })
  @IsString()
  @MaxLength(32)
  @IsValidDocument()
  document!: string;
}
