import { Body, Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { UserResponseDto } from '../users/dto/user-response.dto';
import { UserMapper } from '../users/user.mapper';
import { User } from '../users/entities/user.entity';
import { AuthGuard } from './guards/auth.guard';
import { CurrentUser } from './decorators/current-user.decorator';
import { ApiErrorResponseDto } from '../common/errors/api-error-response.dto';

const ERR = ApiErrorResponseDto;

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @Throttle({ short: { limit: 3, ttl: 60_000 }, medium: { limit: 10, ttl: 600_000 } })
  @ApiOperation({ summary: 'Registrar novo usuário com email e senha' })
  @ApiResponse({ status: HttpStatus.CREATED, type: UserResponseDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    type: ERR,
    description: 'VALIDATION_FAILED, INVALID_PASSWORD_POLICY ou DOCUMENT_UNAVAILABLE',
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    type: ERR,
    description: 'EMAIL_ALREADY_REGISTERED: email já cadastrado',
  })
  @ApiResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    type: ERR,
    description: 'TOO_MANY_REQUESTS: limite de cadastros excedido',
  })
  @ApiResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    type: ERR,
    description:
      'AUTH_PROVIDER_UNAVAILABLE / RATE_LIMIT_UNAVAILABLE: provedor de identidade ou rate ' +
      'limit (Redis) indisponível; tente novamente',
  })
  async register(@Body() dto: RegisterDto): Promise<UserResponseDto> {
    const user = await this.authService.register(dto);
    return UserMapper.toDto(user);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @UseGuards(AuthGuard)
  @ApiBearerAuth('firebase-jwt')
  @ApiOperation({
    summary: 'Encerrar todas as sessões do usuário',
    description:
      'Revoga os refresh tokens no Firebase e invalida todas as sessões em cache do usuário. ' +
      'ID tokens emitidos antes do logout passam a ser rejeitados em todos os dispositivos.',
  })
  @ApiResponse({ status: HttpStatus.NO_CONTENT, description: 'Sessões encerradas' })
  @ApiResponse({
    status: HttpStatus.UNAUTHORIZED,
    type: ERR,
    description: 'MISSING_TOKEN / INVALID_TOKEN: token ausente ou inválido',
  })
  @ApiResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    type: ERR,
    description:
      'AUTH_PROVIDER_UNAVAILABLE (validação do token) / LOGOUT_FAILED (falha ao revogar no ' +
      'Firebase) / RATE_LIMIT_UNAVAILABLE; tente novamente',
  })
  async logout(@CurrentUser() user: User): Promise<void> {
    await this.authService.logout(user.firebaseUid);
  }
}
