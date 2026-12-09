import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { configureApp } from '../app.setup';
import { buildOpenApiDocument } from '../config/swagger.config';
import { AuthGuard } from '../auth/guards/auth.guard';
import { RecentAuthGuard } from '../auth/guards/recent-auth.guard';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { PreferredLanguage, User } from './entities/user.entity';
import { Plan } from './enums/plan.enum';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UserMapper } from './user.mapper';

const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';

const user = (over: Record<string, unknown> = {}): User =>
  ({
    id: 'uuid-1',
    firebaseUid: 'firebase-uid-1',
    email: 'test@example.com',
    displayName: 'Test User',
    plan: Plan.BASIC,
    preferredLanguage: PreferredLanguage.PT_BR,
    authProvider: 'password',
    documentType: null,
    document: null,
    createdAt: new Date('2026-01-15T10:00:00.000Z'),
    updatedAt: new Date('2026-01-16T10:00:00.000Z'),
    ...over,
  }) as unknown as User;

describe('UpdateProfileDto', () => {
  it('null explícito em qualquer campo é inválido (nenhum campo do perfil é limpável)', async () => {
    for (const field of ['displayName', 'preferredLanguage', 'documentType', 'document']) {
      const errors = await validate(plainToInstance(UpdateProfileDto, { [field]: null }));
      expect(errors.map((e) => e.property)).toEqual([field]);
    }
  });

  it('corpo vazio e campos parciais válidos passam', async () => {
    expect(await validate(plainToInstance(UpdateProfileDto, {}))).toEqual([]);
    expect(await validate(plainToInstance(UpdateProfileDto, { displayName: 'Novo' }))).toEqual([]);
  });
});

describe('UserMapper', () => {
  it('displayName null (perfil em cache de antes da migration NOT NULL) sai como "" — o contrato documenta string', () => {
    expect(UserMapper.toDto(user({ displayName: null })).displayName).toBe('');
    expect(UserMapper.toDto(user()).displayName).toBe('Test User');
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Contrato HTTP de users (C5, C8, C11)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let service: { updateProfile: jest.Mock; deleteAccount: jest.Mock };
  let doc: any;

  beforeAll(async () => {
    service = { updateProfile: jest.fn(), deleteAccount: jest.fn() };
    const moduleRef = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [{ provide: UsersService, useValue: service }],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().user = user();
          return true;
        },
      })
      .overrideGuard(RecentAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    doc = buildOpenApiDocument(app);
    await app.init();
    http = request(app.getHttpServer());
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    service.updateProfile.mockResolvedValue(user({ displayName: 'Novo' }));
  });

  describe('saída', () => {
    it('GET /v1/users/me → só campos do cliente, nulos presentes, datas ISO', async () => {
      const res = await http.get('/v1/users/me').expect(200);
      expect(res.body).toEqual({
        id: 'uuid-1',
        email: 'test@example.com',
        displayName: 'Test User',
        plan: 'basic',
        preferredLanguage: 'pt-BR',
        authProvider: 'password',
        documentType: null,
        document: null,
        createdAt: '2026-01-15T10:00:00.000Z',
        updatedAt: '2026-01-16T10:00:00.000Z',
      });
      expect(res.body).not.toHaveProperty('firebaseUid');
    });

    it('PATCH /v1/users/me → mesmo formato', async () => {
      const res = await http.patch('/v1/users/me').send({ displayName: 'Novo' }).expect(200);
      expect(service.updateProfile).toHaveBeenCalledWith('uuid-1', { displayName: 'Novo' });
      expect(res.body.displayName).toBe('Novo');
      expect(res.body).not.toHaveProperty('firebaseUid');
    });
  });

  describe('entrada', () => {
    it('PATCH com null → 400 VALIDATION_FAILED (nunca 500)', async () => {
      for (const field of ['displayName', 'preferredLanguage', 'documentType', 'document']) {
        const res = await http
          .patch('/v1/users/me')
          .send({ [field]: null })
          .expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
      }
      expect(service.updateProfile).not.toHaveBeenCalled();
    });

    it('campo interno no corpo (plan, firebaseUid) → 400 (whitelist)', async () => {
      await http.patch('/v1/users/me').send({ plan: 'premium' }).expect(400);
      await http.patch('/v1/users/me').send({ firebaseUid: 'x' }).expect(400);
      expect(service.updateProfile).not.toHaveBeenCalled();
    });
  });

  describe('Swagger', () => {
    const op = (path: string, method: string) => doc.paths[path][method];

    it('toda rota tem summary e todo erro usa ApiErrorResponseDto com description', () => {
      const ops = Object.entries(doc.paths as Record<string, Record<string, any>>)
        .filter(([p]) => p.startsWith('/v1/users'))
        .flatMap(([, methods]) => Object.values(methods));
      expect(ops).toHaveLength(3);
      for (const o of ops) {
        expect(o.summary).toMatch(/\S/);
        for (const [status, res] of Object.entries(o.responses as Record<string, any>)) {
          expect(res.description).toMatch(/\S/);
          if (Number(status) >= 400) {
            expect(res.content['application/json'].schema.$ref).toBe(ERROR_REF);
          }
        }
      }
    });

    it.each([
      ['get', ['200', '401', '503']],
      ['patch', ['200', '400', '401', '503']],
      ['delete', ['202', '204', '400', '401', '429', '503']],
    ])('/v1/users/me %s documenta %p', (method, statuses) => {
      expect(Object.keys(op('/v1/users/me', method).responses).sort()).toEqual(
        [...statuses].sort(),
      );
    });

    it('PATCH 400 cita VALIDATION_FAILED e DOCUMENT_UNAVAILABLE; DELETE cita os códigos', () => {
      const patch = op('/v1/users/me', 'patch').responses;
      expect(patch['400'].description).toContain('VALIDATION_FAILED');
      expect(patch['400'].description).toContain('DOCUMENT_UNAVAILABLE');
      const del = op('/v1/users/me', 'delete').responses;
      expect(del['400'].description).toContain('ACCOUNT_DELETION_CONFIRMATION');
      expect(del['400'].description).toContain('VALIDATION_FAILED');
      expect(del['401'].description).toContain('REAUTH_REQUIRED');
      expect(del['503'].description).toContain('AUTH_PROVIDER_UNAVAILABLE');
    });

    it('UserResponseDto: sem firebaseUid, nulos explícitos, datas date-time, enums nomeados', () => {
      const schema = doc.components.schemas.UserResponseDto;
      expect(schema.properties).not.toHaveProperty('firebaseUid');
      expect(schema.properties).not.toHaveProperty('userId');
      expect(schema.properties.document.nullable).toBe(true);
      expect(schema.properties.documentType.nullable).toBe(true);
      expect(schema.properties.createdAt).toMatchObject({ type: 'string', format: 'date-time' });
      expect(schema.properties.plan.$ref).toBe('#/components/schemas/Plan');
      expect(schema.properties.preferredLanguage.$ref).toBe(
        '#/components/schemas/PreferredLanguage',
      );
      expect(schema.required).toEqual(
        expect.arrayContaining(['id', 'email', 'displayName', 'documentType', 'document']),
      );
    });
  });
});
