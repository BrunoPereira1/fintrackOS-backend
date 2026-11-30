# Spec — Exclusão de conta pelo titular (B10, LGPD art. 18)

> Status: **implementada** — decisões D35–D39 aprovadas pelo usuário em 2026-11-29 após consulta a `business-rules`, `architect` e `integration-guard`. Regras em `docs/knowledge/business-rules.md` §9.

## 1. Intenção

O titular precisa conseguir apagar a própria conta e todos os seus dados pelo app (LGPD art. 18 VI; também exigência das lojas Apple/Google). A exclusão é **imediata e definitiva**. O risco a evitar é a exclusão "pela metade": dados órfãos que o titular não consegue mais alcançar (descumpre a LGPD em silêncio) ou conta "zumbi" recriada vazia pelo `findOrCreate` com um token ainda válido.

**Objetivos:** um endpoint, cascata completa, nenhum estado parcial inacessível, repetição segura.
**Fora do escopo:** exportação/portabilidade (🔜), carência/desfazer, cobrança/reembolso (não existe billing), painel administrativo de exclusão.
**Anti-objetivos:** soft delete com `deleted_at` espalhado pelas consultas; manter qualquer dado pessoal "por precaução"; apagar tabela a tabela a partir de `users` (a cascata é do banco).

## 2. Decisões de produto

| # | Decisão |
|---|---|
| D35 | `DELETE /users/me`, qualquer plano, **imediata**, 204 (202 quando o job conclui). Cascata apaga tudo, inclusive cartões arquivados (exceção ao D12) e splits pendentes. |
| D36 | Exige `auth_time` ≤ 5 min (senão 401 `REAUTH_REQUIRED`) **e** body `{ "confirmation": "EXCLUIR" }` exato (senão 400). |
| D37 | Nada retido; log só com `userId`/`firebaseUid`. Documento livre na hora; e-mail livre quando o Firebase confirmar o `deleteUser`. Plano é só atributo. |
| D38 | **Exclusão garantida**: job de purga de segurança agendado antes de qualquer efeito; desativa no Firebase antes de apagar dados; falha **após** a desativação (inclusive queda do processo) → nunca reativa, o job conclui (≈10 tentativas, backoff exponencial, ~1 dia; esgotadas → `logger.error` só com IDs). Falha ao agendar → 503, nada muda; falha na desativação → 503 com job mantido. |
| D39 | Escrita com sessão residual em cache após a exclusão → 401, nunca 500 nem recriação (inclusive `PATCH /users/me`: `UPDATE` por id, nunca INSERT). Leituras na janela de falha dupla (invalidação falhou com Redis de pé, ≤ 5 min, só o próprio titular) → aceito, sem checagem extra no caminho quente da auth. |
| — | Throttler **fail-closed** nessa rota (Redis fora → 503, como `/auth/*`). |
| — | Revogação do Sign in with Apple: **fora desta fase** (🔜 até definir o frontend). |

## 3. Abordagens consideradas

| Abordagem | Trade-off | Decisão |
|---|---|---|
| **A. Agenda job de segurança → desativa → invalida sessões → DELETE (cascata) → deleteUser → limpeza final (job mantido como varredura final)** | Nenhum estado parcial inacessível, nem com queda do processo; mais passos e uma fila nova | **Escolhida** (`architect` + `integration-guard` + builder check) |
| A′. Igual a A, mas reativando a conta se o DELETE falhar e job só para o `deleteUser` | Queda do processo ou falha do `enableUser` deixa conta desativada com dados, inalcançável | Descartada pelo usuário |
| B. Postgres primeiro, depois `deleteUser` | Se o Firebase falha, o token continua válido e `findOrCreate` recria a conta vazia | Descartada |
| C. `deleteUser` primeiro, depois Postgres | Se o banco falha, dados órfãos e o titular não consegue mais autenticar para repetir | Descartada (só com job de purge do banco, mais frágil que A) |
| D. Soft delete + purga agendada | Permite desfazer, mas filtro em toda consulta e documento reservado | Descartada pelo usuário (D35) |

## 4. Fluxo (`UsersService.deleteAccount(userId, firebaseUid)`)

1. **Guards da rota**: `AuthGuard` → `RecentAuthGuard` (D36) → `ValidationPipe` do body (`DeleteAccountDto`, `confirmation` `@Equals('EXCLUIR')`).
2. **Job de segurança**: enfileira `account-purge` com `jobId: account-purge-{userId}` (BullMQ 5 rejeita `:`), payload só `{ userId, firebaseUid }` (IDs, sem PII), `delay` 2 min, 10 tentativas com backoff exponencial de 180 s (≈ 25,5 h, ~1 dia), `removeOnFail: { age: 30 dias }` (falha esgotada retida para reconciliação). Job anterior retido como `failed` é removido antes do `add` (senão o BullMQ ignoraria o novo). Enqueue falhou ou passou de 5 s → **503**, nada mudou.
3. `firebaseAdmin.disableAndRevoke(uid)` (desativa + revoga os refresh tokens). Falhou (transitório, timeout ou outro) → **mantém o job** → **503 `AUTH_PROVIDER_UNAVAILABLE`**: a falha pode ser parcial (desativou e a revogação falhou) ou ambígua (timeout com a desativação aplicada no Google), e cancelar deixaria a conta desativada com dados retidos para sempre. A exclusão conclui pelo job em ~2 min (o titular já confirmou); repetir o pedido é seguro (`jobId` fixo → `schedule` vira no-op). `user-not-found` → segue (repetição). *(Decisão do usuário, 2026-11-29, após review da Task 5.)*
   — **A partir daqui nunca se reativa a conta.** Qualquer falha nos passos 4–7 (erro ou queda do processo) é concluída pelo job.
4. `tokenCache.invalidateAllSessions(uid)` (não lança).
5. Transação: `SET LOCAL statement_timeout = 120000` (o padrão de 15 s abortaria para sempre a cascata de uma conta grande) + `DELETE FROM users WHERE id = $1` (a cascata faz o resto; FK diferida de split→contato checa no COMMIT). Até 2 retentativas em `40P01`/`40001`, cada uma numa transação nova; sem `mapTransactionConflict`/409 — conflito esgotado → 202 (o job conclui).
6. `firebaseAdmin.deleteUser(uid)`; `user-not-found` = sucesso.
7. Limpeza final: `DELETE FROM users WHERE firebase_uid = $1` (fecha a corrida de uma requisição que validou o token antes do passo 3 e recriou o usuário depois do passo 5) + `invalidateAllSessions` de novo.
8. **Não** remove o job de segurança → **204**. Ele roda ~2 min depois como varredura final idempotente: uma requisição em voo (`PATCH /users/me`, ou a 1ª requisição de um token fora do cache via `findOrCreate`) pode reinserir a linha depois do passo 7; o job a apaga.
   Falha em 4–7 → **202** (exclusão em andamento; o job conclui). *Chamada do builder: 204 significa concluído, 202 é honesto quando quem termina é o job.*

**Processor `account-purge`** (idempotente, mesmos passos 3–7): desativa (ou `user-not-found`), invalida sessões, `DELETE` por `id` e por `firebase_uid` (0 linhas = ok), `deleteUser` (`user-not-found` = ok). Tentativas esgotadas → `logger.error` só com IDs.
**Repetição pelo titular**: depois do passo 3 não há token válido, então a repetição é sempre do job.

## 5. Arquitetura

- **`FirebaseAdminModule`** (folha, em `src/firebase/`): encapsula `admin.auth()` — `verifyIdToken`, `createUser`, `revokeRefreshTokens`, `disableAndRevoke` (desativa + revoga; não há `enableUser`: a conta nunca é reativada), `deleteUser` — com timeout de 5 s (`withTimeout`, `src/common/with-timeout.ts`) e classificação por `isFirebaseAdminTransientError`. `AuthService` e `FirebaseStrategy` passam a usá-lo (integrations.md regra 7). Novo código `USER_NOT_FOUND` em `FirebaseAdminError`.
- Grafo: `users ─► TokenCacheModule, FirebaseAdminModule, (fila account-purge)`; `auth ─► users, TokenCacheModule, FirebaseAdminModule`. Sem ciclo; `users` não importa `auth`.
- **`RecentAuthGuard`**: lê o Bearer, `verifyIdToken(token, true)` sempre fora do cache, exige `now − auth_time ≤ 300 s` e `decoded.uid === user.firebaseUid`; senão 401 `REAUTH_REQUIRED`.
- **Fila `account-purge`** (BullMQ, primeira fila real): agendada **antes** de qualquer efeito como rede de segurança (§4 passo 2), mantida no sucesso como varredura final; processor idempotente executa a purga inteira; 10 tentativas, backoff exponencial de 180 s; esgotadas → `logger.error` só com IDs. Listeners de `error` no Worker e na Queue (Redis fora não derruba o processo; loga só a 1ª falha de cada queda); operações do produtor (`getJob`/`getState`/`remove`/`add`) com timeout de 5 s. O `delete` do processor fica no módulo `users` (dono da tabela).
- **Throttler**: hoje o fail-closed é por prefixo de controller (`FAIL_CLOSED_CONTROLLER_PATHS = ['auth']`); estender para cobrir **só** `DELETE /users/me` (não todo `/users`). Mecanismo a cargo do builder.
- **D39**: violação 23503 em FK `FK_*_user` (usuário sumiu no meio) → 401 genérico — mapear onde as escritas convertem erros de banco (`src/common/db-errors.ts`) ou num filtro global; nunca recriar.
- Logs: nunca `err.message` do SDK (pode conter e-mail) — só `code` + IDs.

## 6. API

`DELETE /users/me` — `@ApiBearerAuth('firebase-jwt')`, `@UseGuards(AuthGuard, RecentAuthGuard)`, body `DeleteAccountDto`.
Respostas: 204 (concluída); 202 (em andamento — o job conclui); 400 (confirmação); 401 (token/`REAUTH_REQUIRED`); 429 (rate limit); 503 `AUTH_PROVIDER_UNAVAILABLE`.
Novas chaves: `ErrorMessages.REAUTH_REQUIRED`, `ACCOUNT_DELETION_CONFIRMATION` (+ 3 i18n).

## 7. Testes essenciais

- Unit (`users.service.spec`): ordem das chamadas (job agendado **antes** do `disableUser`); enqueue falhou → 503 sem efeito; falha no `disableUser` → job mantido + 503 sem tocar no banco; falha no DELETE ou no `deleteUser` → **sem** reativação, job mantido, 202; sucesso → job mantido (varredura final), 204; `user-not-found` → sucesso; limpeza final executada.
- Unit (processor): purga completa idempotente (rodar 2× = mesmo resultado; usuário já apagado = no-op).
- Unit: `RecentAuthGuard` (auth_time antigo/novo/uid divergente), processor `account-purge` idempotente, `FirebaseAdminService` (timeout, classificação).
- **E2e cascata**: popular todas as tabelas (cartão ativo e arquivado com pagamento, encargo e `card_invoice_dates`, transação parcelada com split pendente, contato, item, asset) → exclusão → **0 linhas** do titular em cada tabela; dados de **outro usuário intactos**.
- E2e: e-mail e documento reutilizáveis logo após; confirmação errada → 400; token antigo (sessão em cache) após exclusão → 401 e usuário **não recriado**.

## 8. Documentos a atualizar no PR

`business-rules.md` §9 (tirar 🔜 de D35–D39), `architecture.md` (módulos, auth, decisão registrada), `integrations.md` (linha Firebase Admin com `deleteUser`/`disableUser`, nova linha `account-purge`, throttler), `patterns.md` se surgir padrão novo.
