import { User } from './entities/user.entity';
import { UserResponseDto } from './dto/user-response.dto';

export class UserMapper {
  static toDto(user: User): UserResponseDto {
    return {
      id: user.id,
      email: user.email,
      // A coluna é NOT NULL DEFAULT '', mas um perfil em cache (Redis, TTL 10 min) gravado antes da
      // migration ainda pode trazer null: defesa barata, o contrato é sempre string ("")
      displayName: user.displayName ?? '',
      plan: user.plan,
      preferredLanguage: user.preferredLanguage,
      authProvider: user.authProvider,
      documentType: user.documentType,
      document: user.document,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };
  }
}
