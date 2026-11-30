import { CreditCard } from './entities/credit-card.entity';
import { CardResponseDto } from './dto/card-response.dto';
import { CardBalanceCents } from '../invoices/invoice-ledger.calculator';
import { toCents } from '../common/money';

export class CardMapper {
  /** Cartão + saldos do razão (D11) → resposta da API: dinheiro em centavos, sem `userId` (C3/C5). */
  static toDto(card: CreditCard, balance: CardBalanceCents): CardResponseDto {
    return {
      id: card.id,
      name: card.name,
      brand: card.brand,
      closingDay: card.closingDay,
      dueDay: card.dueDay,
      // decimal chega do Postgres como string
      creditLimitCents: toCents(card.creditLimit),
      archivedAt: card.archivedAt ?? null,
      outstandingCents: balance.outstandingCents,
      creditCents: balance.creditCents,
      availableLimitCents: balance.availableLimitCents,
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
    };
  }
}
