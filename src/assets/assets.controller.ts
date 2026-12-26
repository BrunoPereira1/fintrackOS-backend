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
import { ApiPaginatedResponse } from '../common/decorators/api-paginated-response.decorator';
import { Paginated } from '../common/dto/paginated-response.dto';
import { PaginationDto } from '../common/dto/pagination.dto';
import { AssetsService } from './assets.service';
import { AssetMapper } from './asset.mapper';
import { CreateAssetDto } from './dto/create-asset.dto';
import { UpdateAssetDto } from './dto/update-asset.dto';
import { AssetResponseDto } from './dto/asset-response.dto';

const ERR = ApiErrorResponseDto;
const PLAN_REQUIRED =
  'PLAN_REQUIRED (details.requiredPlan = intermediate): exige o plano Intermediário';
const FORBIDDEN_OWNER = `ACCESS_DENIED: ativo de outro usuário; ou ${PLAN_REQUIRED}`;
const NOT_FOUND = 'ASSET_NOT_FOUND: ativo inexistente';
const INVALID = 'VALIDATION_FAILED / BAD_REQUEST: id não-UUID ou corpo/filtro inválido';

@ApiTags('assets')
@ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
@UseGuards(AuthGuard, TierGuard)
@RequiresTier(Plan.INTERMEDIATE)
@Controller('assets')
export class AssetsController {
  constructor(private readonly assetsService: AssetsService) {}

  @Post()
  @ApiOperation({ summary: 'Cadastra um ativo (investimento)' })
  @ApiCreatedResponse({ type: AssetResponseDto, description: 'Ativo criado' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID })
  @ApiForbiddenResponse({ type: ERR, description: PLAN_REQUIRED })
  async create(@CurrentUser() user: User, @Body() dto: CreateAssetDto): Promise<AssetResponseDto> {
    return AssetMapper.toDto(await this.assetsService.create(user.id, dto));
  }

  @Get()
  @ApiOperation({
    summary: 'Lista os ativos do usuário (paginado, mais recentes primeiro)',
    description:
      'Inclui ativos vendidos (status = sold). Ordenado por acquisitionDate decrescente.',
  })
  @ApiPaginatedResponse(AssetResponseDto, { description: 'Página de ativos' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID })
  @ApiForbiddenResponse({ type: ERR, description: PLAN_REQUIRED })
  async findAll(
    @CurrentUser() user: User,
    @Query() query: PaginationDto,
  ): Promise<Paginated<AssetResponseDto>> {
    const page = await this.assetsService.findAllByUser(user.id, query);
    return { ...page, data: page.data.map((a) => AssetMapper.toDto(a)) };
  }

  @Get(':id')
  @ApiUuidParam()
  @ApiOperation({ summary: 'Detalha um ativo' })
  @ApiOkResponse({ type: AssetResponseDto, description: 'Ativo' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID })
  @ApiForbiddenResponse({ type: ERR, description: FORBIDDEN_OWNER })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  async findOne(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AssetResponseDto> {
    return AssetMapper.toDto(await this.assetsService.findOne(id, user.id));
  }

  @Patch(':id')
  @ApiUuidParam()
  @ApiOperation({
    summary: 'Atualiza campos de um ativo',
    description: 'Todos os campos são opcionais; null explícito é rejeitado (400).',
  })
  @ApiOkResponse({ type: AssetResponseDto, description: 'Ativo atualizado' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID })
  @ApiForbiddenResponse({ type: ERR, description: FORBIDDEN_OWNER })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  async update(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAssetDto,
  ): Promise<AssetResponseDto> {
    return AssetMapper.toDto(await this.assetsService.update(id, user.id, dto));
  }

  @Delete(':id')
  @ApiUuidParam()
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Marca o ativo como vendido (soft delete)',
    description:
      'Não apaga o registro: muda status para sold e o ativo continua na listagem. Repetir é ' +
      'idempotente.',
  })
  @ApiNoContentResponse({ description: 'Ativo marcado como vendido (soft delete)' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID })
  @ApiForbiddenResponse({ type: ERR, description: FORBIDDEN_OWNER })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.assetsService.remove(id, user.id);
  }
}
