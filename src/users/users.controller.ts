import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Patch,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  ApiAcceptedResponse,
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiTooManyRequestsResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
  ApiErrorResponseDto,
  AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION,
} from '../common/errors/api-error-response.dto';
import { RecentAuthGuard } from '../auth/guards/recent-auth.guard';
import { FailClosedThrottle } from '../config/throttler.config';
import { ACCOUNT_DELETION_CONFIRMATION, DeleteAccountDto } from './dto/delete-account.dto';
import { ErrorMessages } from '../common/constants/error-messages';
import { AuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UserResponseDto } from './dto/user-response.dto';
import { UserMapper } from './user.mapper';

const ERR = ApiErrorResponseDto;

@ApiTags('users')
@ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
@UseGuards(AuthGuard)
@Controller('users')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @ApiOperation({ summary: 'Perfil do usuário autenticado' })
  @ApiOkResponse({ type: UserResponseDto, description: 'Perfil do titular' })
  getProfile(@CurrentUser() user: User): UserResponseDto {
    return UserMapper.toDto(user);
  }

  @Patch('me')
  @ApiOperation({
    summary: 'Atualiza o perfil do usuário autenticado',
    description:
      'Campos opcionais; null explícito é rejeitado (400). Documento sem tipo (no corpo ou no perfil) é ignorado.',
  })
  @ApiOkResponse({ type: UserResponseDto, description: 'Perfil atualizado' })
  @ApiBadRequestResponse({
    type: ERR,
    description:
      'VALIDATION_FAILED: corpo inválido; DOCUMENT_UNAVAILABLE: documento não pode ser usado (resposta genérica, não revela se já está cadastrado)',
  })
  async updateProfile(
    @CurrentUser() user: User,
    @Body() dto: UpdateProfileDto,
  ): Promise<UserResponseDto> {
    return UserMapper.toDto(await this.usersService.updateProfile(user.id, dto));
  }

  @Delete('me')
  @UseGuards(RecentAuthGuard)
  @FailClosedThrottle()
  @ApiOperation({
    summary: 'Exclui a conta do usuário autenticado',
    description:
      'Exige confirmation = "EXCLUIR" e login recente. 204 = tudo apagado; 202 = exclusão aceita e concluída em segundo plano.',
  })
  @ApiNoContentResponse({ description: 'Conta excluída' })
  @ApiAcceptedResponse({ description: 'Exclusão aceita; remoção do login em andamento' })
  @ApiBadRequestResponse({
    type: ERR,
    description:
      'ACCOUNT_DELETION_CONFIRMATION: confirmation diferente de "EXCLUIR" ou ausente; ' +
      'VALIDATION_FAILED: corpo malformado (confirmation não-string ou > 20 caracteres, campo extra)',
  })
  @ApiUnauthorizedResponse({
    type: ERR,
    description:
      'MISSING_TOKEN / INVALID_TOKEN: token inválido; REAUTH_REQUIRED: login não recente',
  })
  @ApiTooManyRequestsResponse({ type: ERR, description: 'TOO_MANY_REQUESTS: limite excedido' })
  @ApiServiceUnavailableResponse({
    type: ERR,
    description: 'AUTH_PROVIDER_UNAVAILABLE: serviço indisponível; tente novamente',
  })
  async deleteAccount(
    @CurrentUser() user: User,
    @Body() dto: DeleteAccountDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<void> {
    // D36: valor exato conferido aqui (o DTO só valida a forma), antes de qualquer efeito —
    // nada é agendado nem desativado. Guards (AuthGuard → RecentAuthGuard) já rodaram antes.
    if (dto.confirmation !== ACCOUNT_DELETION_CONFIRMATION) {
      throw new BadRequestException(ErrorMessages.ACCOUNT_DELETION_CONFIRMATION);
    }
    const outcome = await this.usersService.deleteAccount({
      id: user.id,
      firebaseUid: user.firebaseUid,
    });
    res.status(outcome === 'deleted' ? 204 : 202);
  }
}
