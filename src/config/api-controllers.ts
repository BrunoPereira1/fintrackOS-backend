import { Type } from '@nestjs/common';
import { AssetsController } from '../assets/assets.controller';
import { AuthController } from '../auth/auth.controller';
import { CardInvoicesController } from '../cards/card-invoices.controller';
import { CardsController } from '../cards/cards.controller';
import { ContactsController } from '../contacts/contacts.controller';
import { InstallmentsController } from '../installments/installments.controller';
import { ReportsController } from '../reports/reports.controller';
import { SplitsController } from '../splits/splits.controller';
import { TransactionsController } from '../transactions/transactions.controller';
import { UsersController } from '../users/users.controller';

/**
 * Controllers de domínio da `/v1` (todos menos `HealthController`, que não recebe entrada), para
 * os testes que montam o documento OpenAPI sem subir o `AppModule` (banco, Redis, Firebase).
 * Controller novo entra aqui; o spec `openapi-input-limits.spec.ts` falha se faltar algum.
 */
export const API_CONTROLLERS: Type<unknown>[] = [
  AssetsController,
  AuthController,
  CardInvoicesController,
  CardsController,
  ContactsController,
  InstallmentsController,
  ReportsController,
  SplitsController,
  TransactionsController,
  UsersController,
];
