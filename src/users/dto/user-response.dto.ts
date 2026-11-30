import { ApiProperty } from '@nestjs/swagger';
import { Plan } from '../enums/plan.enum';
import { DocumentType } from '../enums/document-type.enum';
import { PreferredLanguage } from '../entities/user.entity';

/**
 * Perfil do titular. Não expõe identificadores internos (`firebaseUid`); `authProvider`,
 * `document` e `documentType` ficam porque o cliente os exibe/edita. Opcionais sempre presentes
 * (`null`).
 */
export class UserResponseDto {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty({ example: 'bruno@example.com' }) email!: string;
  @ApiProperty({ example: 'Bruno Silva', description: 'Vazio ("") até o titular informar' })
  displayName!: string;
  @ApiProperty({ enum: Plan, enumName: 'Plan' }) plan!: Plan;
  @ApiProperty({ enum: PreferredLanguage, enumName: 'PreferredLanguage' })
  preferredLanguage!: PreferredLanguage;
  @ApiProperty({
    example: 'google.com',
    description: "Provider do primeiro login: 'password', 'google.com', 'apple.com'…",
  })
  authProvider!: string;
  @ApiProperty({ enum: DocumentType, enumName: 'DocumentType', nullable: true })
  documentType!: DocumentType | null;
  @ApiProperty({
    type: String,
    nullable: true,
    example: '12345678909',
    description: 'Documento normalizado (somente dígitos para CPF/CNPJ); null se não informado',
  })
  document!: string | null;
  @ApiProperty({ type: Date }) createdAt!: Date;
  @ApiProperty({ type: Date }) updatedAt!: Date;
}
