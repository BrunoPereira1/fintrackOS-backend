# Integrações externas — FinTrack OS

Regras para qualquer código que fala com algo fora do processo: Firebase, Postgres, Redis, BullMQ, Meta WhatsApp e, 🔜, SEFAZ/NF-e e armazenamento de arquivos. Guardião: subagente `integration-guard`.

## Regras gerais (valem para toda integração)

1. **Timeout explícito** em toda chamada de rede. Sem timeout, um provedor lento segura conexões e derruba a API. HTTP com `fetch`: use `AbortSignal.timeout(ms)`; padrão de 5 s para chamadas síncronas na requisição, e mais nos workers.
2. **Classificar falhas**: erro do cliente (4xx, dado inválido) não tem retry; erro transitório (timeout, 5xx, 429, `ECONNRESET`) tem retry **com backoff exponencial e limite**. Na requisição HTTP, no máximo 1 retry; o resto vai para fila.
3. **Fail-open ou fail-closed é decisão explícita e documentada** para cada dependência (tabela abaixo).
4. **Erros do provedor nunca vazam para o cliente**: mapeie para exceção do Nest com mensagem de `ErrorMessages`. Logue o código do provedor, nunca o payload com dados pessoais.
5. **Segredos só por env**, lidos em `src/config/*`, presentes em `.env.example` como placeholder e validados em `scripts/validate-env.sh` quando obrigatórios em ambiente implantado (`APP_ENV` = staging, homologation ou production — `isDeployedEnv`; `NODE_ENV=production` sem `APP_ENV` impede o boot). Nunca no código, em log ou em resposta.
6. **Idempotência**: toda operação que pode ser repetida (retry, job reprocessado, webhook duplicado) precisa produzir o mesmo resultado. Use chave natural ou de idempotência (ex.: chave de acesso da NF-e, `jobId` determinístico).
7. **Isolar o SDK atrás de um service** do nosso domínio (ex.: `FirebaseAdminService`, `NotificationsService`). O resto do código não importa o SDK direto, o que facilita testar e trocar de provedor.
8. **Testes**: unitários mockam o service de integração; nenhum teste unitário chama rede. Os e2e usam somente Postgres/Redis reais (os do docker-compose ou os serviços do CI).
9. **Dependência nova** (pacote, provedor) precisa de justificativa, de versão compatível com Node 20 e de entrada nesta página.

## Matriz de dependências

| Dependência | Uso | Se cair | Timeout / retry |
|---|---|---|---|
| **PostgreSQL** | Dados de domínio | Requisição falha (500/503); `/health` = 503 com `details.database = { status: 'down', message: 'unavailable' }` (o erro real só no log, via `errorTag`) | Pool do TypeORM com `extra.connectionTimeoutMillis` (`DB_CONNECT_TIMEOUT_MS`, padrão 5 s) e `extra.statement_timeout` (`DB_STATEMENT_TIMEOUT_MS`, padrão 15 s); health `pingCheck` 2 s. TLS: `DB_SSL` (padrão `true` em ambiente implantado — `APP_ENV` staging/homologation/production —, `false` em development); log: `DB_LOGGING` (padrão só erro/aviso, sem queries) |
| **Redis: cache** (sessão/perfil) | Otimização de auth | **Fail-open, inclusive no boot**: a API sobe sem Redis; sem cache, sessão → Firebase e perfil → banco | Cliente criado com `createClient` + listener de `error` **antes** do `connect()`, que não é aguardado (`src/config/cache.config.ts`); `disableOfflineQueue` (falha imediata sem conexão); node-redis v4 não tem `commandTimeout`, então o `TokenCacheService` limita cada operação a 500 ms (`Promise.race`) e cai no fail-open |
| **Redis: health** | `GET /health` | `/health` = 503 no corpo de erro padrão (`code: SERVICE_UNAVAILABLE`, `details.redis = { status: 'down', message: 'unavailable' }`, sem detalhe do erro); `/health/live` segue 200 | ioredis com `lazyConnect`, `connectTimeout: 2000`, `commandTimeout: 1000`, `maxRetriesPerRequest: 1`; listener de `error` loga só a primeira falha por queda |
| **Redis: throttler** | Rate limit | Controllers com prefixo `auth` (`FAIL_CLOSED_CONTROLLER_PATHS`: registro e **logout**): **fail-closed** (503 `RATE_LIMIT_UNAVAILABLE`); demais rotas: **fail-open**, exceto handlers marcados com `@FailClosedThrottle()` (ex.: `DELETE /users/me`), também fail-closed | `maxRetriesPerRequest: 1`, `connectTimeout: 2000`, `commandTimeout: 1000`; listener de `error` |
| **Redis: BullMQ** | Filas (OCR, `account-purge`) | Enfileirar falha → 503 para o cliente; workers param e retomam sozinhos | OCR: retries do job 3, backoff exponencial de 5 s. `account-purge`: `attempts` 10, backoff exponencial de 180 s, `delay` 120 s, `concurrency` 2, listeners de `error` no Worker e na Queue, timeout de 5 s nas operações do produtor, `removeOnFail` 30 dias |
| **Firebase Admin** (`verifyIdToken`, `createUser`, `revokeRefreshTokens`, `deleteUser`) | Identidade | Token inválido/revogado/conta desativada → 401 genérico; **transitórios** (`app/network-error`, `app/network-timeout`, `auth/internal-error`, erro sem `code` ou código de sistema `E...`) → 503 `AUTH_PROVIDER_UNAVAILABLE`; `createUser` com erro não mapeado → 503. **Logout**: `revokeRefreshTokens` → invalida as sessões locais → se o Firebase falhar, invalida local mesmo assim e responde 503 `LOGOUT_FAILED`. Requisições com sessão em cache continuam por até 5 min | 5 s por chamada (`FirebaseAdminService`, via `withTimeout` de `src/common/with-timeout.ts` → `app/network-timeout` → 503). Timeout em `createUser` é ambíguo: o usuário pode ter sido criado no Firebase e a repetição recebe 409 (`EMAIL_ALREADY_REGISTERED`) — aceito e documentado. `checkRevoked=true` fora do cache. Versão de sessão `auth:sessver:{uid}` (TTL 60 min) derruba todas as sessões do uid em O(1); leitura dela é fail-open (Redis fora → versão inicial) |
| **Firebase Admin: exclusão de conta** (`FirebaseAdminService.disableAndRevoke`, `deleteUser`) | `DELETE /users/me` e job `account-purge` | `disableAndRevoke` falhou → 503 `AUTH_PROVIDER_UNAVAILABLE`, job **mantido** e conclui a exclusão; `deleteUser` falhou depois do `DELETE` → `pending` (202) e o job refaz. `auth/user-not-found` = **sucesso** (idempotente) | Timeout de 5 s por chamada; sem retry na requisição, o job re-tenta |
| **BullMQ: `account-purge`** | Garantia da exclusão (D38) | Não conseguir agendar (erro ou > 5 s) → 503 e nada muda; worker parado → purga adiada, retoma sozinho; Redis fora → listeners de `error` (Worker e Queue) logam só a 1ª falha, o processo não cai | `delay` 120 s, `attempts` 10, backoff exponencial de 180 s (≈ 25,5 h, ~1 dia), `concurrency` 2, `jobId` determinístico sem `:` (`accountPurgeJobId`), `removeOnFail: { age: 30 dias }`; `getJob`/`getState`/`remove`/`add` com timeout de 5 s. Job **mantido** no sucesso (varredura final) |
| **Meta WhatsApp Cloud API** 🔜 | Notificações | **Fail-open**: notificação é melhor esforço e nunca bloqueia a operação de negócio; enviar via fila | 5 s; retry só para 5xx/429, respeitando `Retry-After` |
| **SEFAZ / NF-e** 🔜 | Leitura de nota (OCR) | Job falha e reentra na fila; após esgotar → `ocr-failed` e o usuário é avisado | Definir no item OCR |
| **helmet** (dependência, não rede) | Cabeçalhos de segurança HTTP (`configureApp` com `server: true`, `src/app.setup.ts`) | — (in-process) | — . Justificativa: padrão de mercado para headers (CSP, HSTS...), compatível com Node 20 e com o Swagger UI. CSP com `upgrade-insecure-requests` só em ambiente implantado (em development a API roda em HTTP) |
| **CORS** (navegador → API; config, não rede de saída) | Allowlist de origens do frontend (`src/config/cors.config.ts`, aplicada em `configureApp` com `server: true`) | Origem fora da lista: a API responde sem os headers de CORS e o navegador bloqueia (nunca 500). Config inválida → **boot falha** (fail-closed) | — . `CORS_ORIGINS` (lista por vírgula; alias legado `CORS_ORIGIN` só quando `CORS_ORIGINS` está vazia — `parseCorsOrigins` e `validate-env.sh` aceitam o alias igual, o script avisando para renomear). Cada item `esquema://host[:porta]`, `*` sempre erro; em ambiente implantado obrigatória e só `https://`; em development, vazia = `http://localhost:5173`, `http://localhost:3000`. `credentials: false` (Bearer, sem cookie), métodos/headers explícitos, `Retry-After` exposto, `maxAge` 600 |
| **OpenAPI** (`openapi.json`, build/CI — não roda em produção) | Contrato publicado para o client do frontend (C11) | — . O export não conecta em nada | `npm run openapi:export` cria a app com `NestFactory.create(AppModule, { preview: true })`: nenhum provider é instanciado, então não abre conexão com Postgres, Redis, BullMQ nem Firebase (provado em `test/openapi-export.e2e-spec.ts` com hosts inválidos e credenciais vazias). CI (job e2e): export + `git diff --exit-code openapi.json` (e arquivo não rastreado) |
| **Intl / ICU do Node** (in-process, sem dependência nova) | Fuso `APP_TIMEZONE` do `Clock` (`src/common/clock.ts`) | — (in-process). Fuso inválido (ou fora da base ICU) → `RangeError` convertido em erro citando `APP_TIMEZONE`, **boot falha** (fail-closed). Variável não definida → padrão `America/Sao_Paulo` | — . Node 20 traz full-icu com a base IANA; não use imagem `small-icu`. Independe do `TZ` do processo |
| **ajv** ^8 + **ajv-formats** ^3 (devDependencies, só testes) | Validação JSON Schema do teste de contrato (`test/contract/openapi-contract.ts`) contra o `openapi.json` | — (in-process, nunca carregado em produção) | — . Justificativa: Ajv é o validador JSON Schema de referência (mantido, sem dependências nativas, Node 20) e já vinha transitivamente (`@nestjs/cli`); os `$ref`/`allOf`/`nullable` do OpenAPI 3.0 são convertidos por ~100 linhas locais, o que permite `additionalProperties: false` mesmo em `allOf` (o `jest-openapi` não faz isso e está sem manutenção) |
| **redis** 4.7.1 (dependência direta, versão exata) | Cliente node-redis do cache (`src/config/cache.config.ts`, `createClient` + `redisInsStore`) | ver "Redis: cache" | — . Justificativa: já vinha transitivamente via `cache-manager-redis-yet`; declarado para o import direto não depender de hoisting |

## Firebase

- Códigos de erro tratados em `src/common/constants/firebase-errors.ts` (Admin: `auth/...`). Código novo entra lá, nunca como string solta.
- Login, refresh, Google/Apple e esqueci/redefinir senha acontecem no cliente (SDK Firebase, C4). O backend usa **só o Firebase Admin SDK** (via `FirebaseAdminService`/estratégia de auth): `verifyIdToken`, `createUser` (no `POST /v1/auth/register`), `revokeRefreshTokens`, `updateUser`/`deleteUser`. O cliente REST do Firebase (`FirebaseAuthService`, `identitytoolkit`) e as rotas `/auth/login`, `/auth/forgot-password`, `/auth/reset-password` foram **removidos**; não há `FIREBASE_API_KEY`.
- Classifique **antes** de mapear: indisponibilidade do provedor vira 503 (o cliente tenta de novo, sem deslogar o usuário); só erro de credencial vira 401/400. Códigos transitórios do Admin SDK ficam em `FIREBASE_ADMIN_TRANSIENT_CODES` / `isFirebaseAdminTransientError` (`firebase-errors.ts`).
- Criou usuário no Firebase e a persistência falhou → desfaça (`deleteUser`) em best-effort e logue se falhar.
- `RecentAuthGuard` faz um `verifyIdToken(token, checkRevoked=true)` **extra**, fora do cache, a cada `DELETE /users/me` (custo de uma chamada ao Firebase por exclusão).
- Credenciais: `FIREBASE_PROJECT_ID`, `FIREBASE_PRIVATE_KEY` (com `\n` escapado), `FIREBASE_CLIENT_EMAIL`.

## PostgreSQL

- Erros de constraint viram respostas de domínio com `isUniqueViolation(err, '<constraint>')` (23505) e `isForeignKeyViolation(err, '<constraint>')` (23503) (`src/common/db-errors.ts`). Sempre informe o nome da constraint, para não mascarar outra violação. Com FK diferida, o 23503 surge no COMMIT (o `repo.remove()` já commita).
- Deadlock (`40P01`) e falha de serialização (`40001`) abortam a transação de banco: `isTransactionConflict(err)` / `mapTransactionConflict(work)` (`src/common/db-errors.ts`) convertem em **409 `CONCURRENT_UPDATE`** (sem retry no servidor; o cliente tenta de novo). Use em volta de todo `manager.transaction` que trava linhas (hoje: `CardsService` e `CardInvoicesService`).
- Consultas raw de leitura (`DataSource.query`/`EntityManager.query`) sempre com parâmetros (`$1`…) e `user_id`; datas via `to_char(col, 'YYYY-MM-DD')` e timestamps via `to_char(col AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')` — o driver pg devolveria `Date` sujeito ao fuso do processo.
- Primeiro acesso concorrente do mesmo uid: `UsersService.findOrCreate` captura `isUniqueViolation(err, 'UQ_users_firebase_uid')` e relê o usuário.
- Ambiente implantado (`APP_ENV` staging/homologation/production): `DB_SSL=true` (padrão) validando o certificado (`DB_SSL_CA`) e `DB_PASSWORD` (ou `DATABASE_URL`) obrigatório no boot; `DB_SSL_REJECT_UNAUTHORIZED=false` só como escape temporário e documentado.

## Redis

- Todo cliente criado via `readRedisConnection` / `toIoRedisOptions` / `toNodeRedisOptions` (`src/config/redis-connection.ts`): senha (`REDIS_PASSWORD`) e TLS (`REDIS_TLS`).
- Todo cliente **registra listener de `error`** antes de conectar, logando só a primeira falha de cada queda. Sem ele, o processo pode cair (bug real encontrado no cache) ou o log fica poluído.
- Nenhum cliente bloqueia o boot esperando o Redis: com ele fora, a API sobe, `/health` responde 503 e cada uso aplica sua política (tabela acima).
- Todo comando tem prazo: ioredis com `commandTimeout`; node-redis (cache) via `Promise.race` no `TokenCacheService`.
- Não guarde no Redis nada que não possa ser perdido: ele é cache e fila, não fonte de verdade.

## Filas (BullMQ)

- Producer no service do domínio (ex.: `OcrService.enqueue`); consumer em `*.processor.ts` (`WorkerHost`).
- Payload mínimo e sem dados pessoais desnecessários: IDs e referências (ex.: `userId`, `fileUrl`), nunca o conteúdo do arquivo.
- Processor **idempotente**: verifica se o trabalho já foi feito antes de gravar.
- Falha definitiva → fila `*-failed` (ex.: `OCR_FAILED_QUEUE`) com o motivo; o usuário é notificado.
  - **Exceção documentada: `account-purge`** — o titular já foi excluído (não há a quem notificar). Falha esgotada → `logger.error` só com IDs + job retido 30 dias (`removeOnFail: { age }`, payload só IDs) para reconciliação; o processor relança erro **sanitizado** (só `errorTag`), pois o `failedReason` fica no Redis.
  - Job com `jobId` fixo retido como `failed` bloqueia um novo `add` (o BullMQ ignora `add` de id existente): o produtor remove o `failed` antes de agendar de novo; em qualquer outro estado o `add` vira no-op.
- `concurrency` explícita por processor.

## Webhooks recebidos 🔜

- Validar assinatura (HMAC do provedor) **antes** de qualquer processamento; rejeitar com 401 sem detalhes.
- Responder 2xx rápido e processar via fila; deduplicar pelo ID do evento.
