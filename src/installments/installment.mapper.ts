import { Installment } from './entities/installment.entity';
import { TransactionInstallmentResponseDto } from './dto/transaction-installment-response.dto';
import { InstallmentResponseDto } from './dto/installment-response.dto';
import { LedgerItemState } from '../invoices/invoice-ledger.calculator';
import { LedgerInstallmentStatus } from '../invoices/invoice-status';
import { toCents } from '../common/money';
import { toDateString } from '../common/calendar-date';

/**
 * Visão interna da parcela devolvida pelo service (valores em reais, como o cálculo do razão);
 * só o mapper converte para a forma da API (centavos). Não sai em resposta HTTP.
 */
export interface InstallmentView {
  id: string;
  number: number;
  totalInstallments: number;
  amount: number;
  dueDate: string;
  closingDate: string;
  transactionId: string;
  cardId: string | null;
  status: LedgerInstallmentStatus;
  coveredAmount: number;
  remainingAmount: number;
}

export class InstallmentMapper {
  /** `GET/PATCH /installments`: centavos inteiros (C3), datas `YYYY-MM-DD`, `cardId` sempre presente. */
  static toDto(view: InstallmentView): InstallmentResponseDto {
    return {
      id: view.id,
      number: view.number,
      totalInstallments: view.totalInstallments,
      amountCents: toCents(view.amount),
      dueDate: view.dueDate,
      closingDate: view.closingDate,
      transactionId: view.transactionId,
      cardId: view.cardId,
      status: view.status,
      coveredAmountCents: toCents(view.coveredAmount),
      remainingAmountCents: toCents(view.remainingAmount),
    };
  }

  /**
   * Parcela embutida no detalhe da transação: valores em centavos (C3) e status/coberto/restante
   * do estado **derivado** (`resolveInstallmentState` — razão para cartão, gravado para órfã).
   */
  static toTransactionDto(
    installment: Installment,
    state: LedgerItemState,
  ): TransactionInstallmentResponseDto {
    return {
      id: installment.id,
      number: installment.number,
      totalInstallments: installment.totalInstallments,
      // decimal chega do Postgres como string
      amountCents: toCents(installment.amount),
      dueDate: toDateString(installment.dueDate),
      closingDate: toDateString(installment.closingDate),
      status: state.status,
      coveredAmountCents: toCents(state.coveredAmount),
      remainingAmountCents: toCents(state.remainingAmount),
    };
  }
}
