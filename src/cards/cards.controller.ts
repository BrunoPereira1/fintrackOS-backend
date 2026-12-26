import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNoContentResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { AuthGuard } from '../auth/guards/auth.guard';
import { TierGuard } from '../auth/guards/tier.guard';
import { RequiresTier } from '../auth/decorators/requires-tier.decorator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Plan } from '../users/enums/plan.enum';
import { User } from '../users/entities/user.entity';
import {
  ApiErrorResponseDto,
  AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION,
} from '../common/errors/api-error-response.dto';
import { ApiUuidParam } from '../common/decorators/api-uuid-param.decorator';
import { CardsService } from './cards.service';
import { CreateCardDto } from './dto/create-card.dto';
import { UpdateCardDto } from './dto/update-card.dto';
import { CardResponseDto } from './dto/card-response.dto';
import { QueryCardsDto } from './dto/query-cards.dto';

const ERR = ApiErrorResponseDto;
const INVALID_ID = 'VALIDATION_FAILED / BAD_REQUEST: corpo inválido ou id não-UUID';
const NOT_OWNER = 'ACCESS_DENIED: cartão de outro usuário';
const PLAN =
  'PLAN_REQUIRED (details.requiredPlan = intermediate) ou ACCESS_DENIED: cartão de outro usuário';
const CARD_NOT_FOUND = 'CARD_NOT_FOUND: cartão inexistente';
const CONFLICT = 'CONCURRENT_UPDATE: conflito com outra requisição simultânea; tente de novo';

@ApiTags('cards')
@ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
// Plano por método: rebaixado ainda lê os cartões que tem; criar/editar/arquivar/reativar exige
// INTERMEDIATE
@UseGuards(AuthGuard, TierGuard)
@Controller('cards')
export class CardsController {
  constructor(private readonly cardsService: CardsService) {}

  @Post()
  @RequiresTier(Plan.INTERMEDIATE)
  @ApiOperation({ summary: 'Cria um cartão de crédito' })
  @ApiCreatedResponse({ type: CardResponseDto })
  @ApiBadRequestResponse({ type: ERR, description: 'VALIDATION_FAILED: corpo inválido' })
  @ApiForbiddenResponse({
    type: ERR,
    description: 'PLAN_REQUIRED (details.requiredPlan = intermediate)',
  })
  create(@CurrentUser() user: User, @Body() dto: CreateCardDto): Promise<CardResponseDto> {
    return this.cardsService.create(user.id, dto);
  }

  /** Cartões ativos (arquivados só com `?includeArchived=true`), com saldos (D11). */
  @Get()
  @ApiOperation({
    summary: 'Lista os cartões com saldos (arquivados só com includeArchived=true)',
  })
  @ApiOkResponse({ type: [CardResponseDto] })
  @ApiBadRequestResponse({ type: ERR, description: 'VALIDATION_FAILED: includeArchived inválido' })
  findAll(@CurrentUser() user: User, @Query() query: QueryCardsDto): Promise<CardResponseDto[]> {
    return this.cardsService.findAllByUser(user.id, { includeArchived: query.includeArchived });
  }

  /** Cartão (inclusive arquivado) com saldos (D11). */
  @Get(':id')
  @ApiUuidParam()
  @ApiOperation({ summary: 'Detalha um cartão (inclusive arquivado) com saldos' })
  @ApiOkResponse({ type: CardResponseDto })
  @ApiBadRequestResponse({ type: ERR, description: 'BAD_REQUEST: id não-UUID' })
  @ApiForbiddenResponse({ type: ERR, description: NOT_OWNER })
  @ApiNotFoundResponse({ type: ERR, description: CARD_NOT_FOUND })
  findOne(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CardResponseDto> {
    return this.cardsService.findOneWithBalance(id, user.id);
  }

  @Patch(':id')
  @ApiUuidParam()
  @RequiresTier(Plan.INTERMEDIATE)
  @ApiOperation({
    summary: 'Edita um cartão (mudar closingDay/dueDay reagenda faturas não fechadas, D14/D31)',
  })
  @ApiOkResponse({ type: CardResponseDto })
  @ApiBadRequestResponse({ type: ERR, description: INVALID_ID })
  @ApiForbiddenResponse({ type: ERR, description: PLAN })
  @ApiNotFoundResponse({ type: ERR, description: CARD_NOT_FOUND })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  update(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCardDto,
  ): Promise<CardResponseDto> {
    return this.cardsService.update(id, user.id, dto);
  }

  /** Arquiva o cartão (D12): sem exclusão física; histórico e faturas continuam. */
  @Delete(':id')
  @ApiUuidParam()
  @RequiresTier(Plan.INTERMEDIATE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Arquiva um cartão (D12; idempotente)' })
  @ApiNoContentResponse({ description: 'Cartão arquivado (ou já estava)' })
  @ApiBadRequestResponse({ type: ERR, description: 'BAD_REQUEST: id não-UUID' })
  @ApiForbiddenResponse({ type: ERR, description: PLAN })
  @ApiNotFoundResponse({ type: ERR, description: CARD_NOT_FOUND })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.cardsService.archive(id, user.id);
  }

  /** Reativa um cartão arquivado (D12). */
  @Post(':id/restore')
  @ApiUuidParam()
  @RequiresTier(Plan.INTERMEDIATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reativa um cartão arquivado (D12; idempotente)' })
  @ApiOkResponse({ type: CardResponseDto })
  @ApiBadRequestResponse({ type: ERR, description: 'BAD_REQUEST: id não-UUID' })
  @ApiForbiddenResponse({ type: ERR, description: PLAN })
  @ApiNotFoundResponse({ type: ERR, description: CARD_NOT_FOUND })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  restore(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CardResponseDto> {
    return this.cardsService.restore(id, user.id);
  }
}
