# Contrato da API v1 — Plano de implementação

> **Para agentes:** SUB-SKILL OBRIGATÓRIA: superpowers:subagent-driven-development (recomendado) ou superpowers:executing-plans. Passos com checkbox (`- [ ]`).

**Goal:** congelar um contrato HTTP `/v1` limpo (centavos, `code` de erro, mappers, Swagger fiel e provado, `openapi.json` publicado) que funcione igual em development, staging, homologation e production.

**Architecture:** uma fundação (`APP_ENV`, `configureApp`, versionamento, filtro de erro, CORS, export do OpenAPI) e helpers compartilhados; depois cada módulo migra para DTO + mapper + centavos + Swagger completo; por fim remoção das rotas de auth e o teste de contrato no CI.

**Tech Stack:** NestJS 10 (`enableVersioning`), class-validator, @nestjs/swagger, TypeORM 0.3, Jest + supertest, GitHub Actions.

**Spec:** `docs/specs/2026-11-29-contrato-api-v1.md` (C1–C18) + `docs/knowledge/api-contract.md` (estado atual e divergências 1–11).

## Global Constraints

- Seguir `CLAUDE.md`, `docs/knowledge/patterns.md`, `docs/knowledge/api-contract.md`; TDD.
- **Não commitar** (o usuário commita). Cada tarefa termina com `npm run lint:check && npm run typecheck && npm test` verde; tarefas que tocam HTTP/e2e também `DB_PASSWORD=test@123 REDIS_PASSWORD=fintrack_redis_dev npm run test:e2e`.
- Nunca ler/editar `.env` real; `.env.example` só com placeholders. **Nenhuma migration** (schema não muda) — `npm run migration:check` = "No changes".
- **Regra financeira não muda**: cálculo interno continua em centavos como hoje; só a fronteira HTTP muda.
- Dinheiro na API: inteiro em centavos, campo com sufixo `Cents`; exceção única: `averagePrice` de ativo em reais `number` ≤ 6 casas (C15); `currentQuantity` `number` ≤ 6 casas.
- `MAX_MONEY_CENTS = 999_999_999_999` (= `MAX_MONEY` × 100).
- Corpo de erro: `{ statusCode, code, message, error, details? }`; validação: `code: 'VALIDATION_FAILED'`, `message: string[]`, `errors: [{ field, constraint, message }]`.
- Code derivado da chave de `ErrorMessages`: chave simples → ela mesma (`CONCURRENT_UPDATE`); aninhada `NOT_FOUND.X` → `X_NOT_FOUND`; `PLAN_REQUIRED` com `details: { requiredPlan }`. Sem code próprio → por status: 400 `BAD_REQUEST`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 409 `CONFLICT`, 422 `UNPROCESSABLE_ENTITY`, 429 `TOO_MANY_REQUESTS`, 503 `SERVICE_UNAVAILABLE`, 500/outros `INTERNAL_ERROR`. Textos de `message` **não mudam**.
- Rotas em `/v1/...` via `enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })`; `health` com `VERSION_NEUTRAL`; `/docs` fora.
- `APP_ENV` ∈ `development | staging | homologation | production` (padrão `development`); implantado = staging/homologation/production. `NODE_ENV=production` sem `APP_ENV` → erro de boot.
- Paginação: `{ data, total, page, limit }` com `PaginationDto` (page ≥ 1, default 1; limit default 20) em transações, parcelas, ativos, contatos, splits; cartões e faturas = array.
- Datas: `YYYY-MM-DD` estrito; mês `YYYY-MM`.
- Nenhum `userId` em resposta; opcionais sempre presentes com `null`.

## Review Focus

1. **Cliente mandando reais no lugar de centavos** (`totalAmountCents: 12.5`) → 400 `VALIDATION_FAILED` (inteiro obrigatório); teste em Task 5 (helpers) e no DTO de transação (Task 7).
2. **Rota antiga sem `/v1`** (`GET /cards`) → 404, e `GET /health` continua 200 sem versão; teste em Task 2.
3. **Staging com `NODE_ENV=production` e Swagger** → Swagger ligado em staging/homologation, desligado em production; CORS `http://` rejeitado em staging; teste em Task 1.
4. **Erro lançado por guard/throttler/Nest sem code** (ex.: `ParseUUIDPipe`, 429, 500 inesperado) → corpo com code por status e nunca vazamento de stack/mensagem interna em 500; teste em Task 3.
5. **Valor decimal do banco com arredondamento** (`"0.29"` → 29, `"1234567.89"` → 123456789, `null` → `null`) → centavos exatos no mapper; teste em Task 5 (`toApiCents`).

---

### Task 1: Ambientes (`APP_ENV`)

**Files:** Create `src/config/app-env.ts` (+ spec). Modify `src/config/http.config.ts` (`isSwaggerEnabled`), `src/config/typeorm.config.ts` (SSL/senha por "implantado"), `src/main.ts` (helmet), `scripts/validate-env.sh`, `.env.example`, `docker-compose*.yml`/`Dockerfile` só se precisarem documentar `APP_ENV`.

**Produces:**
```ts
export type AppEnv = 'development' | 'staging' | 'homologation' | 'production';
export function resolveAppEnv(env: NodeJS.ProcessEnv): AppEnv;   // lança Error se APP_ENV inválido, ou se NODE_ENV=production e APP_ENV ausente
export function isDeployedEnv(appEnv: AppEnv): boolean;           // staging | homologation | production
```
- `isSwaggerEnabled(env)`: `SWAGGER_ENABLED=true` → true; senão `resolveAppEnv(env) !== 'production'`.
- typeorm: SSL default e "senha obrigatória" passam a usar `isDeployedEnv` (hoje `NODE_ENV === 'production'`).
- helmet `upgradeInsecureRequests` ligado quando implantado.
- `validate-env.sh`: valida `APP_ENV` (4 valores), exige `CORS_ORIGINS` e senha do banco quando implantado, exige `APP_ENV` quando `NODE_ENV=production`.

- [ ] **Step 1: testes falhando** (`app-env.spec.ts`, `http.config.spec.ts`, `typeorm.config.spec.ts`): `resolveAppEnv({})` → `'development'`; `{ APP_ENV: 'homologation' }` → `'homologation'`; `{ APP_ENV: 'qa' }` → throw; `{ NODE_ENV: 'production' }` → throw; `isDeployedEnv('staging') === true`, `('development') === false`; Swagger: staging/homologation → true, production → false, production + `SWAGGER_ENABLED=true` → true; typeorm: `APP_ENV=staging` sem `DB_SSL` → SSL ligado; staging sem senha → erro.
- [ ] **Step 2–4:** FAIL → implementar → PASS. Rodar `APP_ENV=staging NODE_ENV=production bash scripts/validate-env.sh` com vars de exemplo e conferir a mensagem de erro quando falta `CORS_ORIGINS`.

### Task 2: `configureApp`, `/v1` e CORS

**Files:** Create `src/app.setup.ts` (+ spec), `src/config/cors.config.ts` (+ spec). Modify `src/main.ts`, `src/health/health.controller.ts` (`version: VERSION_NEUTRAL`), `test/health.e2e-spec.ts`, `test/account-deletion-http.e2e-spec.ts` (usar `configureApp`, paths `/v1/...`), `.env.example` (`CORS_ORIGINS`).

**Interfaces — Consumes:** Task 1. **Produces:**
```ts
export interface ConfigureAppOptions { server?: boolean }  // server=true: helmet + CORS (main.ts); false: e2e/OpenAPI
export function configureApp(app: INestApplication, options?: ConfigureAppOptions): void; // versionamento, ValidationPipe global, filtros globais (Task 3 pluga aqui)
export function parseCorsOrigins(env: NodeJS.ProcessEnv): string[]; // CORS_ORIGINS (ou alias CORS_ORIGIN), trim, sem vazios; '*' → throw; implantado: só https:// sem path, lista vazia → throw; development vazio → ['http://localhost:5173','http://localhost:3000']
```
CORS: `origin` por allowlist (callback), `credentials: false`, `methods: ['GET','POST','PATCH','DELETE']`, `allowedHeaders: ['Authorization','Content-Type','Accept-Language']`, `exposedHeaders: ['Retry-After']`, `maxAge: 600`.
`DeletedUserFilter` deixa de ser `APP_FILTER` em `app.module.ts` e passa a ser registrado por `configureApp` (junto do filtro da Task 3) — um único lugar.

- [ ] **Step 1: testes falhando:** `parseCorsOrigins` (lista com espaços; `*` → throw; staging com `http://x` → throw; staging sem var → throw; development sem var → defaults; alias `CORS_ORIGIN`). E2e `test/versioning.e2e-spec.ts` com `AppModule`-free app mínima (controller de teste + health) via `configureApp`: `GET /v1/<rota>` 200, `GET /<rota>` 404, `GET /health/live` 200, `GET /v1/health/live` 404. Ajustar `account-deletion-http.e2e-spec.ts` para `/v1/users/me`.
- [ ] **Step 2–4:** FAIL → implementar → PASS (unit + e2e).
- [ ] **Step 5:** teste unitário de `isFailClosedRoute` continua verde; e2e prova 503 fail-closed em `DELETE /v1/users/me` com storage do throttler falhando **se** já houver infraestrutura de teste para isso; senão registrar no relatório.

### Task 3: Formato de erro com `code`

**Files:** Create `src/common/errors/error-codes.ts` (+ spec), `src/common/errors/api-error.filter.ts` (+ spec), `src/common/errors/validation-exception.factory.ts` (+ spec), `src/common/errors/api-error-response.dto.ts`. Modify `src/app.setup.ts` (registrar), `src/auth/guards/tier.guard.ts` e `src/transactions/transactions.service.ts` (PLAN_REQUIRED com `details`), `src/common/filters/deleted-user.filter.ts` (corpo no formato novo: `code: 'INVALID_TOKEN'`).

**Produces:**
```ts
export function errorCodeForMessage(message: string): string | undefined; // reverse map de ErrorMessages (strings) → code
export function defaultCodeForStatus(status: number): string;
export class ApiErrorResponseDto { statusCode!: number; code!: string; message!: string | string[]; error!: string; details?: Record<string, unknown>; errors?: { field: string; constraint: string; message: string }[] }
export function planRequiredException(plan: Plan): ForbiddenException; // body { code:'PLAN_REQUIRED', message: ErrorMessages.PLAN_REQUIRED(plan), details:{ requiredPlan: plan } }
```
Filtro global `@Catch()` (estende `BaseExceptionFilter` só para não-HTTP): `HttpException` → usa `code` do corpo se houver, senão `errorCodeForMessage(message)`, senão `defaultCodeForStatus`; erro não-HTTP → 500 `INTERNAL_ERROR` com message genérica `Internal server error` (nunca a mensagem interna) e log do erro. `DeletedUserFilter` roda antes (ordem de registro) e continua convertendo 23503 `FK_*_user` → 401.

- [ ] **Step 1: testes falhando:** todo valor string de `ErrorMessages` (inclusive aninhado) tem code **único** e no formato `^[A-Z][A-Z0-9_]*$`; `NOT_FOUND.CARD` → `CARD_NOT_FOUND`; `CONCURRENT_UPDATE` → `CONCURRENT_UPDATE`; filtro: `NotFoundException(ErrorMessages.NOT_FOUND.CARD)` → `{ statusCode:404, code:'CARD_NOT_FOUND', message:'Card not found', error:'Not Found' }`; `ParseUUIDPipe` → 400 `BAD_REQUEST`; `ThrottlerException` → 429 `TOO_MANY_REQUESTS`; `new Error('db password=x')` → 500 `INTERNAL_ERROR`, body sem `password`; validação de DTO com 2 erros → `VALIDATION_FAILED`, `errors.length === 2`, `message` array; `planRequiredException(Plan.PREMIUM)` → `details.requiredPlan === 'premium'`.
- [ ] **Step 2–4:** FAIL → implementar → PASS; e2e existentes que checam corpo de erro ajustados (só o formato, nunca o status).

### Task 4: OpenAPI publicado (export sem conectar)

**Files:** Modify `src/config/swagger.config.ts` (extrair `buildOpenApiDocument(app)`, `operationIdFactory: (controllerKey, methodKey) => \`${controllerKey.replace(/Controller$/, '')}_${methodKey}\``, componente `ApiErrorResponseDto`). Create `scripts/export-openapi.ts`, `openapi.json` (gerado), npm script `openapi:export`, teste `test/openapi-export.e2e-spec.ts` ou spec equivalente. Modify `.github/workflows/ci.yml` (passo `npm run openapi:export && git diff --exit-code openapi.json` no job que roda e2e, mensagem "rode npm run openapi:export e commite").

- Script: cria a app de forma que **nenhuma conexão** com Postgres/Redis/Firebase seja aberta (testar `NestFactory.create(AppModule, { preview: true, logger: false })`; se falhar, `Test.createTestingModule({ imports: [AppModule] })` com overrides dos providers de infraestrutura). Chama `configureApp(app, { server: false })` e `buildOpenApiDocument(app)`; grava JSON com chaves ordenadas e indentação 2; `servers: [{ url: '/' }]`, paths com `/v1`.
- [ ] **Step 1: teste falhando:** rodar o export com `DB_HOST=invalid.invalid REDIS_HOST=invalid.invalid` e credenciais Firebase vazias → termina em < 20 s com exit 0 e o documento tem `paths['/v1/cards']` e `paths['/health/live']`, e todo `operationId` é único.
- [ ] **Step 2–4:** FAIL → implementar → PASS; gerar e versionar `openapi.json`.

### Task 5: Helpers compartilhados de contrato

**Files:** Modify `src/common/money.ts`, `src/common/money-limits.ts`, `src/common/dto/pagination.dto.ts`. Create `src/common/dto/paginated-response.dto.ts`, `src/common/decorators/api-paginated-response.decorator.ts`, `src/common/validators/is-iso-date.decorator.ts`, `src/common/validators/is-money-cents.decorator.ts` (+ specs).

**Produces:**
```ts
export const MAX_MONEY_CENTS = 999_999_999_999;
export function toApiCents(value: string | number | null): number | null; // decimal do banco → centavos (exato, via toCents); null → null
export function fromApiCents(cents: number): string;                       // centavos → decimal string para gravar (ex.: 1250 → '12.50')
export function toApiDecimal(value: string | null, maxDecimals: number): number | null; // ativos: '0.000123' → 0.000123
export function IsMoneyCents(options?: { min?: number }): PropertyDecorator; // @IsInt + @Min(min ?? 1) + @Max(MAX_MONEY_CENTS) + @ApiProperty({ type: 'integer' })
export function IsIsoDate(): PropertyDecorator;   // @Matches(/^\d{4}-\d{2}-\d{2}$/) + @IsDateString({ strict: true })
export class PaginatedResponseDto<T> { data!: T[]; total!: number; page!: number; limit!: number }
export function ApiPaginatedResponse(model: Type<unknown>): MethodDecorator; // @ApiExtraModels + @ApiOkResponse com allOf/getSchemaPath
export interface Paginated<T> { data: T[]; total: number; page: number; limit: number }
```
- [ ] **Step 1: testes falhando:** `toApiCents('0.29') === 29`, `('1234567.89') === 123456789`, `(null) === null`, `(12.5) === 1250`; `fromApiCents(1250) === '12.50'`, `(1) === '0.01'`; `toApiDecimal('0.000123', 6) === 0.000123`; DTO de teste com `@IsMoneyCents()`: `12.5` → erro, `0` → erro (min 1), `MAX_MONEY_CENTS + 1` → erro, `1250` ok; `@IsIsoDate()`: `'2026-11-29'` ok, `'2026-11-29T10:00:00Z'` erro, `'2026-02-30'` erro.
- [ ] **Step 2–4:** FAIL → implementar → PASS.

### Tasks 6–12: Migração por módulo

Cada tarefa aplica, **no seu módulo**, o mesmo checklist (spec C3, C5–C9, C11, C15 e divergências 1–11):
1. Mapper puro `src/<mod>/<x>.mapper.ts` (`XMapper.toDto`, padrão `user.mapper.ts`); controller nunca devolve entity.
2. Dinheiro de entrada com `@IsMoneyCents()` e campo `...Cents`; service converte com `fromApiCents` **na fronteira** (ou recebe centavos se já calcula em centavos) — lógica de negócio inalterada; saída com `toApiCents`.
3. Sem `userId`; opcionais `@ApiProperty({ nullable: true, type: ... })` sempre presentes.
4. Datas com `@IsIsoDate()`; meses com regex existente.
5. Listas ilimitadas → `Paginated<T>` + `@ApiPaginatedResponse(Dto)`.
6. Swagger: `@ApiOperation({ summary })` em toda rota, um `@Api*Response({ type: ApiErrorResponseDto, description })` por erro possível (consultar o service: 400/401/403/404/409/422), `enumName` em todo enum, `description` nos 204.
7. Testes: spec do mapper (centavos exatos, nulos presentes, sem `userId`); specs de controller/service/e2e existentes ajustados para centavos e `/v1`; **nenhum teste de regra de negócio removido** — só a unidade/forma muda.
8. Atualizar `openapi.json` (`npm run openapi:export`).

| Task | Módulo | Pontos específicos |
|---|---|---|
| 6 | `cards` + `card-invoices` + `invoices` DTOs | `creditLimitCents`, disponível/crédito em centavos, `amountCents` de pagamento/encargo, entradas de fatura; cartões e faturas continuam array; 409/422 documentados (`INVOICE_NOT_ACCEPTING_ENTRIES`, `PAYMENT_DATE_IN_FUTURE`, `CONCURRENT_UPDATE`, `CARD_ARCHIVED`). |
| 7 | `transactions` (+ items) | `TransactionMapper`; `totalAmountCents`, `unitPriceCents`; `GET /v1/transactions` → `Paginated<TransactionResponseDto>`; `GET /v1/transactions/:id` → `TransactionDetailResponseDto` com `items`, `installments`, `splits` tipados (reusar mappers de installments/splits); `category`/`cardId` nullable; 409 `TRANSACTION_HAS_PENDING_SPLITS`, 422 `TOTAL_LESS_THAN_INSTALLMENTS`, 403 `PLAN_REQUIRED` com details; `@IsIsoDate` em query (`dateFrom`/`dateTo` ou nomes atuais). Teste: `totalAmountCents: 12.5` → 400. |
| 8 | `installments` | `amountCents`, `coveredAmountCents`, `remainingAmountCents`; lista paginada; datas de query estritas. |
| 9 | `splits` + `contacts` | `assignedAmountCents`; `GET /v1/splits?transactionId=` paginado (transactionId continua obrigatório); contatos já paginados → `Paginated<ContactResponseDto>` com o DTO genérico. |
| 10 | `assets` | `AssetMapper`; `averagePrice` reais `number` ≤ 6 casas (C15, `toApiDecimal`), `currentQuantity` `number`; `acquisitionDate` `YYYY-MM-DD` estrito; lista paginada. |
| 11 | `reports` | todos os totais de fatura/resumo/recebíveis em `...Cents`; `byCategory`/`byCard`/`byPaymentMethod` com `amountCents`; Swagger de erros. |
| 12 | `users` + `health` | `UserResponseDto` sem campos internos indevidos; health com `@ApiOkResponse`/`@ApiServiceUnavailableResponse`. |

- [ ] Para cada tarefa: **Step 1** testes do mapper e ajustes de spec/e2e falhando → **Step 2** FAIL → **Step 3** implementar → **Step 4** PASS (unit + e2e) → **Step 5** `npm run openapi:export` e diff revisado.

### Task 13: Auth mínima (C4, C17)

**Files:** Modify `src/auth/auth.controller.ts`, `auth.service.ts` (+ specs), `auth.module.ts`. Delete `src/auth/firebase-auth.service.ts` (+ spec) e DTOs de login/forgot/reset/login-response **se** ficarem sem uso; remover de `ErrorMessages` e dos 3 `common.json` só o que ficar órfão; `src/common/constants/firebase-errors.ts` (`FirebaseRestError` se órfão); `.env.example`/`validate-env.sh` (`FIREBASE_API_KEY` se não for mais usado pelo backend).
- Ficam: `POST /v1/auth/register` (inalterado, C17), `POST /v1/auth/logout`.
- [ ] **Step 1: testes falhando:** e2e/controller: `POST /v1/auth/login`, `/forgot-password`, `/reset-password` → 404; register e logout continuam com os mesmos testes. `grep -rn "identitytoolkit\|FirebaseAuthService" src` → vazio.
- [ ] **Step 2–4:** FAIL → implementar → PASS; `openapi:export`.

### Task 14: Teste de contrato (C12) + CI

**Files:** Create `test/contract/openapi-contract.ts` (helper) e `test/contract.e2e-spec.ts`; dev-dependency de validação de schema OpenAPI (escolha do implementador entre `jest-openapi` e `ajv` + `@apidevtools/swagger-parser`, justificada no relatório; integration-guard revisa). Modify `.github/workflows/ci.yml` se precisar.
- Helper `expectResponseToMatchSpec(res, method, path)` valida status e corpo contra `openapi.json`.
- [ ] **Step 1:** e2e com app real (`configureApp` + módulos reais + banco de teste, Firebase mockado como nos e2e atuais) chamando **ao menos uma rota de cada controller** (sucesso + um erro) e validando com o helper. Prova inversa: alterar temporariamente um campo de um mapper (ex.: remover `totalAmountCents`) → o teste falha; restaurar.
- [ ] **Step 2–4:** FAIL → implementar → PASS.

### Task 15: Documentação + verificação final

**Files:** `docs/knowledge/api-contract.md` (reescrever §1, §3, §4, §6, §10 para o contrato v1; remover o aviso 🔜 e as divergências resolvidas; exceção C15), `architecture.md` (`configureApp`, versionamento, `APP_ENV`, mappers obrigatórios, pipeline OpenAPI), `integrations.md` (CORS, remoção do Firebase REST, OpenAPI no CI, `APP_ENV`), `patterns.md` (centavos na API com `IsMoneyCents`/`toApiCents`, mapper obrigatório, `code` de erro, `IsIsoDate`), `business-rules.md` (só se citar valores de API em reais), `docs/specs/2026-11-29-frontend-mapeamento.md` (auth e dinheiro alinhados), spec → "implementada". Ler antes de editar; Edit; `git diff --numstat docs/`.
- [ ] Verificação: `npm run lint:check && npm run typecheck && npm test && DB_PASSWORD=test@123 REDIS_PASSWORD=fintrack_redis_dev npm run test:e2e && DB_PASSWORD=test@123 REDIS_PASSWORD=fintrack_redis_dev npm run migration:check && npm run openapi:export && git diff --exit-code openapi.json`.
- [ ] Guardiões sobre o diff: `api-contract`, `patterns`, `architect`, `integration-guard`, `business-rules` (centavos não podem mudar regra), `security-reviewer` (CORS, erro 500 sem vazamento, auth removida).
