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
  ApiUnprocessableEntityResponse,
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
import { ApiPaginatedResponse } from '../common/decorators/api-paginated-response.decorator';
import { Paginated } from '../common/dto/paginated-response.dto';
import { SplitsService } from './splits.service';
import { CreateSplitDto } from './dto/create-split.dto';
import { UpdateSplitDto } from './dto/update-split.dto';
import { SplitResponseDto } from './dto/split-response.dto';
import { QuerySplitsDto } from './dto/query-splits.dto';
import { SplitMapper } from './split.mapper';

const ERR = ApiErrorResponseDto;
const NOT_FOUND = 'SPLIT_NOT_FOUND: split inexistente ou de transação de outro usuário';
const INVALID_ID = 'VALIDATION_FAILED / BAD_REQUEST: id não-UUID ou corpo inválido';
const PLAN_REQUIRED = 'PLAN_REQUIRED (details.requiredPlan = premium): exige o plano Premium';
const CONFLICT = 'CONCURRENT_UPDATE: conflito com outra requisição simultânea; tente de novo';

@ApiTags('splits')
@ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
// Plano por método: rebaixado ainda lê e marca como recebido (PATCH só muda status);
// criar/remover exige PREMIUM
@UseGuards(AuthGuard, TierGuard)
@Controller('splits')
export class SplitsController {
  constructor(private readonly splitsService: SplitsService) {}

  @Post()
  @RequiresTier(Plan.PREMIUM)
  @ApiOperation({
    summary: 'Atribui parte de uma transação (ou de um item) a um contato',
    description:
      'assignedAmountCents em centavos inteiros. Σ splits ≤ total da transação (e do item).',
  })
  @ApiCreatedResponse({ type: SplitResponseDto, description: 'Split criado' })
  @ApiBadRequestResponse({
    type: ERR,
    description:
      'VALIDATION_FAILED: corpo inválido (ex.: assignedAmountCents não inteiro); ' +
      'SPLIT_INVALID_TRANSACTION / SPLIT_INVALID_CONTACT / SPLIT_ITEM_NOT_IN_TRANSACTION: ' +
      'transação, contato ou item inexistente ou de outro usuário (resposta genérica, D30)',
  })
  @ApiForbiddenResponse({ type: ERR, description: PLAN_REQUIRED })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  @ApiUnprocessableEntityResponse({
    type: ERR,
    description:
      'SPLITS_EXCEED_TOTAL: soma dos splits ultrapassa o total da transação; ' +
      'SPLITS_EXCEED_ITEM: ultrapassa o total do item',
  })
  async create(@CurrentUser() user: User, @Body() dto: CreateSplitDto): Promise<SplitResponseDto> {
    return SplitMapper.toDto(await this.splitsService.create(user.id, dto));
  }

  @Get()
  @ApiOperation({
    summary: 'Lista os splits de uma transação (paginado, por nome do contato)',
    description:
      'transactionId obrigatório. Transação inexistente ou de outro usuário → 200 com lista vazia.',
  })
  @ApiPaginatedResponse(SplitResponseDto, { description: 'Página de splits' })
  @ApiBadRequestResponse({
    type: ERR,
    description: 'VALIDATION_FAILED: transactionId ausente/não-UUID ou page/limit inválidos',
  })
  async findAll(
    @CurrentUser() user: User,
    @Query() query: QuerySplitsDto,
  ): Promise<Paginated<SplitResponseDto>> {
    const page = await this.splitsService.findAllByTransaction(query.transactionId, user.id, query);
    return { ...page, data: page.data.map((s) => SplitMapper.toDto(s)) };
  }

  @Get(':id')
  @ApiUuidParam()
  @ApiOperation({ summary: 'Detalha um split' })
  @ApiOkResponse({ type: SplitResponseDto, description: 'Split' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID_ID })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  async findOne(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<SplitResponseDto> {
    return SplitMapper.toDto(await this.splitsService.findOne(id, user.id));
  }

  @Patch(':id')
  @ApiUuidParam()
  @ApiOperation({
    summary: 'Marca o split como pago ou pendente (paidAt só na transição para pago)',
  })
  @ApiOkResponse({ type: SplitResponseDto, description: 'Split atualizado' })
  @ApiBadRequestResponse({
    type: ERR,
    description: `${INVALID_ID} (status ausente, null ou fora de pending/paid)`,
  })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  async update(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSplitDto,
  ): Promise<SplitResponseDto> {
    return SplitMapper.toDto(await this.splitsService.update(id, user.id, dto));
  }

  @Delete(':id')
  @ApiUuidParam()
  @RequiresTier(Plan.PREMIUM)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove um split' })
  @ApiNoContentResponse({ description: 'Split removido' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID_ID })
  @ApiForbiddenResponse({ type: ERR, description: PLAN_REQUIRED })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  @ApiConflictResponse({ type: ERR, description: CONFLICT })
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.splitsService.remove(id, user.id);
  }
}
