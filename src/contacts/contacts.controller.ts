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
import { ApiPaginatedResponse } from '../common/decorators/api-paginated-response.decorator';
import { Paginated } from '../common/dto/paginated-response.dto';
import { ContactsService } from './contacts.service';
import { CreateContactDto } from './dto/create-contact.dto';
import { UpdateContactDto } from './dto/update-contact.dto';
import { QueryContactsDto } from './dto/query-contacts.dto';
import { ContactResponseDto } from './dto/contact-response.dto';
import { ContactMapper } from './contact.mapper';

const ERR = ApiErrorResponseDto;
const NOT_FOUND = 'CONTACT_NOT_FOUND: contato inexistente';
const NOT_OWNER = 'ACCESS_DENIED: contato de outro usuário';
const INVALID_ID = 'VALIDATION_FAILED / BAD_REQUEST: id não-UUID ou corpo inválido';
const PLAN_REQUIRED = 'PLAN_REQUIRED (details.requiredPlan = premium): exige o plano Premium';
const EMAIL_IN_USE = 'CONTACT_EMAIL_IN_USE: já existe contato do usuário com este e-mail';

@ApiTags('contacts')
@ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
// Plano por método: rebaixado ainda lê seus contatos; criar/editar/remover exige PREMIUM
@UseGuards(AuthGuard, TierGuard)
@Controller('contacts')
export class ContactsController {
  constructor(private readonly contactsService: ContactsService) {}

  @Post()
  @RequiresTier(Plan.PREMIUM)
  @ApiOperation({ summary: 'Cria um contato (e-mail único por usuário, sem caixa)' })
  @ApiCreatedResponse({ type: ContactResponseDto, description: 'Contato criado' })
  @ApiBadRequestResponse({ type: ERR, description: 'VALIDATION_FAILED: corpo inválido' })
  @ApiForbiddenResponse({ type: ERR, description: PLAN_REQUIRED })
  @ApiConflictResponse({ type: ERR, description: EMAIL_IN_USE })
  async create(
    @CurrentUser() user: User,
    @Body() dto: CreateContactDto,
  ): Promise<ContactResponseDto> {
    return ContactMapper.toDto(await this.contactsService.create(user.id, dto));
  }

  @Get()
  @ApiOperation({
    summary: 'Lista os contatos (paginado, por nome)',
    description: 'search filtra por parte do nome ou do e-mail, sem caixa.',
  })
  @ApiPaginatedResponse(ContactResponseDto, { description: 'Página de contatos' })
  @ApiBadRequestResponse({
    type: ERR,
    description: 'VALIDATION_FAILED: page/limit/search inválidos',
  })
  async findAll(
    @CurrentUser() user: User,
    @Query() query: QueryContactsDto,
  ): Promise<Paginated<ContactResponseDto>> {
    const page = await this.contactsService.findAll(user.id, query);
    return { ...page, data: page.data.map((c) => ContactMapper.toDto(c)) };
  }

  @Get(':id')
  @ApiUuidParam()
  @ApiOperation({ summary: 'Detalha um contato' })
  @ApiOkResponse({ type: ContactResponseDto, description: 'Contato' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID_ID })
  @ApiForbiddenResponse({ type: ERR, description: NOT_OWNER })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  async findOne(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ContactResponseDto> {
    return ContactMapper.toDto(await this.contactsService.findOne(id, user.id));
  }

  @Patch(':id')
  @ApiUuidParam()
  @RequiresTier(Plan.PREMIUM)
  @ApiOperation({
    summary: 'Edita um contato',
    description:
      'phone null (ou vazio) limpa o telefone; email não aceita null nem vazio — só pode ser ' +
      'trocado por outro válido (C27); name não aceita null.',
  })
  @ApiOkResponse({ type: ContactResponseDto, description: 'Contato atualizado' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID_ID })
  @ApiForbiddenResponse({ type: ERR, description: `${PLAN_REQUIRED}; ${NOT_OWNER}` })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  @ApiConflictResponse({ type: ERR, description: EMAIL_IN_USE })
  async update(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateContactDto,
  ): Promise<ContactResponseDto> {
    return ContactMapper.toDto(await this.contactsService.update(id, user.id, dto));
  }

  @Delete(':id')
  @ApiUuidParam()
  @RequiresTier(Plan.PREMIUM)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Remove um contato (bloqueado se tiver splits)' })
  @ApiNoContentResponse({ description: 'Contato removido' })
  @ApiBadRequestResponse({ type: ERR, description: INVALID_ID })
  @ApiForbiddenResponse({ type: ERR, description: `${PLAN_REQUIRED}; ${NOT_OWNER}` })
  @ApiNotFoundResponse({ type: ERR, description: NOT_FOUND })
  @ApiConflictResponse({
    type: ERR,
    description: 'CONTACT_HAS_SPLITS: contato tem splits e não pode ser removido',
  })
  remove(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string): Promise<void> {
    return this.contactsService.remove(id, user.id);
  }
}
