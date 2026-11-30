# Exclusão de conta (B10) — Plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans. Passos com checkbox (`- [ ]`).

**Goal:** `DELETE /users/me` apaga a conta e todos os dados do titular, com exclusão garantida por job (D35–D39).

**Architecture:** `UsersService.deleteAccount` orquestra: agenda job de segurança → desativa no Firebase → invalida sessões → `DELETE users` (cascata do banco) → `deleteUser` → limpeza por `firebase_uid` (o job é **mantido** como varredura final — revisão final). O processor `account-purge` (módulo `users`) roda a mesma purga idempotente. O SDK do Firebase fica atrás de um `FirebaseAdminModule` folha (sem ciclo `users ↔ auth`).

**Tech Stack:** NestJS 10, TypeORM 0.3/Postgres 16, firebase-admin, BullMQ 5.72 (`@nestjs/bullmq`), Jest.

**Spec:** `docs/specs/2026-11-29-exclusao-de-conta.md` (regras em `docs/knowledge/business-rules.md` §9).

## Global Constraints

- Seguir `CLAUDE.md` e `docs/knowledge/patterns.md`; TDD (teste falhando antes do código).
- **Não commitar** — o usuário faz os commits. Cada tarefa termina com `npm run lint:check && npm run typecheck && npm test` verde.
- Nunca ler/criar/editar `.env*`. E2e: `make up` + `DB_PASSWORD=test@123 REDIS_PASSWORD=fintrack_redis_dev npm run test:e2e`.
- Logs só com IDs (`userId`, `firebaseUid`) e `code` do SDK — **nunca** `err.message` do Firebase (pode conter e-mail).
- Nenhuma migration nesta fase (a cascata já existe — `architect`). `npm run migration:check` deve continuar "No changes".
- Id de job BullMQ **não pode conter `:`** (BullMQ 5): usar `account-purge-${userId}`.
- Constantes: `RECENT_AUTH_MAX_AGE_SECONDS = 300`, `FIREBASE_ADMIN_TIMEOUT_MS = 5000`, job `delay: 120_000`, `attempts: 10`, `backoff: { type: 'exponential', delay: 180_000 }` (180 s × 511 ≈ 25,5 h no total; 90 s cobria só ~12,8 h), `removeOnComplete: true`, `removeOnFail: { age: 30 * 24 * 3600 }` (falha retida 30 dias, só IDs); DELETE com até **2 retentativas** em 40P01/40001.
- Confirmação exata: `{ "confirmation": "EXCLUIR" }`.

## Review Focus

1. **Requisição concorrente do mesmo usuário recria a conta** entre o `disableUser` e o `DELETE` (token validado antes da desativação, `findOrCreate` depois) → a limpeza por `firebase_uid` (passo 7) apaga; teste em Task 5 (`purgeAccount` sempre roda o delete por `firebase_uid` mesmo se o delete por id apagou 1 linha).
2. **Titular com split pendente + contato + cartão arquivado** → cascata passa (FK diferida) — e2e Task 7.
3. **Job e endpoint rodando ao mesmo tempo** (endpoint lento > 2 min) → ambos idempotentes; teste: `purgeAccount` com usuário já apagado e Firebase `user-not-found` termina sem erro (Task 5).
4. **Token antigo depois da exclusão com perfil ainda em cache** → escrita dá 401, não 500 (Task 6) e o usuário não volta a existir (e2e Task 7).
5. **Body com campo extra ou `confirmation` em minúsculas** (`"excluir"`) → 400 (Task 2).

---

### Task 1: `FirebaseAdminModule` (SDK isolado)

**Files:**
- Create: `src/firebase/firebase-admin.service.ts`, `src/firebase/firebase-admin.module.ts`, `src/firebase/firebase-admin.service.spec.ts`
- Modify: `src/common/constants/firebase-errors.ts` (+ `USER_NOT_FOUND: 'auth/user-not-found'`), `src/auth/auth.service.ts` (`createUser`, rollback `deleteUser`, `revokeRefreshTokens` → service; logs só `code`), `src/auth/firebase.strategy.ts` (`verifyIdToken` → service), `src/auth/auth.module.ts`, specs de auth/strategy (trocar mock de `firebase-admin` pelo do service).

**Interfaces — Produces:**
```ts
export const FIREBASE_ADMIN_TIMEOUT_MS = 5000;
@Injectable() export class FirebaseAdminService {
  verifyIdToken(token: string, checkRevoked: boolean): Promise<admin.auth.DecodedIdToken>;
  createUser(props: admin.auth.CreateRequest): Promise<admin.auth.UserRecord>;
  revokeRefreshTokens(uid: string): Promise<void>;
  /** Desativa + revoga. `auth/user-not-found` = sucesso. */
  disableAndRevoke(uid: string): Promise<void>;
  /** `auth/user-not-found` = sucesso. */
  deleteUser(uid: string): Promise<void>;
}
@Module({ providers: [FirebaseAdminService], exports: [FirebaseAdminService] }) export class FirebaseAdminModule {}
```
Toda chamada passa por `withTimeout`: estourou → rejeita com erro `{ code: 'app/network-timeout' }` (assim `isFirebaseAdminTransientError` classifica como transitório). Erros não tratados são **repassados** (o chamador decide 401/503). `initializeFirebase()` no construtor.

- [ ] **Step 1: testes falhando** (`firebase-admin.service.spec.ts`, mock de `firebase-admin`):
  - `deleteUser` resolve quando o SDK rejeita `{ code: 'auth/user-not-found' }`; repassa `{ code: 'auth/internal-error' }`.
  - `disableAndRevoke` chama `updateUser(uid, { disabled: true })` **e depois** `revokeRefreshTokens(uid)`; `user-not-found` em qualquer um = resolve.
  - SDK que nunca resolve → rejeita com `code === 'app/network-timeout'` após 5000 ms (`jest.useFakeTimers()`), e `isFirebaseAdminTransientError(err) === true`.
- [ ] **Step 2:** `npx jest src/firebase` → FAIL (módulo não existe).
- [ ] **Step 3:** implementar o service/módulo; migrar `AuthService` e `FirebaseStrategy` para ele (comportamento inalterado); trocar `err.message` por `code` nos logs de `logout` e do rollback do `register`.
- [ ] **Step 4:** `npm test` → PASS (specs existentes de auth/strategy ajustados ao novo mock, mesmas asserções de comportamento); `grep -rn "admin.auth()" src | grep -v firebase-admin.service` → vazio.

### Task 2: Confirmação — `DeleteAccountDto`, `RecentAuthGuard`, mensagens

**Files:**
- Create: `src/users/dto/delete-account.dto.ts`, `src/auth/guards/recent-auth.guard.ts`, `src/auth/guards/recent-auth.guard.spec.ts`, `src/users/dto/delete-account.dto.spec.ts`
- Modify: `src/common/constants/error-messages.ts`, `src/i18n/translations/{pt-BR,en,es}/common.json` (`errors.reauthRequired`, `errors.accountDeletionConfirmation`)

**Interfaces — Consumes:** `FirebaseAdminService.verifyIdToken` (Task 1). **Produces:**
```ts
ErrorMessages.REAUTH_REQUIRED = 'Please sign in again to confirm this action';
ErrorMessages.ACCOUNT_DELETION_CONFIRMATION = 'Type EXCLUIR to confirm the account deletion';
export const ACCOUNT_DELETION_CONFIRMATION = 'EXCLUIR';
export class DeleteAccountDto { confirmation!: string }   // @Equals(ACCOUNT_DELETION_CONFIRMATION, { message: ErrorMessages.ACCOUNT_DELETION_CONFIRMATION }) + @ApiProperty
export const RECENT_AUTH_MAX_AGE_SECONDS = 300;
@Injectable() export class RecentAuthGuard implements CanActivate   // roda DEPOIS do AuthGuard (usa req.user)
```
Guard: lê o Bearer, `verifyIdToken(token, true)` **sempre** (ignora cache); transitório → 503 `AUTH_PROVIDER_UNAVAILABLE`; outro erro → 401 `INVALID_TOKEN`; `decoded.uid !== req.user.firebaseUid` ou `nowSeconds − decoded.auth_time > 300` → 401 `REAUTH_REQUIRED`. "Agora" via `Clock` do projeto.

- [ ] **Step 1: testes falhando** — guard: `auth_time = now − 300` → true; `now − 301` → 401 `REAUTH_REQUIRED`; uid divergente → 401 `REAUTH_REQUIRED`; `verifyIdToken` rejeita `{ code: 'auth/id-token-revoked' }` → 401 `INVALID_TOKEN`; rejeita `{ code: 'app/network-error' }` → 503. DTO (`validate` do class-validator): `'EXCLUIR'` ok; `'excluir'`, `''`, ausente → erro com a mensagem acima.
- [ ] **Step 2:** rodar → FAIL. **Step 3:** implementar. **Step 4:** rodar → PASS.

### Task 3: Fail-closed do throttler por rota

**Files:** Modify `src/config/throttler.config.ts` (+ spec existente). Create decorator `FailClosedThrottle()` no mesmo arquivo.

**Produces:** `export const FAIL_CLOSED_THROTTLE = 'throttler:failClosed'; export const FailClosedThrottle = () => SetMetadata(FAIL_CLOSED_THROTTLE, true);` — `isFailClosedRoute(context)` passa a retornar `true` também quando o **handler** tem essa metadata (prefixos de controller continuam valendo).

- [ ] **Step 1: teste falhando:** handler com `@FailClosedThrottle()` num controller `users` → `isFailClosedRoute` = true; outro handler do mesmo controller → false.
- [ ] **Step 2–4:** FAIL → implementar → PASS.

### Task 4: Fila `account-purge` (agendar/cancelar)

**Files:** Create `src/users/account-purge/account-purge.constants.ts`, `account-purge.queue.ts`, `account-purge.queue.spec.ts`. Modify `src/users/users.module.ts` (`BullModule.registerQueue({ name: ACCOUNT_PURGE_QUEUE })`, `FirebaseAdminModule`).

**Produces:**
```ts
export const ACCOUNT_PURGE_QUEUE = 'account-purge';
export interface AccountPurgePayload { userId: string; firebaseUid: string }
export const accountPurgeJobId = (userId: string) => `account-purge-${userId}`;
@Injectable() export class AccountPurgeQueue {
  schedule(payload: AccountPurgePayload): Promise<void>;   // add('purge', payload, { jobId, delay: 120_000, attempts: 10, backoff exponential 180_000, removeOnComplete: true, removeOnFail: { age: 30 dias } })
}
```
`schedule` **lança** se o enqueue falhar ou passar de 5 s (o service converte em 503); job anterior `failed` é removido antes do `add`. *(Revisão final: `cancel` removido — o job nunca é cancelado.)*

- [ ] **Step 1: testes falhando** (fila mockada por `getQueueToken(ACCOUNT_PURGE_QUEUE)`, padrão `ocr.service.spec.ts`): opções exatas do `add`; `jobId` sem `:`; `cancel` engole erro do `remove`.
- [ ] **Step 2–4:** FAIL → implementar → PASS.

### Task 5: `UsersService.deleteAccount` / `purgeAccount` + processor

**Files:** Modify `src/users/users.service.ts`, `src/users/users.service.spec.ts`. Create `src/users/account-purge/account-purge.processor.ts` + spec. Registrar processor em `users.module.ts`.

**Interfaces — Consumes:** Tasks 1 e 4, `TokenCacheService.invalidateAllSessions`, `isTransactionConflict`. **Produces:**
```ts
export type AccountDeletionResult = 'deleted' | 'pending';
UsersService.deleteAccount(user: Pick<User, 'id' | 'firebaseUid'>): Promise<AccountDeletionResult>;
UsersService.purgeAccount(payload: AccountPurgePayload): Promise<void>;  // idempotente; lança em falha (BullMQ re-tenta)
@Processor(ACCOUNT_PURGE_QUEUE, { concurrency: 2 }) export class AccountPurgeProcessor extends WorkerHost  // process → purgeAccount; no evento 'failed' com attemptsMade >= attempts → logger.error(userId, firebaseUid)
```
`deleteAccount`: `schedule` (falhou → 503 `AUTH_PROVIDER_UNAVAILABLE`, nada mais) → `disableAndRevoke` (falhou → job mantido + 503) → *daqui em diante nunca reativa* → `purgeAccount` em try/catch: ok → `'deleted'` (job mantido como varredura final); erro → log só IDs → `'pending'`.
`purgeAccount`: `disableAndRevoke` → `invalidateAllSessions` → `DELETE FROM users WHERE id` em `manager.transaction` com até 2 retentativas se `isTransactionConflict` → `deleteUser` → `DELETE ... WHERE firebase_uid` → `invalidateAllSessions`. Log final: `Account deleted: userId=… firebaseUid=…` (sem PII).

- [ ] **Step 1: testes falhando** (mocks de repo/manager, FirebaseAdmin, TokenCache, AccountPurgeQueue; ordem via `jest.fn().mock.invocationCallOrder`):
  - sucesso: ordem `schedule < disableAndRevoke < invalidate < delete(id) < deleteUser < delete(firebaseUid)`; retorna `'deleted'`; job **não** cancelado.
  - `schedule` rejeita → 503; `disableAndRevoke` não chamado.
  - `disableAndRevoke` rejeita `{ code:'app/network-error' }` → job mantido, 503, nenhum delete.
  - `delete(id)` rejeita com erro não-conflito → `'pending'`, `cancel` **não** chamado, nenhuma reativação.
  - `delete(id)` falha 40P01 duas vezes e passa na 3ª → `'deleted'`; falha 3× → `'pending'`.
  - `deleteUser` rejeita → `'pending'`.
  - `purgeAccount` com usuário já apagado (0 linhas) e `deleteUser` resolvido → resolve (idempotente); sempre chama o delete por `firebase_uid`.
  - processor: repassa o erro de `purgeAccount` (para o BullMQ re-tentar).
- [ ] **Step 2–4:** FAIL → implementar → PASS.

### Task 6: Rota `DELETE /users/me` + sessão residual → 401 (D39)

**Files:** Modify `src/users/users.controller.ts` (+ spec). Create `src/common/filters/deleted-user.filter.ts` + spec; registrar como `APP_FILTER` em `src/app.module.ts`.

- Controller: `@Delete('me')`, `@UseGuards(RecentAuthGuard)` (AuthGuard já está na classe), `@FailClosedThrottle()`, `@Body() dto: DeleteAccountDto`, `@Res({ passthrough: true })` → status **204** para `'deleted'`, **202** para `'pending'`; Swagger: `@ApiNoContentResponse`, `@ApiAcceptedResponse`, `@ApiBadRequestResponse`, `@ApiUnauthorizedResponse`, `@ApiServiceUnavailableResponse`.
- Filtro: `@Catch(QueryFailedError)`; `isForeignKeyViolation(err)` com `constraint` casando `/^FK_[a-z_]+_user$/` → `UnauthorizedException(ErrorMessages.INVALID_TOKEN)`; qualquer outro erro → delega ao comportamento padrão (`BaseExceptionFilter`).

- [ ] **Step 1: testes falhando:** controller → 204/202 conforme o resultado; filtro → 23503 em `FK_transactions_user` vira 401; 23503 em `FK_cost_splits_contact` e 23505 seguem como antes (500 padrão).
- [ ] **Step 2–4:** FAIL → implementar → PASS.

### Task 7: E2e da cascata + documentação

**Files:** Create `test/account-deletion.e2e-spec.ts`. Modify `docs/knowledge/business-rules.md` (tirar "🔜 em implementação" de D35–D39), `architecture.md` (módulos: `users ─► TokenCacheModule, FirebaseAdminModule`; `auth ─► FirebaseAdminModule`; fila `account-purge`; filtro D39; linha na tabela de decisões), `integrations.md` (linha Firebase Admin com `disableAndRevoke`/`deleteUser`/timeout 5 s; linha `account-purge`; throttler por rota), `src/i18n` já feito.

E2e no padrão de `test/card-invoice-dates.e2e-spec.ts` (serviços reais + banco real), com `overrideProvider(FirebaseAdminService)` e `overrideProvider(getQueueToken(ACCOUNT_PURGE_QUEUE))` mockados:
- [ ] **Step 1: testes:**
  - popular titular A: cartão ativo e **arquivado**, pagamento e encargo de fatura, `card_invoice_dates`, transação parcelada com item e **split pendente**, contato, asset; e usuário B com um cartão e uma transação.
  - `deleteAccount(A)` → `'deleted'`; contagem por `user_id = A` = **0** em `users, credit_cards, transactions, installments, transaction_items, cost_splits, contacts, invoice_payments, invoice_charges, card_invoice_dates, assets`; dados de B intactos.
  - novo usuário com o **mesmo documento e e-mail** de A é criado logo depois (`findOrCreate` + `assertDocumentAvailable`).
  - `TransactionsService.create` com o `userId` de A após a exclusão (simula sessão residual) → rejeita com 23503 cuja `constraint` casa `/^FK_[a-z_]+_user$/` (o filtro da Task 6 converte em 401 — conversão coberta no unit); `users` continua sem A.
- [ ] **Step 2:** `npm run test:e2e -- account-deletion` → PASS (as tarefas anteriores já implementaram).
- [ ] **Step 3:** atualizar os docs.
- [ ] **Step 4: verificação final:** `npm run lint:check && npm run typecheck && npm test && npm run test:e2e && npm run migration:check` — todos verdes.
- [ ] **Step 5:** guardiões sobre o diff: `patterns`, `business-rules`, `architect`, `integration-guard`, `security-reviewer`; corrigir violações; entregar ao usuário para commit.
