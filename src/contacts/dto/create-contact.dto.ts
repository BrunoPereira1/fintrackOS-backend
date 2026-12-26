import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { NON_BLANK_REGEX } from '../../common/validators/non-blank';

export class CreateContactDto {
  @ApiProperty({ example: 'João Silva', maxLength: 255, pattern: NON_BLANK_REGEX.source })
  @IsString()
  @Matches(NON_BLANK_REGEX, { message: 'name must not be blank' })
  @MaxLength(255)
  name!: string;

  // C22: `null` = omitido (sem e-mail/telefone)
  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: 'joao@email.com',
    format: 'email',
    maxLength: 254,
    description: 'Único por usuário (sem caixa)',
  })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string | null;

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    example: '+55 11 91234-5678',
    maxLength: 32,
  })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  phone?: string | null;
}
