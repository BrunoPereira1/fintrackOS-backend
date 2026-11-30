import { CostSplit } from './entities/cost-split.entity';
import { SplitResponseDto } from './dto/split-response.dto';
import { TransactionSplitResponseDto } from './dto/transaction-split-response.dto';
import { ContactMapper } from '../contacts/contact.mapper';
import { toCents } from '../common/money';

export class SplitMapper {
  /**
   * Requer a relação `contact` carregada. Do contato, expõe só id/nome/e-mail. `assignedAmount`
   * (decimal, chega como string do Postgres) sai em centavos inteiros (C3).
   */
  static toDto(split: CostSplit): SplitResponseDto {
    return {
      id: split.id,
      contactId: split.contactId,
      contact: ContactMapper.toSummary(split.contact),
      assignedAmountCents: toCents(split.assignedAmount),
      status: split.status,
      paidAt: split.paidAt,
      transactionId: split.transactionId,
      itemId: split.itemId,
    };
  }

  /**
   * Split embutido no detalhe da transação (C6): `assignedAmountCents` em centavos (C3), sem
   * `transactionId` (é o da transação). Requer a relação `contact` carregada.
   */
  static toTransactionDto(split: CostSplit): TransactionSplitResponseDto {
    return {
      id: split.id,
      contactId: split.contactId,
      contact: ContactMapper.toSummary(split.contact),
      itemId: split.itemId,
      assignedAmountCents: toCents(split.assignedAmount),
      status: split.status,
      paidAt: split.paidAt,
    };
  }
}
