import { ApiProperty } from '@nestjs/swagger';

export class ContactResponseDto {
  @ApiProperty({ format: 'uuid', example: '0b6c1a52-3a9e-4c55-8f0e-2f1f5a3e9c11' }) id!: string;
  @ApiProperty({ example: 'João Silva' }) name!: string;
  @ApiProperty({ type: String, nullable: true, example: 'joao@email.com' })
  email!: string | null;
  @ApiProperty({ type: String, nullable: true, example: '+55 11 91234-5678' })
  phone!: string | null;
  @ApiProperty({ type: Date }) createdAt!: Date;
  @ApiProperty({ type: Date }) updatedAt!: Date;
}
