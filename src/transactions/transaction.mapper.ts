import { Transaction } from './entities/transaction.entity';
import { TransactionItem } from './entities/transaction-item.entity';
import {
  TransactionDetailResponseDto,
  TransactionItemResponseDto,
  TransactionResponseDto,
} from './dto/transaction-response.dto';
import { InstallmentMapper } from '../installments/installment.mapper';
import { SplitMapper } from '../splits/split.mapper';
import { LedgerItemState } from '../invoices/invoice-ledger.calculator';
import { toCents } from '../common/money';
import { toDateString } from '../common/calendar-date';

export class TransactionMapper {
  /** Resumo: dinheiro em centavos (C3), sem `userId` (C5), nulos presentes, sem relações (C6). */
  static toDto(tx: Transaction): TransactionResponseDto {
    return {
      id: tx.id,
      description: tx.description,
      // decimal chega do Postgres como string
      totalAmountCents: toCents(tx.totalAmount),
      date: toDateString(tx.date),
      type: tx.type,
      category: tx.category ?? null,
      cardId: tx.cardId ?? null,
      paymentMethod: tx.paymentMethod ?? null,
      createdAt: tx.createdAt,
      updatedAt: tx.updatedAt,
    };
  }

  /**
   * Detalhe: resumo + itens, parcelas (pela ordem do número, com o estado derivado de `states`)
   * e splits. Toda parcela precisa de estado — ausente é erro de programação, nunca um status
   * inventado.
   */
  static toDetailDto(
    tx: Transaction,
    states: ReadonlyMap<string, LedgerItemState>,
  ): TransactionDetailResponseDto {
    const installments = [...(tx.installments ?? [])].sort((a, b) => a.number - b.number);
    return {
      ...TransactionMapper.toDto(tx),
      items: (tx.items ?? []).map(toItemDto),
      installments: installments.map((installment) => {
        const state = states.get(installment.id);
        if (!state) throw new Error(`Missing derived state for installment ${installment.id}`);
        return InstallmentMapper.toTransactionDto(installment, state);
      }),
      splits: (tx.splits ?? []).map((split) => SplitMapper.toTransactionDto(split)),
    };
  }
}

function toItemDto(item: TransactionItem): TransactionItemResponseDto {
  return {
    id: item.id,
    name: item.name,
    quantity: item.quantity,
    unitPriceCents: toCents(item.unitPrice),
  };
}
