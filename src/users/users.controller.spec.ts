import { BadRequestException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ErrorMessages } from '../common/constants/error-messages';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { DECORATORS } from '@nestjs/swagger/dist/constants';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { User, PreferredLanguage } from './entities/user.entity';
import { RecentAuthGuard } from '../auth/guards/recent-auth.guard';
import { Plan } from './enums/plan.enum';
import { FAIL_CLOSED_THROTTLE } from '../config/throttler.config';

const mockUser = (): User =>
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
    createdAt: new Date(),
    updatedAt: new Date(),
  }) as User;

describe('UsersController', () => {
  let controller: UsersController;
  let usersService: { updateProfile: jest.Mock; deleteAccount: jest.Mock };

  beforeEach(async () => {
    usersService = { updateProfile: jest.fn(), deleteAccount: jest.fn() };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [UsersController],
      providers: [{ provide: UsersService, useValue: usersService }],
    })
      .overrideGuard(RecentAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();

    controller = module.get(UsersController);
  });

  it('GET /users/me devolve UserResponseDto sem firebaseUid', () => {
    const result = controller.getProfile(mockUser());

    expect(result).not.toHaveProperty('firebaseUid');
    expect(result).toMatchObject({ id: 'uuid-1', email: 'test@example.com', plan: Plan.BASIC });
  });

  it('PATCH /users/me devolve UserResponseDto sem firebaseUid', async () => {
    usersService.updateProfile.mockResolvedValue({ ...mockUser(), displayName: 'Novo' });

    const result = await controller.updateProfile(mockUser(), { displayName: 'Novo' });

    expect(usersService.updateProfile).toHaveBeenCalledWith('uuid-1', { displayName: 'Novo' });
    expect(result).not.toHaveProperty('firebaseUid');
    expect(result.displayName).toBe('Novo');
  });

  describe('DELETE /users/me', () => {
    it.each([
      ['deleted', 204],
      ['pending', 202],
    ])('resultado %s responde %i', async (outcome, status) => {
      usersService.deleteAccount.mockResolvedValue(outcome);
      const res = { status: jest.fn() };

      await controller.deleteAccount(mockUser(), { confirmation: 'EXCLUIR' }, res as never);

      expect(usersService.deleteAccount).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'uuid-1', firebaseUid: 'firebase-uid-1' }),
      );
      expect(res.status).toHaveBeenCalledWith(status);
    });

    it.each([['excluir'], [''], [undefined]])(
      'confirmation %p → BadRequest ACCOUNT_DELETION_CONFIRMATION antes de qualquer efeito',
      async (confirmation) => {
        const res = { status: jest.fn() };

        await expect(
          controller.deleteAccount(mockUser(), { confirmation }, res as never),
        ).rejects.toThrow(new BadRequestException(ErrorMessages.ACCOUNT_DELETION_CONFIRMATION));

        expect(usersService.deleteAccount).not.toHaveBeenCalled();
        expect(res.status).not.toHaveBeenCalled();
      },
    );

    it('exige RecentAuthGuard (login recente) na rota', () => {
      const guards: unknown[] =
        Reflect.getMetadata(GUARDS_METADATA, UsersController.prototype.deleteAccount) ?? [];
      expect(guards).toContain(RecentAuthGuard);
    });

    it('documenta 204, 202, 400, 401, 429 e 503 no Swagger', () => {
      const responses: Record<string, unknown> =
        Reflect.getMetadata(DECORATORS.API_RESPONSE, UsersController.prototype.deleteAccount) ?? {};
      expect(Object.keys(responses).sort()).toEqual(
        ['202', '204', '400', '401', '429', '503'].sort(),
      );
    });

    it('é marcado @FailClosedThrottle (Redis fora → 503, não libera); getProfile não é', () => {
      expect(
        Reflect.getMetadata(FAIL_CLOSED_THROTTLE, UsersController.prototype.deleteAccount),
      ).toBe(true);
      expect(
        Reflect.getMetadata(FAIL_CLOSED_THROTTLE, UsersController.prototype.getProfile),
      ).toBeUndefined();
    });
  });
});
