import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { UpdateContactDto } from './dto/update-contact.dto';
import * as request from 'supertest';
import { configureApp } from '../app.setup';
import { buildOpenApiDocument } from '../config/swagger.config';
import { AuthGuard } from '../auth/guards/auth.guard';
import { TierGuard } from '../auth/guards/tier.guard';
import { Plan } from '../users/enums/plan.enum';
import { ContactsController } from './contacts.controller';
import { ContactsService } from './contacts.service';
import { Contact } from './entities/contact.entity';
import { User } from '../users/entities/user.entity';

const USER = { id: 'user-1', plan: Plan.PREMIUM } as User;
const ID = '0b6c1a52-3a9e-4c55-8f0e-2f1f5a3e9c11';
const ERROR_REF = '#/components/schemas/ApiErrorResponseDto';

const contact = (): Contact =>
  ({
    id: ID,
    name: 'Ana',
    email: 'ana@x.com',
    phone: '+5581999999999',
    userId: USER.id,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  }) as Contact;

const EXPECTED = {
  id: ID,
  name: 'Ana',
  email: 'ana@x.com',
  phone: '+5581999999999',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

describe('ContactsController (resposta sem userId)', () => {
  const service = {
    create: jest.fn(),
    findAll: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  };
  const controller = new ContactsController(service as unknown as ContactsService);

  beforeEach(() => jest.clearAllMocks());

  it('create/findOne/update devolvem o DTO com telefone e sem userId', async () => {
    service.create.mockResolvedValue(contact());
    service.findOne.mockResolvedValue(contact());
    service.update.mockResolvedValue(contact());

    for (const dto of [
      await controller.create(USER, { name: 'Ana' }),
      await controller.findOne(USER, ID),
      await controller.update(USER, ID, {}),
    ]) {
      expect(dto).toMatchObject({ id: ID, phone: '+5581999999999' });
      expect(dto).not.toHaveProperty('userId');
    }
    expect(service.findOne).toHaveBeenCalledWith(ID, USER.id);
  });

  it('findAll mapeia cada item e mantém a paginação', async () => {
    service.findAll.mockResolvedValue({ data: [contact()], total: 1, page: 1, limit: 20 });
    const res = await controller.findAll(USER, { page: 1, limit: 20 });
    expect(res).toMatchObject({ total: 1, page: 1, limit: 20 });
    expect(res.data[0]).not.toHaveProperty('userId');
    expect(res.data[0]).toMatchObject({ id: ID, name: 'Ana' });
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('Contrato HTTP de contatos (C5, C6, C7, C11)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let service: Record<string, jest.Mock>;
  let doc: any;

  beforeAll(async () => {
    service = {
      create: jest.fn(),
      findAll: jest.fn(),
      findOne: jest.fn(),
      update: jest.fn(),
      remove: jest.fn(),
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [ContactsController],
      providers: [{ provide: ContactsService, useValue: service }],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest().user = USER;
          return true;
        },
      })
      .overrideGuard(TierGuard)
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
    service.create.mockResolvedValue(contact());
    service.findAll.mockResolvedValue({ data: [contact()], total: 1, page: 1, limit: 20 });
    service.findOne.mockResolvedValue(contact());
    service.update.mockResolvedValue(contact());
    service.remove.mockResolvedValue(undefined);
  });

  describe('saída', () => {
    it('GET /v1/contacts → página { data, total, page, limit } sem userId', async () => {
      const res = await http.get('/v1/contacts?page=2&limit=5&search=an').expect(200);
      expect(service.findAll).toHaveBeenCalledWith(
        USER.id,
        expect.objectContaining({ page: 2, limit: 5, search: 'an' }),
      );
      expect(res.body).toEqual({ data: [EXPECTED], total: 1, page: 1, limit: 20 });
    });

    it('POST/GET :id/PATCH → contato do dono (com telefone, sem userId); DELETE → 204', async () => {
      expect((await http.post('/v1/contacts').send({ name: 'Ana' }).expect(201)).body).toEqual(
        EXPECTED,
      );
      expect((await http.get(`/v1/contacts/${ID}`).expect(200)).body).toEqual(EXPECTED);
      expect(
        (await http.patch(`/v1/contacts/${ID}`).send({ name: 'Ana' }).expect(200)).body,
      ).toEqual(EXPECTED);
      await http.delete(`/v1/contacts/${ID}`).expect(204);
      expect(service.remove).toHaveBeenCalledWith(ID, USER.id);
    });
  });

  describe('entrada', () => {
    it('PATCH: name null → 400 VALIDATION_FAILED (nunca 500); phone null limpa o campo', async () => {
      const res = await http.patch(`/v1/contacts/${ID}`).send({ name: null }).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
      expect(service.update).not.toHaveBeenCalled();

      await http.patch(`/v1/contacts/${ID}`).send({ phone: null }).expect(200);
      expect(service.update).toHaveBeenCalledWith(ID, USER.id, { phone: null });
    });

    describe('C27: e-mail do contato não é removível na edição', () => {
      it.each([
        ['null', null],
        ['""', ''],
        ['só espaços', '   '],
      ])('PATCH email %s → 400 VALIDATION_FAILED e service não chamado', async (_, email) => {
        const res = await http.patch(`/v1/contacts/${ID}`).send({ email }).expect(400);
        expect(res.body.code).toBe('VALIDATION_FAILED');
        expect(service.update).not.toHaveBeenCalled();
      });

      it('PATCH email null junto com phone null → 400 (nada é alterado)', async () => {
        await http.patch(`/v1/contacts/${ID}`).send({ email: null, phone: null }).expect(400);
        expect(service.update).not.toHaveBeenCalled();
      });

      it('PATCH troca por e-mail válido → 200', async () => {
        await http.patch(`/v1/contacts/${ID}`).send({ email: 'novo@x.com' }).expect(200);
        expect(service.update).toHaveBeenCalledWith(ID, USER.id, { email: 'novo@x.com' });
      });

      it('POST com email null → 201 (na criação continua opcional, C22)', async () => {
        await http.post('/v1/contacts').send({ name: 'Ana', email: null }).expect(201);
        expect(service.create).toHaveBeenCalledWith(USER.id, { name: 'Ana', email: null });
      });
    });

    it('corpo inválido, campo extra, id não-UUID e paginação inválida → 400', async () => {
      await http.post('/v1/contacts').send({ name: '   ' }).expect(400);
      await http.post('/v1/contacts').send({ name: 'Ana', userId: 'x' }).expect(400);
      await http.get('/v1/contacts/abc').expect(400);
      await http.get('/v1/contacts?page=0').expect(400);
      expect(service.create).not.toHaveBeenCalled();
    });
  });

  describe('Swagger', () => {
    const op = (path: string, method: string) => doc.paths[path][method];

    it('toda rota tem summary e todo erro usa ApiErrorResponseDto com description', () => {
      const ops = Object.entries(doc.paths as Record<string, Record<string, any>>)
        .filter(([p]) => p.startsWith('/v1/contacts'))
        .flatMap(([, methods]) => Object.values(methods));
      expect(ops).toHaveLength(5);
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
      ['/v1/contacts', 'post', ['201', '400', '403', '409']],
      ['/v1/contacts', 'get', ['200', '400']],
      ['/v1/contacts/{id}', 'get', ['200', '400', '403', '404']],
      ['/v1/contacts/{id}', 'patch', ['200', '400', '403', '404', '409']],
      ['/v1/contacts/{id}', 'delete', ['204', '400', '403', '404', '409']],
    ])('%s %s documenta %p', (path, method, statuses) => {
      expect(Object.keys(op(path, method).responses).sort()).toEqual(
        [...statuses, '401', '503'].sort(),
      );
    });

    it('409 cita os codes; lista usa o envelope paginado genérico', () => {
      expect(op('/v1/contacts', 'post').responses['409'].description).toContain(
        'CONTACT_EMAIL_IN_USE',
      );
      expect(op('/v1/contacts/{id}', 'patch').responses['409'].description).toContain(
        'CONTACT_EMAIL_IN_USE',
      );
      expect(op('/v1/contacts/{id}', 'delete').responses['409'].description).toContain(
        'CONTACT_HAS_SPLITS',
      );
      const schema = op('/v1/contacts', 'get').responses['200'].content['application/json'].schema;
      expect(JSON.stringify(schema)).toContain('PaginatedResponseDto');
      expect(JSON.stringify(schema)).toContain('ContactResponseDto');
      expect(doc.components.schemas.PaginatedContactsResponseDto).toBeUndefined();
    });

    it('ContactResponseDto: email/phone nullable e obrigatórios, sem userId', () => {
      const schema = doc.components.schemas.ContactResponseDto;
      for (const f of ['email', 'phone']) {
        expect(schema.properties[f].nullable).toBe(true);
        expect(schema.required).toContain(f);
      }
      expect(schema.properties).not.toHaveProperty('userId');
    });

    it('UpdateContactDto: phone string nullable (null limpa); email sem nullable (C27)', () => {
      const schema = doc.components.schemas.UpdateContactDto;
      expect(schema.properties.phone).toMatchObject({ type: 'string', nullable: true });
      expect(schema.properties.email).toMatchObject({ type: 'string', format: 'email' });
      expect(schema.properties.email.nullable).toBeUndefined();
      for (const f of ['email', 'phone']) expect(schema.required ?? []).not.toContain(f);
      expect(schema.properties.email.maxLength).toBe(254);
      expect(schema.properties.phone.maxLength).toBe(32);
      expect(schema.properties.name.nullable).toBeUndefined();
    });
  });

  describe('UpdateContactDto (validação)', () => {
    const errorsFor = async (plain: Record<string, unknown>) =>
      (await validate(plainToInstance(UpdateContactDto, plain))).map((e) => e.property);

    it('null em phone é aceito (limpa); null/"" em email e null em name → erro (C27)', async () => {
      expect(await errorsFor({ phone: null })).toEqual([]);
      expect(await errorsFor({})).toEqual([]);
      expect(await errorsFor({ email: null })).toEqual(['email']);
      expect(await errorsFor({ email: '' })).toEqual(['email']);
      expect(await errorsFor({ name: null })).toEqual(['name']);
    });

    it('mantém os validadores: e-mail inválido, e-mail > 254 e phone > 32 falham', async () => {
      expect(await errorsFor({ email: 'nao-e-email' })).toEqual(['email']);
      expect(await errorsFor({ email: `${'a'.repeat(250)}@x.com` })).toEqual(['email']);
      expect(await errorsFor({ phone: '1'.repeat(33) })).toEqual(['phone']);
      expect(await errorsFor({ phone: 123 })).toEqual(['phone']);
    });
  });
});
