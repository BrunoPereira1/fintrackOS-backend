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

  it('POST /v1/auth/register com displayName: null → 400 VALIDATION_FAILED sem chamar o service (C20)', async () => {
    authService.register.mockClear();
    const res = await request(app.getHttpServer()).post('/v1/auth/register').send({
      email: 'bruno@exemplo.com',
      password: 'senha-forte',
      displayName: null,
      documentType: 'cpf',
      document: '529.982.247-25',
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(res.body.errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'displayName' })]),
    );
    expect(authService.register).not.toHaveBeenCalled();
  });
});
