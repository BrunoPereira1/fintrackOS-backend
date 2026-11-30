import { CardMapper } from './card.mapper';
import { CardBrand, CreditCard } from './entities/credit-card.entity';

const CREATED = new Date('2026-01-01T00:00:00Z');
const UPDATED = new Date('2026-01-02T00:00:00Z');

// decimal chega do Postgres como string
const card = (over: Partial<CreditCard> = {}): CreditCard =>
  ({
    id: 'card-uuid-1',
    name: 'Nubank',
    brand: CardBrand.VISA,
    closingDay: 10,
    dueDay: 17,
    creditLimit: '1234567.89' as unknown as number,
    userId: 'user-uuid-1',
    archivedAt: null,
    createdAt: CREATED,
    updatedAt: UPDATED,
    ...over,
  }) as CreditCard;

describe('CardMapper', () => {
  it('limite e saldos em centavos exatos, sem userId, com todos os campos', () => {
    const dto = CardMapper.toDto(card(), {
      outstandingCents: 29,
      creditCents: 0,
      availableLimitCents: 123456760,
    });

    expect(dto).toEqual({
      id: 'card-uuid-1',
      name: 'Nubank',
      brand: CardBrand.VISA,
      closingDay: 10,
      dueDay: 17,
      creditLimitCents: 123456789,
      archivedAt: null,
      outstandingCents: 29,
      creditCents: 0,
      availableLimitCents: 123456760,
      createdAt: CREATED,
      updatedAt: UPDATED,
    });
    expect(dto).not.toHaveProperty('userId');
  });

  it('decimal com arredondamento binário ("0.29") → 29 centavos', () => {
    const dto = CardMapper.toDto(card({ creditLimit: '0.29' as unknown as number }), {
      outstandingCents: 0,
      creditCents: 0,
      availableLimitCents: 29,
    });
    expect(dto.creditLimitCents).toBe(29);
  });

  it('nulos presentes: availableLimitCents null (limite 0) e archivedAt preenchido quando arquivado', () => {
    const archivedAt = new Date('2026-02-01T10:00:00Z');
    const dto = CardMapper.toDto(card({ creditLimit: '0.00' as unknown as number, archivedAt }), {
      outstandingCents: 1000,
      creditCents: 0,
      availableLimitCents: null,
    });
    expect(dto).toHaveProperty('availableLimitCents', null);
    expect(dto.archivedAt).toBe(archivedAt);
    expect(dto.creditLimitCents).toBe(0);
  });
});
