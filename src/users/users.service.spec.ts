import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError, Repository } from 'typeorm';
import {
  BadRequestException,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { UsersService } from './users.service';
import { FirebaseAdminService } from '../firebase/firebase-admin.service';
import { AccountPurgeQueue } from './account-purge/account-purge.queue';
import { ErrorMessages } from '../common/constants/error-messages';
import { TokenCacheService } from '../auth/token-cache.service';
import { User } from './entities/user.entity';
import { Plan } from './enums/plan.enum';
import { PreferredLanguage } from './entities/user.entity';
import { DocumentType } from './enums/document-type.enum';

const VALID_CPF = '529.982.247-25';
const VALID_CPF_DIGITS = '52998224725';

const uniqueViolation = (constraint: string) =>
  new QueryFailedError(
    'INSERT ...',
    [],
    Object.assign(new Error('duplicate key'), { code: '23505', constraint }),
  );

const mockUser = (): User =>
  ({
    id: 'uuid-1',
    firebaseUid: 'firebase-uid-1',
    email: 'test@example.com',
    displayName: 'Test User',
    plan: Plan.BASIC,
    preferredLanguage: PreferredLanguage.PT_BR,
    createdAt: new Date(),
    updatedAt: new Date(),
  }) as User;

describe('UsersService', () => {
  let service: UsersService;
  let repo: jest.Mocked<Repository<User>>;
  let tokenCache: { invalidateAllSessions: jest.Mock };
  let em: { delete: jest.Mock; query: jest.Mock };
  let firebaseAdmin: { disableAndRevoke: jest.Mock; deleteUser: jest.Mock };
  let purgeQueue: { schedule: jest.Mock };

  beforeEach(async () => {
    em = {
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
      query: jest.fn().mockResolvedValue(undefined),
    };
    firebaseAdmin = {
      disableAndRevoke: jest.fn().mockResolvedValue(undefined),
      deleteUser: jest.fn().mockResolvedValue(undefined),
    };
    purgeQueue = { schedule: jest.fn().mockResolvedValue(undefined) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UsersService,
        {
          provide: getRepositoryToken(User),
          useValue: {
            findOne: jest.fn(),
            create: jest.fn(),
            save: jest.fn(),
            update: jest.fn().mockResolvedValue({ affected: 1, raw: [], generatedMaps: [] }),
            exists: jest.fn().mockResolvedValue(false),
            delete: jest.fn().mockResolvedValue({ affected: 0 }),
            manager: {
              transaction: jest.fn((work: (m: typeof em) => unknown) => work(em)),
            },
          },
        },
        { provide: FirebaseAdminService, useValue: firebaseAdmin },
        { provide: AccountPurgeQueue, useValue: purgeQueue },
        {
          provide: TokenCacheService,
          useValue: { invalidateAllSessions: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    }).compile();

    service = module.get(UsersService);
    repo = module.get(getRepositoryToken(User));
    tokenCache = module.get(TokenCacheService);
  });

  describe('findOrCreate', () => {
    it('returns existing user when found by firebaseUid', async () => {
      const user = mockUser();
      repo.findOne.mockResolvedValue(user);

      const result = await service.findOrCreate({
        firebaseUid: user.firebaseUid,
        email: user.email,
      });

      expect(result).toBe(user);
      expect(repo.create).not.toHaveBeenCalled();
    });

    it('creates and returns a new user when not found', async () => {
      const user = mockUser();
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(user);
      repo.save.mockResolvedValue(user);

      const result = await service.findOrCreate({
        firebaseUid: user.firebaseUid,
        email: user.email,
        displayName: 'Test User',
      });

      expect(repo.create).toHaveBeenCalledWith({
        firebaseUid: user.firebaseUid,
        email: user.email,
        displayName: 'Test User',
        authProvider: 'password',
        documentType: null,
        document: null,
      });
      expect(repo.save).toHaveBeenCalledWith(user);
      expect(result).toBe(user);
    });

    it('corrida em UQ_users_firebase_uid (requisições paralelas) → relê e devolve o usuário', async () => {
      const user = mockUser();
      repo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(user);
      repo.create.mockReturnValue({ ...user } as User);
      repo.save.mockRejectedValue(uniqueViolation('UQ_users_firebase_uid'));

      const result = await service.findOrCreate({
        firebaseUid: user.firebaseUid,
        email: user.email,
      });

      expect(result).toBe(user);
      expect(repo.findOne).toHaveBeenCalledTimes(2);
      expect(repo.findOne).toHaveBeenLastCalledWith({
        where: { firebaseUid: user.firebaseUid },
      });
    });

    it('violação de outra constraint (UQ_users_document) é propagada sem reler', async () => {
      const err = uniqueViolation('UQ_users_document');
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockUser());
      repo.save.mockRejectedValue(err);

      await expect(
        service.findOrCreate({ firebaseUid: 'firebase-uid-1', email: 'test@example.com' }),
      ).rejects.toBe(err);
      expect(repo.findOne).toHaveBeenCalledTimes(1);
    });

    it('corrida mas a releitura não encontra o usuário → propaga o erro original', async () => {
      const err = uniqueViolation('UQ_users_firebase_uid');
      repo.findOne.mockResolvedValue(null);
      repo.create.mockReturnValue(mockUser());
      repo.save.mockRejectedValue(err);

      await expect(
        service.findOrCreate({ firebaseUid: 'firebase-uid-1', email: 'test@example.com' }),
      ).rejects.toBe(err);
    });
  });

  describe('findById', () => {
    it('returns user when found', async () => {
      const user = mockUser();
      repo.findOne.mockResolvedValue(user);

      const result = await service.findById('uuid-1');
      expect(result).toBe(user);
    });

    it('throws NotFoundException when user does not exist', async () => {
      repo.findOne.mockResolvedValue(null);
      await expect(service.findById('unknown')).rejects.toThrow(NotFoundException);
    });
  });

  describe('updateProfile', () => {
    // UPDATE por id (nunca INSERT): `save` de uma entity cuja linha sumiu (conta excluída com
    // sessão residual) faria INSERT e recriaria a conta — D39.
    it('grava só o patch com UPDATE por id, relê e devolve o usuário; nunca usa save', async () => {
      const user = mockUser();
      const updated = { ...user, displayName: 'Updated Name' } as User;
      repo.findOne.mockResolvedValueOnce(user).mockResolvedValueOnce(updated);

      const result = await service.updateProfile('uuid-1', { displayName: 'Updated Name' });

      expect(repo.update).toHaveBeenCalledWith({ id: 'uuid-1' }, { displayName: 'Updated Name' });
      expect(repo.save).not.toHaveBeenCalled();
      expect(result).toBe(updated);
    });

    it('usuário não existe mais (conta excluída) → 401 INVALID_TOKEN, sem escrita', async () => {
      repo.findOne.mockResolvedValue(null);

      await expect(service.updateProfile('uuid-1', { displayName: 'X' })).rejects.toThrow(
        new UnauthorizedException(ErrorMessages.INVALID_TOKEN),
      );
      expect(repo.update).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
      expect(tokenCache.invalidateAllSessions).not.toHaveBeenCalled();
    });

    it('UPDATE afeta 0 linhas (excluída entre a leitura e a escrita) → 401, sem save', async () => {
      repo.findOne.mockResolvedValue(mockUser());
      repo.update.mockResolvedValue({ affected: 0, raw: [], generatedMaps: [] });

      await expect(service.updateProfile('uuid-1', { displayName: 'X' })).rejects.toThrow(
        new UnauthorizedException(ErrorMessages.INVALID_TOKEN),
      );
      expect(repo.save).not.toHaveBeenCalled();
      expect(tokenCache.invalidateAllSessions).not.toHaveBeenCalled();
    });

    it('normaliza e grava documento livre, checando outros usuários (Not(id))', async () => {
      const user = mockUser();
      repo.findOne
        .mockResolvedValueOnce(user)
        .mockResolvedValueOnce({ ...user, document: VALID_CPF_DIGITS } as User);

      const result = await service.updateProfile('uuid-1', {
        documentType: DocumentType.CPF,
        document: VALID_CPF,
      });

      expect(repo.exists).toHaveBeenCalledWith({
        where: { document: VALID_CPF_DIGITS, id: expect.anything() },
      });
      expect(repo.update).toHaveBeenCalledWith(
        { id: 'uuid-1' },
        { documentType: DocumentType.CPF, document: VALID_CPF_DIGITS },
      );
      expect(result.document).toBe(VALID_CPF_DIGITS);
      expect(tokenCache.invalidateAllSessions).toHaveBeenCalledWith('firebase-uid-1');
    });

    it('documento sem tipo (nem no dto nem no usuário) é ignorado', async () => {
      repo.findOne.mockResolvedValue(mockUser());

      await service.updateProfile('uuid-1', { displayName: 'X', document: VALID_CPF });

      expect(repo.update).toHaveBeenCalledWith({ id: 'uuid-1' }, { displayName: 'X' });
      expect(repo.exists).not.toHaveBeenCalled();
    });

    it('derruba todas as sessões e o perfil em cache após gravar (ex.: troca de plano)', async () => {
      repo.findOne.mockResolvedValue(mockUser());

      await service.updateProfile('uuid-1', { displayName: 'X' });

      expect(tokenCache.invalidateAllSessions).toHaveBeenCalledWith('firebase-uid-1');
      expect(repo.update.mock.invocationCallOrder[0]).toBeLessThan(
        tokenCache.invalidateAllSessions.mock.invocationCallOrder[0],
      );
    });

    it('não invalida sessões quando o UPDATE falha', async () => {
      repo.findOne.mockResolvedValue(mockUser());
      repo.update.mockRejectedValue(new Error('db down'));

      await expect(service.updateProfile('uuid-1', { displayName: 'X' })).rejects.toThrow();
      expect(tokenCache.invalidateAllSessions).not.toHaveBeenCalled();
    });

    it('lança BadRequest (não 500) quando o documento já pertence a outro usuário', async () => {
      repo.findOne.mockResolvedValue(mockUser());
      repo.exists.mockResolvedValue(true);

      await expect(
        service.updateProfile('uuid-1', { documentType: DocumentType.CPF, document: VALID_CPF }),
      ).rejects.toThrow(new BadRequestException('Document cannot be used'));
      expect(repo.update).not.toHaveBeenCalled();
    });

    it('converte violação de UQ_users_document no UPDATE (corrida) em BadRequest', async () => {
      repo.findOne.mockResolvedValue(mockUser());
      repo.update.mockRejectedValue(uniqueViolation('UQ_users_document'));

      await expect(
        service.updateProfile('uuid-1', { documentType: DocumentType.CPF, document: VALID_CPF }),
      ).rejects.toThrow(BadRequestException);
    });

    it('não mascara outros erros de banco', async () => {
      repo.findOne.mockResolvedValue(mockUser());
      repo.update.mockRejectedValue(uniqueViolation('UQ_users_email'));

      await expect(
        service.updateProfile('uuid-1', { documentType: DocumentType.CPF, document: VALID_CPF }),
      ).rejects.toThrow(QueryFailedError);
    });

    it('não consulta documento quando ele não é alterado', async () => {
      repo.findOne.mockResolvedValue(mockUser());

      await service.updateProfile('uuid-1', { displayName: 'X' });
      expect(repo.exists).not.toHaveBeenCalled();
    });
  });

  describe('assertDocumentAvailable', () => {
    it('resolve quando ninguém usa o documento', async () => {
      await expect(service.assertDocumentAvailable(VALID_CPF_DIGITS)).resolves.toBeUndefined();
      expect(repo.exists).toHaveBeenCalledWith({ where: { document: VALID_CPF_DIGITS } });
    });

    it('lança BadRequest genérica quando o documento está em uso', async () => {
      repo.exists.mockResolvedValue(true);
      await expect(service.assertDocumentAvailable(VALID_CPF_DIGITS)).rejects.toThrow(
        new BadRequestException('Document cannot be used'),
      );
    });
  });

  describe('deleteAccount / purgeAccount', () => {
    const account = { id: 'uuid-1', firebaseUid: 'firebase-uid-1' };
    const deadlock = () =>
      new QueryFailedError(
        'DELETE ...',
        [],
        Object.assign(new Error('deadlock detected'), { code: '40P01' }),
      );
    const order = (mock: jest.Mock, call = 0): number => mock.mock.invocationCallOrder[call];

    it('sucesso: agenda, desativa, invalida, apaga por id, apaga no Firebase, apaga por uid → deleted, job mantido', async () => {
      await expect(service.deleteAccount(account)).resolves.toBe('deleted');

      expect(purgeQueue.schedule).toHaveBeenCalledWith({
        userId: 'uuid-1',
        firebaseUid: 'firebase-uid-1',
      });
      expect(firebaseAdmin.disableAndRevoke).toHaveBeenCalledTimes(1);
      expect(firebaseAdmin.disableAndRevoke).toHaveBeenCalledWith('firebase-uid-1');
      expect(em.delete).toHaveBeenCalledWith(User, { id: 'uuid-1' });
      expect(firebaseAdmin.deleteUser).toHaveBeenCalledWith('firebase-uid-1');
      expect(repo.delete).toHaveBeenCalledWith({ firebaseUid: 'firebase-uid-1' });
      expect(tokenCache.invalidateAllSessions).toHaveBeenCalledTimes(2);
      expect(tokenCache.invalidateAllSessions).toHaveBeenCalledWith('firebase-uid-1');
      // Job mantido: roda ~2 min depois como varredura final idempotente (requisição em voo
      // pode reinserir a linha depois da limpeza final). O mock da fila só tem `schedule`:
      // qualquer outra chamada (cancelar/remover) lançaria TypeError e o resultado não seria
      // 'deleted'.
      expect(purgeQueue.schedule).toHaveBeenCalledTimes(1);

      expect(order(purgeQueue.schedule)).toBeLessThan(order(firebaseAdmin.disableAndRevoke));
      expect(order(firebaseAdmin.disableAndRevoke)).toBeLessThan(
        order(tokenCache.invalidateAllSessions),
      );
      expect(order(tokenCache.invalidateAllSessions)).toBeLessThan(order(em.delete));
      expect(order(em.delete)).toBeLessThan(order(firebaseAdmin.deleteUser));
      expect(order(firebaseAdmin.deleteUser)).toBeLessThan(order(repo.delete as jest.Mock));
      expect(order(repo.delete as jest.Mock)).toBeLessThan(
        order(tokenCache.invalidateAllSessions, 1),
      );
    });

    it('schedule falhou → 503 e nada mais acontece', async () => {
      purgeQueue.schedule.mockRejectedValue(new Error('redis down'));

      await expect(service.deleteAccount(account)).rejects.toThrow(
        new ServiceUnavailableException(ErrorMessages.AUTH_PROVIDER_UNAVAILABLE),
      );
      expect(firebaseAdmin.disableAndRevoke).not.toHaveBeenCalled();
      expect(em.delete).not.toHaveBeenCalled();
      expect(repo.delete).not.toHaveBeenCalled();
    });

    // D38: a falha pode ser parcial/ambígua — o job de segurança continua agendado.
    it.each([
      ['transitório', { code: 'app/network-error' }],
      ['timeout', { code: 'app/network-timeout' }],
      ['não transitório', { code: 'auth/insufficient-permission' }],
    ])('disableAndRevoke %s → mantém o job, 503, nenhum delete', async (_label, err) => {
      firebaseAdmin.disableAndRevoke.mockRejectedValue(err);

      await expect(service.deleteAccount(account)).rejects.toThrow(
        new ServiceUnavailableException(ErrorMessages.AUTH_PROVIDER_UNAVAILABLE),
      );
      expect(purgeQueue.schedule).toHaveBeenCalledTimes(1);
      expect(tokenCache.invalidateAllSessions).not.toHaveBeenCalled();
      expect(em.delete).not.toHaveBeenCalled();
      expect(repo.delete).not.toHaveBeenCalled();
      expect(firebaseAdmin.deleteUser).not.toHaveBeenCalled();
    });

    it('delete por id com erro não-conflito → pending, sem retentativa, job mantido, sem reativar', async () => {
      em.delete.mockRejectedValue(new Error('connection lost'));

      await expect(service.deleteAccount(account)).resolves.toBe('pending');
      expect(em.delete).toHaveBeenCalledTimes(1);
      expect(firebaseAdmin.deleteUser).not.toHaveBeenCalled();
      expect(firebaseAdmin.disableAndRevoke).toHaveBeenCalledTimes(1);
    });

    it('delete por id com 40P01 duas vezes e sucesso na 3ª → deleted', async () => {
      em.delete
        .mockRejectedValueOnce(deadlock())
        .mockRejectedValueOnce(deadlock())
        .mockResolvedValueOnce({ affected: 1 });

      await expect(service.deleteAccount(account)).resolves.toBe('deleted');
      expect(em.delete).toHaveBeenCalledTimes(3);
      expect(repo.manager.transaction).toHaveBeenCalledTimes(3);
    });

    it('cascata com statement_timeout local de 120 s, na mesma transação e antes do DELETE (a cada tentativa)', async () => {
      em.delete.mockRejectedValueOnce(deadlock()).mockResolvedValueOnce({ affected: 1 });

      await expect(service.deleteAccount(account)).resolves.toBe('deleted');

      expect(em.query).toHaveBeenCalledTimes(2);
      expect(em.query).toHaveBeenCalledWith('SET LOCAL statement_timeout = 120000');
      expect(order(em.query, 0)).toBeLessThan(order(em.delete, 0));
      expect(order(em.query, 1)).toBeLessThan(order(em.delete, 1));
      expect(order(em.delete, 0)).toBeLessThan(order(em.query, 1));
    });

    it('delete por id com 40001 (serialização) duas vezes e sucesso na 3ª → deleted', async () => {
      const serialization = () =>
        new QueryFailedError(
          'DELETE ...',
          [],
          Object.assign(new Error('could not serialize access'), { code: '40001' }),
        );
      em.delete
        .mockRejectedValueOnce(serialization())
        .mockRejectedValueOnce(serialization())
        .mockResolvedValueOnce({ affected: 1 });

      await expect(service.deleteAccount(account)).resolves.toBe('deleted');
      expect(em.delete).toHaveBeenCalledTimes(3);
    });

    it('delete por id com 40P01 três vezes → pending', async () => {
      em.delete.mockRejectedValue(deadlock());

      await expect(service.deleteAccount(account)).resolves.toBe('pending');
      expect(em.delete).toHaveBeenCalledTimes(3);
      expect(firebaseAdmin.deleteUser).not.toHaveBeenCalled();
    });

    it('deleteUser rejeita → pending, job mantido', async () => {
      firebaseAdmin.deleteUser.mockRejectedValue({ code: 'app/network-timeout' });

      await expect(service.deleteAccount(account)).resolves.toBe('pending');
      expect(repo.delete).not.toHaveBeenCalled();
    });

    it('não loga e-mail nem mensagem de erro do Firebase no pending', async () => {
      const errorSpy = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      firebaseAdmin.deleteUser.mockRejectedValue(
        Object.assign(new Error('secret test@example.com'), { code: 'app/internal-error' }),
      );

      await expect(service.deleteAccount(account)).resolves.toBe('pending');
      const logged = JSON.stringify([...errorSpy.mock.calls, ...warnSpy.mock.calls]);
      expect(logged).toContain('uuid-1');
      expect(logged).toContain('app/internal-error');
      expect(logged).not.toContain('test@example.com');
      errorSpy.mockRestore();
      warnSpy.mockRestore();
    });

    describe('purgeAccount', () => {
      const payload = { userId: 'uuid-1', firebaseUid: 'firebase-uid-1' };

      it('idempotente: usuário já apagado (0 linhas) e deleteUser ok → resolve; sempre apaga por uid', async () => {
        em.delete.mockResolvedValue({ affected: 0 });

        await expect(service.purgeAccount(payload)).resolves.toBeUndefined();
        expect(firebaseAdmin.disableAndRevoke).toHaveBeenCalledWith('firebase-uid-1');
        expect(firebaseAdmin.deleteUser).toHaveBeenCalledWith('firebase-uid-1');
        expect(repo.delete).toHaveBeenCalledWith({ firebaseUid: 'firebase-uid-1' });
        expect(tokenCache.invalidateAllSessions).toHaveBeenCalledTimes(2);
        expect(purgeQueue.schedule).not.toHaveBeenCalled();
      });

      it('ordem: disable < invalidate < delete(id) < deleteUser < delete(uid) < invalidate', async () => {
        await service.purgeAccount(payload);

        expect(order(firebaseAdmin.disableAndRevoke)).toBeLessThan(
          order(tokenCache.invalidateAllSessions),
        );
        expect(order(tokenCache.invalidateAllSessions)).toBeLessThan(order(em.delete));
        expect(order(em.delete)).toBeLessThan(order(firebaseAdmin.deleteUser));
        expect(order(firebaseAdmin.deleteUser)).toBeLessThan(order(repo.delete as jest.Mock));
        expect(order(repo.delete as jest.Mock)).toBeLessThan(
          order(tokenCache.invalidateAllSessions, 1),
        );
      });

      it('apaga por uid mesmo quando o delete por id removeu a linha', async () => {
        em.delete.mockResolvedValue({ affected: 1 });
        await service.purgeAccount(payload);
        expect(repo.delete).toHaveBeenCalledWith({ firebaseUid: 'firebase-uid-1' });
      });

      it('lança em falha (BullMQ re-tenta)', async () => {
        firebaseAdmin.disableAndRevoke.mockRejectedValue({ code: 'app/network-error' });
        await expect(service.purgeAccount(payload)).rejects.toEqual({ code: 'app/network-error' });
        expect(em.delete).not.toHaveBeenCalled();
      });

      it('loga conclusão só com IDs', async () => {
        const logSpy = jest.spyOn(Logger.prototype, 'log').mockImplementation();
        await service.purgeAccount(payload);
        expect(logSpy).toHaveBeenCalledWith(
          'Account deleted: userId=uuid-1 firebaseUid=firebase-uid-1',
        );
        logSpy.mockRestore();
      });
    });
  });
});
