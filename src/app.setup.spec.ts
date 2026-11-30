import { Body, Controller, Get, INestApplication, NotFoundException, Post } from '@nestjs/common';
import { NestApplicationContext } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { IsString } from 'class-validator';
import * as request from 'supertest';
import { QueryFailedError } from 'typeorm';
import { configureApp, ConfigureAppOptions } from './app.setup';
import { ErrorMessages } from './common/constants/error-messages';

class EchoDto {
  @IsString()
  name!: string;
}

@Controller('probe')
class ProbeController {
  @Get()
  get() {
    return { ok: true };
  }

  @Post()
  echo(@Body() dto: EchoDto) {
    return dto;
  }

  @Get('residual-session')
  residual() {
    throw new QueryFailedError(
      'INSERT ...',
      [],
      Object.assign(new Error('violates foreign key constraint'), {
        code: '23503',
        constraint: 'FK_transactions_user',
      }),
    );
  }

  @Get('other-db-error')
  otherDbError() {
    throw new QueryFailedError(
      'INSERT ...',
      [],
      Object.assign(new Error('duplicate key value password=x'), {
        code: '23505',
        constraint: 'IDX_users_email',
      }),
    );
  }

  @Get('missing-card')
  missingCard() {
    throw new NotFoundException(ErrorMessages.NOT_FOUND.CARD);
  }
}

describe('configureApp', () => {
  const originalEnv = process.env;
  let app: INestApplication;

  const build = async (options?: ConfigureAppOptions) => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, options);
    await app.init();
    return request(app.getHttpServer());
  };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.CORS_ORIGINS;
    delete process.env.CORS_ORIGIN;
    delete process.env.APP_ENV;
    delete process.env.NODE_ENV;
  });

  afterEach(async () => {
    await app?.close();
    process.env = originalEnv;
  });

  describe('sempre', () => {
    it('versiona por URI com padrão 1: /v1/probe → 200, /probe → 404', async () => {
      const http = await build();
      await http.get('/v1/probe').expect(200, { ok: true });
      await http.get('/probe').expect(404);
    });

    it('ValidationPipe global com whitelist + forbidNonWhitelisted', async () => {
      const http = await build();
      await http.post('/v1/probe').send({ name: 'a' }).expect(201, { name: 'a' });
      await http.post('/v1/probe').send({ name: 'a', extra: 1 }).expect(400);
      await http.post('/v1/probe').send({}).expect(400);
    });

    it('documento Swagger gerado depois de configureApp já sai com /v1', async () => {
      await build();
      const doc = SwaggerModule.createDocument(app, new DocumentBuilder().build());
      expect(Object.keys(doc.paths)).toEqual(
        expect.arrayContaining(['/v1/probe', '/v1/probe/residual-session']),
      );
      expect(doc.paths['/probe']).toBeUndefined();
    });

    it('DeletedUserFilter global: 23503 em FK_*_user → 401 INVALID_TOKEN', async () => {
      const http = await build();
      const res = await http.get('/v1/probe/residual-session').expect(401);
      expect(res.body).toEqual({
        statusCode: 401,
        code: 'INVALID_TOKEN',
        message: ErrorMessages.INVALID_TOKEN,
        error: 'Unauthorized',
      });
    });

    it('outro erro de banco cai no filtro de formato: 500 INTERNAL_ERROR genérico', async () => {
      const http = await build();
      const res = await http.get('/v1/probe/other-db-error').expect(500);
      expect(res.body).toEqual({
        statusCode: 500,
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        error: 'Internal Server Error',
      });
    });

    it('erro de domínio sai com code derivado de ErrorMessages', async () => {
      const http = await build();
      const res = await http.get('/v1/probe/missing-card').expect(404);
      expect(res.body.code).toBe('CARD_NOT_FOUND');
    });

    it('ValidationPipe global usa o exceptionFactory: VALIDATION_FAILED com errors', async () => {
      const http = await build();
      const res = await http.post('/v1/probe').send({ name: 1, extra: 1 }).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(res.body.message).toHaveLength(2);
      expect(res.body.errors).toHaveLength(2);
    });
  });

  describe('shutdown hooks (F15)', () => {
    let enableShutdownHooks: jest.SpyInstance;

    beforeEach(() => {
      enableShutdownHooks = jest.spyOn(NestApplicationContext.prototype, 'enableShutdownHooks');
    });

    afterEach(() => enableShutdownHooks.mockRestore());

    it('server: true liga enableShutdownHooks (SIGTERM do orquestrador fecha conexões)', async () => {
      await build({ server: true });
      expect(enableShutdownHooks).toHaveBeenCalledTimes(1);
    });

    it('server: false (e2e/OpenAPI) e padrão não registram listeners de sinal', async () => {
      await build({ server: false });
      await app.close();
      await build();
      expect(enableShutdownHooks).not.toHaveBeenCalled();
    });
  });

  describe('server: false (e2e/OpenAPI)', () => {
    it('não aplica CORS nem helmet', async () => {
      const http = await build({ server: false });
      const res = await http.get('/v1/probe').set('Origin', 'http://localhost:5173').expect(200);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBeUndefined();
    });
  });

  describe('server: true', () => {
    it('aplica helmet', async () => {
      const http = await build({ server: true });
      const res = await http.get('/v1/probe').expect(200);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
    });

    it('helmet em ambiente implantado pede upgrade-insecure-requests', async () => {
      process.env.APP_ENV = 'staging';
      process.env.CORS_ORIGINS = 'https://app.example.com';
      const http = await build({ server: true });
      const res = await http.get('/v1/probe').expect(200);
      expect(res.headers['content-security-policy']).toContain('upgrade-insecure-requests');
    });

    it('CORS libera origem da allowlist, sem credentials, com Retry-After exposto', async () => {
      process.env.CORS_ORIGINS = 'http://localhost:5173';
      const http = await build({ server: true });
      const res = await http.get('/v1/probe').set('Origin', 'http://localhost:5173').expect(200);
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(res.headers['access-control-allow-credentials']).toBeUndefined();
      expect(res.headers['access-control-expose-headers']).toBe('Retry-After');
    });

    it('preflight devolve métodos, headers e max-age do contrato', async () => {
      const http = await build({ server: true });
      const res = await http
        .options('/v1/probe')
        .set('Origin', 'http://localhost:5173')
        .set('Access-Control-Request-Method', 'PATCH')
        .expect(204);
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(res.headers['access-control-allow-methods']).toBe('GET,POST,PATCH,DELETE');
      expect(res.headers['access-control-allow-headers']).toBe(
        'Authorization,Content-Type,Accept-Language',
      );
      expect(res.headers['access-control-max-age']).toBe('600');
    });

    it('origem fora da allowlist não recebe Access-Control-Allow-Origin', async () => {
      const http = await build({ server: true });
      const res = await http.get('/v1/probe').set('Origin', 'https://evil.example.com').expect(200);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('falha no boot quando a configuração de CORS é inválida', async () => {
      process.env.APP_ENV = 'production';
      process.env.NODE_ENV = 'production';
      await expect(build({ server: true })).rejects.toThrow(/CORS_ORIGINS/);
    });
  });
});
