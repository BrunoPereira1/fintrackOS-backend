import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { configureApp } from '../src/app.setup';
import { AuthController } from '../src/auth/auth.controller';
import { AuthService } from '../src/auth/auth.service';
import { AuthGuard } from '../src/auth/guards/auth.guard';

/**
 * C4: o cliente autentica pelo SDK do Firebase; o backend só expõe register e logout.
 * Login, esqueci/redefinir senha não existem mais (404).
 */
describe('Rotas de auth (e2e, C4)', () => {
  let app: INestApplication;
  const authService = { register: jest.fn(), logout: jest.fn() };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [{ provide: AuthService, useValue: authService }],
    })
      .overrideGuard(AuthGuard)
      .useValue({ canActivate: () => false })
      .compile();

    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app, { server: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  it.each(['login', 'forgot-password', 'reset-password'])('POST /v1/auth/%s → 404', (route) => {
    return request(app.getHttpServer()).post(`/v1/auth/${route}`).send({}).expect(404);
  });

  it('POST /v1/auth/logout continua existindo (guard nega → 403, não 404)', () => {
    return request(app.getHttpServer()).post('/v1/auth/logout').expect(403);
  });

  it('POST /v1/auth/register continua existindo (body inválido → 400, não 404)', () => {
    return request(app.getHttpServer()).post('/v1/auth/register').send({}).expect(400);
  });
});
