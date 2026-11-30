import { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { QueryFailedError } from 'typeorm';
import { UsersController } from '../src/users/users.controller';
import { UsersService } from '../src/users/users.service';
import { AuthGuard } from '../src/auth/guards/auth.guard';
import { FirebaseAdminService } from '../src/firebase/firebase-admin.service';
import { configureApp } from '../src/app.setup';
import { ErrorMessages } from '../src/common/constants/error-messages';
import { User } from '../src/users/entities/user.entity';

/**
 * Contrato HTTP de `DELETE /v1/users/me` (spec §7) e D39 pela borda HTTP, sem banco nem Redis:
 * `UsersController` + `configureApp` (versionamento, `ValidationPipe` e `DeletedUserFilter`
 * globais, como no `main.ts`) + `RecentAuthGuard` real. `AuthGuard` injeta o usuário;
 * `FirebaseAdminService` e `UsersService` são mocks.
 */
describe('DELETE /v1/users/me (e2e HTTP)', () => {
  let app: INestApplication;
  let usersService: { deleteAccount: jest.Mock; updateProfile: jest.Mock };
  let firebaseAdmin: { verifyIdToken: jest.Mock };

  const user = { id: 'user-uuid-1', firebaseUid: 'fb-uid-1' } as User;
  const nowSeconds = () => Math.floor(Date.now() / 1000);
  const authAgo = (seconds: number) => ({
    uid: user.firebaseUid,
    auth_time: nowSeconds() - seconds,
  });

  const del = (body: object) =>
    request(app.getHttpServer())
      .delete('/v1/users/me')
      .set('Authorization', 'Bearer token-recente')
      .send(body);

  beforeAll(async () => {
    usersService = { deleteAccount: jest.fn(), updateProfile: jest.fn() };
    firebaseAdmin = { verifyIdToken: jest.fn() };

    const moduleRef = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [
        { provide: UsersService, useValue: usersService },
        { provide: FirebaseAdminService, useValue: firebaseAdmin },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate: (ctx: ExecutionContext) => {
          ctx.switchToHttp().getRequest<{ user: User }>().user = user;
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    configureApp(app, { server: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(() => {
    usersService.deleteAccount.mockReset();
    usersService.updateProfile.mockReset();
    firebaseAdmin.verifyIdToken.mockReset().mockResolvedValue(authAgo(10));
  });

  it.each([
    ['"excluir" (minúsculas)', { confirmation: 'excluir' }],
    ['vazia', { confirmation: '' }],
    ['ausente', {}],
  ])(
    'confirmação %s → 400 ACCOUNT_DELETION_CONFIRMATION, nada é excluído (D36)',
    async (_case, body) => {
      const res = await del(body).expect(400);

      expect(res.body).toEqual({
        statusCode: 400,
        code: 'ACCOUNT_DELETION_CONFIRMATION',
        message: ErrorMessages.ACCOUNT_DELETION_CONFIRMATION,
        error: 'Bad Request',
      });
      expect(usersService.deleteAccount).not.toHaveBeenCalled();
    },
  );

  it('campo extra no body → 400 VALIDATION_FAILED (forbidNonWhitelisted), nada é excluído', async () => {
    const res = await del({ confirmation: 'EXCLUIR', userId: 'outro' }).expect(400);

    expect(res.body.code).toBe('VALIDATION_FAILED');
    expect(usersService.deleteAccount).not.toHaveBeenCalled();
  });

  it('confirmação não-string ou acima de 20 caracteres → 400 VALIDATION_FAILED', async () => {
    for (const confirmation of [123, 'E'.repeat(21)]) {
      const res = await del({ confirmation }).expect(400);
      expect(res.body.code).toBe('VALIDATION_FAILED');
    }
    expect(usersService.deleteAccount).not.toHaveBeenCalled();
  });

  it('login antigo com confirmação errada → 401 REAUTH_REQUIRED (RecentAuthGuard vem antes)', async () => {
    firebaseAdmin.verifyIdToken.mockResolvedValue(authAgo(301));

    const res = await del({ confirmation: 'excluir' }).expect(401);

    expect(res.body.code).toBe('REAUTH_REQUIRED');
    expect(usersService.deleteAccount).not.toHaveBeenCalled();
  });

  it('login de 301 s atrás → 401 REAUTH_REQUIRED, nada é excluído', async () => {
    firebaseAdmin.verifyIdToken.mockResolvedValue(authAgo(301));

    const res = await del({ confirmation: 'EXCLUIR' }).expect(401);

    expect(res.body.message).toBe(ErrorMessages.REAUTH_REQUIRED);
    expect(res.body.code).toBe('REAUTH_REQUIRED');
    expect(firebaseAdmin.verifyIdToken).toHaveBeenCalledWith('token-recente', true);
    expect(usersService.deleteAccount).not.toHaveBeenCalled();
  });

  it("exclusão concluída ('deleted') → 204 sem corpo", async () => {
    usersService.deleteAccount.mockResolvedValue('deleted');

    const res = await del({ confirmation: 'EXCLUIR' }).expect(204);

    expect(res.text).toBe('');
    expect(usersService.deleteAccount).toHaveBeenCalledWith({
      id: user.id,
      firebaseUid: user.firebaseUid,
    });
  });

  it("exclusão em andamento ('pending') → 202", async () => {
    usersService.deleteAccount.mockResolvedValue('pending');

    await del({ confirmation: 'EXCLUIR' }).expect(202);
  });

  it('D39: escrita com sessão residual cai em 23503 FK_transactions_user → 401, nunca 500', async () => {
    usersService.updateProfile.mockRejectedValue(
      new QueryFailedError(
        'INSERT ...',
        [],
        Object.assign(new Error('violates foreign key constraint'), {
          code: '23503',
          constraint: 'FK_transactions_user',
        }),
      ),
    );

    const res = await request(app.getHttpServer())
      .patch('/v1/users/me')
      .set('Authorization', 'Bearer token-residual')
      .send({ displayName: 'Fantasma' })
      .expect(401);

    expect(res.body.message).toBe(ErrorMessages.INVALID_TOKEN);
    expect(res.body.code).toBe('INVALID_TOKEN');
  });

  it('23503 em FK que não aponta para users segue como 500 (o filtro não mascara)', async () => {
    usersService.updateProfile.mockRejectedValue(
      new QueryFailedError(
        'INSERT ...',
        [],
        Object.assign(new Error('violates foreign key constraint'), {
          code: '23503',
          constraint: 'FK_transactions_card',
        }),
      ),
    );

    await request(app.getHttpServer())
      .patch('/v1/users/me')
      .set('Authorization', 'Bearer token')
      .send({ displayName: 'X' })
      .expect(500);
  });
});
