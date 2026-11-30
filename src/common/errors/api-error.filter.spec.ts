import {
  ArgumentsHost,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpException,
  INestApplication,
  Logger,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  ValidationPipe,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { ThrottlerException } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { IsArray, IsInt, IsString, MaxLength, ValidateNested } from 'class-validator';
import * as request from 'supertest';
import { Plan } from '../../users/enums/plan.enum';
import { ErrorMessages } from '../constants/error-messages';
import { ApiErrorFilter } from './api-error.filter';
import { planRequiredException } from './error-codes';
import { validationExceptionFactory } from './validation-exception.factory';

class ProbeDto {
  @IsString()
  name!: string;

  @IsInt()
  amountCents!: number;
}

class NestedItemDto {
  @IsString()
  @MaxLength(255)
  name!: string;
}

class NestedProbeDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => NestedItemDto)
  items!: NestedItemDto[];
}

@Controller('probe')
class ProbeController {
  @Get('card')
  card() {
    throw new NotFoundException(ErrorMessages.NOT_FOUND.CARD);
  }

  @Get('uuid/:id')
  uuid(@Param('id', ParseUUIDPipe) id: string) {
    return { id };
  }

  @Get('throttled')
  throttled() {
    throw new ThrottlerException();
  }

  @Get('crash')
  crash() {
    throw new Error('db password=x');
  }

  @Get('crash-pii')
  crashPii() {
    // Mensagem de SDK/PG pode ecoar PII (inclusive em várias linhas)
    throw Object.assign(
      new Error('user joao@exemplo.com not found\nkey (email)=(joao@exemplo.com)'),
      {
        code: 'auth/user-not-found',
      },
    );
  }

  @Get('crash-string')
  crashString() {
    throw 'falhou para maria@exemplo.com';
  }

  @Get('plan')
  plan() {
    throw planRequiredException(Plan.PREMIUM);
  }

  @Get('teapot')
  teapot() {
    throw new HttpException('I am a teapot', 418);
  }

  @Get('bad-code-known-message')
  badCodeKnown() {
    throw new NotFoundException({ code: 'card-not-found', message: ErrorMessages.NOT_FOUND.CARD });
  }

  @Get('bad-code-unknown-message')
  badCodeUnknown() {
    throw new ConflictException({ code: 42, message: 'something odd' });
  }

  @Get('custom-code')
  customCode() {
    throw new ConflictException({ code: 'SOME_CUSTOM_CODE', message: 'something odd' });
  }

  @Post()
  create(@Body() dto: ProbeDto) {
    return dto;
  }

  @Post('nested')
  nested(@Body() dto: NestedProbeDto) {
    return dto;
  }
}

describe('ApiErrorFilter', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let loggerError: jest.SpyInstance;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        exceptionFactory: validationExceptionFactory,
      }),
    );
    app.useGlobalFilters(new ApiErrorFilter(app.get(HttpAdapterHost).httpAdapter));
    await app.init();
    http = request(app.getHttpServer());
  });

  beforeEach(() => {
    loggerError = jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(() => app.close());

  it('mensagem de ErrorMessages → code derivado da chave', async () => {
    const res = await http.get('/probe/card').expect(404);
    expect(res.body).toEqual({
      statusCode: 404,
      code: 'CARD_NOT_FOUND',
      message: 'Card not found',
      error: 'Not Found',
    });
  });

  it('ParseUUIDPipe → 400 BAD_REQUEST', async () => {
    const res = await http.get('/probe/uuid/nope').expect(400);
    expect(res.body).toEqual({
      statusCode: 400,
      code: 'BAD_REQUEST',
      message: 'Validation failed (uuid is expected)',
      error: 'Bad Request',
    });
  });

  it('ThrottlerException → 429 TOO_MANY_REQUESTS', async () => {
    const res = await http.get('/probe/throttled').expect(429);
    expect(res.body.code).toBe('TOO_MANY_REQUESTS');
    expect(res.body.statusCode).toBe(429);
    expect(res.body.error).toBe('Too Many Requests');
  });

  it('erro não-HTTP → 500 INTERNAL_ERROR genérico, sem vazar a mensagem interna, e loga', async () => {
    const res = await http.get('/probe/crash').expect(500);
    expect(res.body).toEqual({
      statusCode: 500,
      code: 'INTERNAL_ERROR',
      message: 'Internal server error',
      error: 'Internal Server Error',
    });
    expect(JSON.stringify(res.body)).not.toContain('password');
    expect(loggerError).toHaveBeenCalled();
    // nem o log carrega a mensagem interna (só errorTag + frames da stack)
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain('password');
  });

  it('500: loga só errorTag + frames da stack — nunca err.message (PII de SDK/PG)', async () => {
    await http.get('/probe/crash-pii').expect(500);

    expect(loggerError).toHaveBeenCalledTimes(1);
    const [tag, stack] = loggerError.mock.calls[0] as [string, string];
    expect(tag).toBe('auth/user-not-found');
    expect(stack).toMatch(/^\s+at /);
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain('exemplo.com');
  });

  it('500 com valor lançado que não é Error: loga só o tag genérico', async () => {
    await http.get('/probe/crash-string').expect(500);

    expect(loggerError).toHaveBeenCalledTimes(1);
    expect(loggerError.mock.calls[0][0]).toBe('UnknownError');
    expect(JSON.stringify(loggerError.mock.calls)).not.toContain('exemplo.com');
  });

  it('4xx sem code próprio fora da tabela → BAD_REQUEST, preservando o status', async () => {
    const res = await http.get('/probe/teapot').expect(418);
    expect(res.body.code).toBe('BAD_REQUEST');
    expect(res.body.message).toBe('I am a teapot');
  });

  it('code do corpo fora de UPPER_SNAKE é ignorado → code derivado da mensagem', async () => {
    const res = await http.get('/probe/bad-code-known-message').expect(404);
    expect(res.body.code).toBe('CARD_NOT_FOUND');
  });

  it('code do corpo não-string/inválido com mensagem desconhecida → code do status', async () => {
    const res = await http.get('/probe/bad-code-unknown-message').expect(409);
    expect(res.body.code).toBe('CONFLICT');
  });

  it('code do corpo válido é preservado', async () => {
    const res = await http.get('/probe/custom-code').expect(409);
    expect(res.body.code).toBe('SOME_CUSTOM_CODE');
  });

  it('validação aninhada mantém o texto do Nest com o caminho do pai', async () => {
    const res = await http
      .post('/probe/nested')
      .send({ items: [{ name: 'x'.repeat(256) }, { name: 'y'.repeat(256) }] })
      .expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.message).toEqual([
      'items.0.name must be shorter than or equal to 255 characters',
      'items.1.name must be shorter than or equal to 255 characters',
    ]);
    expect(res.body.errors).toEqual([
      {
        field: 'items.0.name',
        constraint: 'maxLength',
        message: 'items.0.name must be shorter than or equal to 255 characters',
      },
      {
        field: 'items.1.name',
        constraint: 'maxLength',
        message: 'items.1.name must be shorter than or equal to 255 characters',
      },
    ]);
  });

  it('mesma validação aninhada com o ValidationPipe padrão do Nest gera o mesmo message[]', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    const plain = moduleRef.createNestApplication({ logger: false });
    plain.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await plain.init();
    try {
      const payload = { items: [{ name: 'x'.repeat(256) }, { name: 'y'.repeat(256) }] };
      const nest = await request(plain.getHttpServer()).post('/probe/nested').send(payload);
      const ours = await http.post('/probe/nested').send(payload);
      expect(ours.body.message).toEqual(nest.body.message);
    } finally {
      await plain.close();
    }
  });

  it('validação de DTO com 2 erros → VALIDATION_FAILED, message array e errors[2]', async () => {
    const res = await http.post('/probe').send({ name: 1, amountCents: 12.5 }).expect(400);
    expect(res.body.statusCode).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.error).toBe('Bad Request');
    expect(Array.isArray(res.body.message)).toBe(true);
    expect(res.body.message).toHaveLength(2);
    expect(res.body.errors).toHaveLength(2);
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'name', constraint: 'isString', message: 'name must be a string' },
        expect.objectContaining({ field: 'amountCents', constraint: 'isInt' }),
      ]),
    );
  });

  it('campo extra → VALIDATION_FAILED com constraint whitelistValidation', async () => {
    const res = await http.post('/probe').send({ name: 'a', amountCents: 1, extra: 1 }).expect(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors).toEqual([
      {
        field: 'extra',
        constraint: 'whitelistValidation',
        message: 'property extra should not exist',
      },
    ]);
  });

  it('planRequiredException → 403 PLAN_REQUIRED com details.requiredPlan', async () => {
    const res = await http.get('/probe/plan').expect(403);
    expect(res.body).toEqual({
      statusCode: 403,
      code: 'PLAN_REQUIRED',
      message: ErrorMessages.PLAN_REQUIRED(Plan.PREMIUM),
      error: 'Forbidden',
      details: { requiredPlan: 'premium' },
    });
  });

  describe('headers já enviados', () => {
    const hostFor = (res: object): ArgumentsHost =>
      ({
        getType: () => 'http',
        switchToHttp: () => ({ getResponse: () => res }),
      }) as unknown as ArgumentsHost;

    it('só encerra a resposta (sem reply), como o BaseExceptionFilter', () => {
      const adapter = {
        isHeadersSent: jest.fn().mockReturnValue(true),
        end: jest.fn(),
        reply: jest.fn(),
      };
      const res = {};
      const filter = new ApiErrorFilter(adapter as never);

      filter.catch(new NotFoundException(ErrorMessages.NOT_FOUND.CARD), hostFor(res));

      expect(adapter.isHeadersSent).toHaveBeenCalledWith(res);
      expect(adapter.end).toHaveBeenCalledWith(res);
      expect(adapter.reply).not.toHaveBeenCalled();
    });

    it('headers não enviados → reply com o corpo do contrato', () => {
      const adapter = {
        isHeadersSent: jest.fn().mockReturnValue(false),
        end: jest.fn(),
        reply: jest.fn(),
      };
      const res = {};
      const filter = new ApiErrorFilter(adapter as never);

      filter.catch(new NotFoundException(ErrorMessages.NOT_FOUND.CARD), hostFor(res));

      expect(adapter.end).not.toHaveBeenCalled();
      expect(adapter.reply).toHaveBeenCalledWith(
        res,
        expect.objectContaining({ code: 'CARD_NOT_FOUND' }),
        404,
      );
    });
  });

  it('JSON malformado → 400 BAD_REQUEST no formato do contrato', async () => {
    const res = await http
      .post('/probe')
      .set('Content-Type', 'application/json')
      .send('{"name":')
      .expect(400);
    expect(res.body.code).toBe('BAD_REQUEST');
    expect(res.body.statusCode).toBe(400);
  });
});
