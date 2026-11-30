import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { randomUUID } from 'crypto';
import { CardInvoiceEntryParamsDto, CardInvoiceParamsDto } from './card-invoice-params.dto';
import { QueryCardsDto } from './query-cards.dto';
import { CreateInvoicePaymentDto } from '../../invoices/dto/create-invoice-payment.dto';
import { CreateInvoiceChargeDto } from '../../invoices/dto/create-invoice-charge.dto';
import { CreateCardDto } from './create-card.dto';
import { UpdateCardDto } from './update-card.dto';
import { MAX_MONEY_CENTS } from '../../common/money-limits';

const errorsOf = async (cls: new () => object, plain: object) =>
  (await validate(plainToInstance(cls, plain))).map((e) => e.property);

describe('DTOs de cartão e fatura', () => {
  describe('parâmetros de /cards/:cardId/invoices/:month', () => {
    const cardId = randomUUID();

    it.each(['2026-01', '2026-12'])('aceita mês %s', async (month) => {
      expect(await errorsOf(CardInvoiceParamsDto, { cardId, month })).toEqual([]);
    });

    it.each(['2026-13', '2026-1', '2026-03-01', 'x'])('rejeita mês %s', async (month) => {
      expect(await errorsOf(CardInvoiceParamsDto, { cardId, month })).toEqual(['month']);
    });

    it('exige UUID em cardId e id', async () => {
      expect(
        await errorsOf(CardInvoiceEntryParamsDto, { cardId: 'a', month: '2026-03', id: 'b' }),
      ).toEqual(expect.arrayContaining(['cardId', 'id']));
    });
  });

  describe('CreateInvoicePaymentDto', () => {
    it('aceita centavos inteiros e paidOn YYYY-MM-DD (ou omitido)', async () => {
      expect(await errorsOf(CreateInvoicePaymentDto, { amountCents: 1 })).toEqual([]);
      expect(
        await errorsOf(CreateInvoicePaymentDto, {
          amountCents: MAX_MONEY_CENTS,
          paidOn: '2026-03-15',
        }),
      ).toEqual([]);
    });

    // 12.5 = cliente mandando reais no lugar de centavos
    it.each([0, -1, 12.5, MAX_MONEY_CENTS + 1, '10'])('rejeita amountCents %p', async (amount) => {
      expect(await errorsOf(CreateInvoicePaymentDto, { amountCents: amount })).toEqual([
        'amountCents',
      ]);
    });

    it('rejeita o campo antigo amount (reais)', async () => {
      expect(await errorsOf(CreateInvoicePaymentDto, { amount: 10 })).toEqual(['amountCents']);
    });

    it.each(['2026-02-30', '2026-03-15T10:00:00Z', '15/03/2026'])(
      'rejeita paidOn %s',
      async (paidOn) => {
        expect(await errorsOf(CreateInvoicePaymentDto, { amountCents: 100, paidOn })).toEqual([
          'paidOn',
        ]);
      },
    );
  });

  describe('CreateInvoiceChargeDto', () => {
    it.each([0, 12.5, MAX_MONEY_CENTS + 1])('rejeita amountCents %p', async (amountCents) => {
      expect(await errorsOf(CreateInvoiceChargeDto, { amountCents })).toEqual(['amountCents']);
    });

    it('description ≤ 255', async () => {
      expect(
        await errorsOf(CreateInvoiceChargeDto, { amountCents: 100, description: 'a'.repeat(255) }),
      ).toEqual([]);
      expect(
        await errorsOf(CreateInvoiceChargeDto, { amountCents: 100, description: 'a'.repeat(256) }),
      ).toEqual(['description']);
    });
  });

  it('mensagem de paidOn inválido cita o campo', async () => {
    const [error] = await validate(
      plainToInstance(CreateInvoicePaymentDto, { amountCents: 100, paidOn: '15/03/2026' }),
    );
    expect(Object.values(error.constraints ?? {})).toContain('paidOn must be in YYYY-MM-DD format');
  });

  describe('UpdateCardDto (PATCH parcial)', () => {
    it('corpo vazio e campos omitidos são válidos', async () => {
      expect(await errorsOf(UpdateCardDto, {})).toEqual([]);
      expect(await errorsOf(UpdateCardDto, { creditLimitCents: 0 })).toEqual([]);
    });

    // null explícito chegaria ao service/banco (500); tem de ser 400
    it.each(['creditLimitCents', 'name', 'brand', 'closingDay', 'dueDay'])(
      'rejeita %s: null',
      async (field) => {
        expect(await errorsOf(UpdateCardDto, { [field]: null })).toEqual([field]);
      },
    );
  });

  describe('CreateCardDto', () => {
    const card = { name: 'Nu', brand: 'visa', closingDay: 10, dueDay: 17 };

    it.each([0, 500000, MAX_MONEY_CENTS])(
      'aceita creditLimitCents %p (zero = sem limite)',
      async (v) => {
        expect(await errorsOf(CreateCardDto, { ...card, creditLimitCents: v })).toEqual([]);
      },
    );

    it.each([-1, 5000.5, MAX_MONEY_CENTS + 1, '100'])('rejeita creditLimitCents %p', async (v) => {
      expect(await errorsOf(CreateCardDto, { ...card, creditLimitCents: v })).toEqual([
        'creditLimitCents',
      ]);
    });
  });

  describe('QueryCardsDto', () => {
    it.each([
      ['true', true],
      ['false', false],
    ])('includeArchived=%s → %p', async (raw, expected) => {
      const dto = plainToInstance(QueryCardsDto, { includeArchived: raw });
      expect(dto.includeArchived).toBe(expected);
      expect(await validate(dto)).toEqual([]);
    });

    it('rejeita valor que não é true/false', async () => {
      expect(await errorsOf(QueryCardsDto, { includeArchived: 'sim' })).toEqual([
        'includeArchived',
      ]);
    });
  });
});
