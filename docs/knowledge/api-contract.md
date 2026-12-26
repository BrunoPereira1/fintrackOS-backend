# Contrato HTTP da API — FinTrack OS

O que um cliente (o frontend) vê: rotas, métodos, status, corpos de entrada e saída, erros e Swagger. Guardião: subagente `api-contract`.

Fronteiras com os outros documentos (não duplique; aponte):
- **Regras financeiras** (quando algo é 422, qual plano, o que é "vencida") → `business-rules.md`. Aqui fica só **como** isso aparece no HTTP.
- **Como escrever** DTO/service/controller (estrutura de arquivo, posse no service, `toCents`) → `patterns.md`.
- **Camadas, guards na cadeia, cache, sessão** → `architecture.md`.

Este documento descreve o **contrato v1** (spec `docs/specs/2026-11-29-contrato-api-v1.md`, decisões C1–C18 do usuário em 2026-11-29, implementada), mais C19/C20 (2026-12-08) e a fase de limites de entrada no schema (spec `docs/specs/2026-12-08-limites-no-schema.md`, C21–C28, implementada em 2026-12-25). A fonte da verdade do formato é o `openapi.json` versionado na raiz, gerado do código e conferido no CI e pelo teste de contrato (§8). Toda regra abaixo cita o arquivo de referência no código. Onde algo ainda diverge, a regra **não** foi inventada: o caso está em [Divergências em aberto](#divergências-em-aberto).

Os outros documentos (`business-rules.md`, `patterns.md`) citam rotas sem o prefixo (`POST /transactions`); no HTTP todas elas ficam sob `/v1` (§1), exceto `/health`.

## 1. Configuração global (o que vale para todas as rotas)

Referência: `src/app.setup.ts` (`configureApp`), `src/main.ts`, `src/config/cors.config.ts`, `src/config/app-env.ts`, `src/config/http.config.ts`, `src/config/swagger.config.ts`.

- **Montagem única (C14)**: `configureApp(app, { server })` aplica versionamento, `ValidationPipe`, filtros de erro e — só com `server: true` (o `main.ts`) — helmet e CORS. `main.ts`, os e2e e o export do OpenAPI usam a mesma função; o que o cliente vê nos testes é o que roda em produção.
- **Versionamento por URI (C1)**: `enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })` → toda rota em **`/v1/...`** (`/v1/cards`, `/v1/users/me`). Rota sem versão (`GET /cards`) → **404**. **Exceção**: `health` usa `VERSION_NEUTRAL` → `GET /health` e `GET /health/live` sem prefixo (probes não mudam com a versão). `/docs` fica fora do versionamento. Não há prefixo global (`/api`). Uma `/v2` futura é por rota/controller (`@Version('2')`, §10).
- **Ambientes (C18)**: `APP_ENV` ∈ `development | staging | homologation | production` (padrão `development`; `NODE_ENV=production` sem `APP_ENV` → boot falha). Rotas, formato de erro e contrato são **idênticos** nos quatro. "Implantado" (staging/homologation/production) muda só a segurança: `CORS_ORIGINS` obrigatória e só `https://`, CSP com `upgrade-insecure-requests`. Swagger (`/docs`) por padrão ligado em development/staging/homologation e desligado em production; `SWAGGER_ENABLED` explícito vence em qualquer ambiente (`true` liga, `false` desliga — `isSwaggerEnabled`).
- **JSON** em entrada e saída; helmet ativo. **CORS (C10)**: allowlist `CORS_ORIGINS` (lista por vírgula; `CORS_ORIGIN` aceito como alias legado quando `CORS_ORIGINS` está vazia), cada item só `esquema://host[:porta]`, `*` sempre rejeitado; em development sem a variável → `http://localhost:5173` e `http://localhost:3000`. `credentials: false` (auth é Bearer, sem cookie), métodos `GET, POST, PATCH, DELETE`, headers `Authorization, Content-Type, Accept-Language`, `Retry-After` exposto (para o cliente tratar 429), `maxAge` 600. Origem fora da lista só não recebe os headers de CORS (o navegador bloqueia) — nunca 500.
- **`ValidationPipe` global** com `whitelist: true`, `forbidNonWhitelisted: true`, `transform: true` (sem `enableImplicitConversion`) e `exceptionFactory` de `VALIDATION_FAILED` (§4): campo desconhecido no body/query/params → **400**; números e booleanos na query precisam de `@Type(() => Number)` / `@Transform` explícito (ex.: `PaginationDto`, `QueryCardsDto.includeArchived`).
- **Throttler global** (`AppThrottlerGuard`, `APP_GUARD`): excesso → **429** `TOO_MANY_REQUESTS` (header `Retry-After`). `POST /v1/auth/register` tem `@Throttle` mais restrito (3/min, 10/10 min). `health` usa `@SkipThrottle({ default, short, medium })`.
- **Filtros globais de erro** (registrados só em `configureApp`): `ApiErrorFilter` monta **todo** corpo de erro (§4); `DeletedUserFilter` (estende o anterior) converte FK `FK_<tabela>_user` violada (sessão residual de conta excluída, D39) em **401** `INVALID_TOKEN`, nunca 500.
- **Swagger** em `/docs` (quando ligado) e `openapi.json` versionado saem do mesmo `buildOpenApiDocument` (§8). Esquema de auth único: `firebase-jwt` (Bearer, Firebase ID Token obtido pelo SDK no cliente). Cada `@ApiTags` usado precisa estar registrado com `.addTag(...)` em `swagger.config.ts`.
- **Autenticação**: login, refresh, Google/Apple e reset de senha acontecem **só no cliente** (SDK Firebase, C4). O backend não tem `/auth/login`, `/auth/forgot-password` nem `/auth/reset-password`; tem `POST /v1/auth/register` (e-mail + senha + documento; checa o documento antes de criar a conta, C17) e `POST /v1/auth/logout` (revoga em todos os dispositivos).

## 2. Rotas

Referência: `src/cards/cards.controller.ts`, `src/users/users.controller.ts`, `src/reports/reports.controller.ts`, `src/cards/card-invoices.controller.ts`.

Os caminhos abaixo omitem o prefixo `/v1` (§1).

- **Recurso no plural, kebab-case**: `/cards`, `/transactions`, `/installments`, `/splits`, `/contacts`, `/assets`; visões com nome composto em kebab-case (`/reports/monthly-summary/:month`).
- **Recurso do próprio usuário** é `me`, nunca o id: `GET|PATCH|DELETE /users/me`. Nenhuma rota recebe `userId` em path, query ou body — o usuário vem **só** do token (`@CurrentUser()`).
- **`:id` é UUID**: `@Param('id', ParseUUIDPipe)` → id malformado = **400** (nunca chega ao service). Rota com vários segmentos usa `@Param() params: XParamsDto` com `@IsUUID`/`@Matches` em cada campo (`CardInvoiceParamsDto`, `InvoiceParamsDto`).
- **Mês** em path é `YYYY-MM` validado por regex `^\d{4}-(0[1-9]|1[0-2])$` (mês da fatura = mês do **vencimento**).
- **Sub-recurso** aninhado sob o dono: `/cards/:cardId/invoices/:month/payments[/:id]`, `/charges[/:id]`.
- **Ação não-CRUD** = `POST /<recurso>/:id/<verbo>` (ex.: `POST /cards/:id/restore` → 200 com o recurso atualizado). `DELETE` que na verdade arquiva/vende continua sendo `DELETE` (cartão D12, asset vendido) — o cliente não precisa saber que é soft delete.
- **Visões de leitura** (relatórios) ficam em `/reports/...`, só `GET`.

## 3. Métodos e status de sucesso

| Operação | Método | Status | Corpo | Referência |
|---|---|---|---|---|
| Criar | `POST /x` | **201** (padrão do Nest) | `XResponseDto` | `cards.controller.ts` `create` |
| Criar transação | `POST /transactions` | **201** | `TransactionDetailResponseDto` (detalhe com `items`, `installments`, `splits`, relido depois de gravar — C6) | `transactions.controller.ts` `create` |
| Listar | `GET /x` | 200 | página ou array (ver §6) | `contacts.controller.ts` `findAll` |
| Ler um | `GET /x/:id` | 200 | `XResponseDto` (transação: `TransactionDetailResponseDto`) | |
| Editar (parcial) | `PATCH /x/:id` | 200 | `XResponseDto` **completo** atualizado (transação: o detalhe, C6) | |
| Remover/arquivar | `DELETE /x/:id` | **204** com `@HttpCode(HttpStatus.NO_CONTENT)`, sem corpo | — | |
| Ação | `POST /x/:id/acao` | **200** com `@HttpCode(HttpStatus.OK)` | `XResponseDto` | `cards.controller.ts` `restore` |
| Ação sem retorno (logout) | `POST /auth/logout` | **204** | — | `auth.controller.ts` |
| Cadastro | `POST /auth/register` | **201** | `UserResponseDto` | `auth.controller.ts` |
| Excluir a conta | `DELETE /users/me` | **204** (tudo apagado) **ou 202** (exclusão aceita; a remoção no provedor de login termina no job — D35–D38) | — | `users.controller.ts` `deleteAccount` |

- Não existe `PUT`: edição é sempre `PATCH` com DTO `PartialType(...)`.
- Status dinâmico (204 **ou** 202) só via `@Res({ passthrough: true })` + `res.status(...)`, como em `users.controller.ts`; os dois status precisam estar no Swagger.

## 4. Erros

Referência: `src/common/constants/error-messages.ts`, `src/auth/guards/*.ts`, `src/config/throttler.config.ts`, `docs/knowledge/patterns.md` (Services).

**Formato do corpo** (C2/C16 — `ApiErrorFilter` + `validationExceptionFactory` em `src/common/errors/`, registrados em `configureApp`; DTO `ApiErrorResponseDto`):
```json
{ "statusCode": 404, "code": "CARD_NOT_FOUND", "message": "Card not found", "error": "Not Found" }
{ "statusCode": 403, "code": "PLAN_REQUIRED", "message": "This feature requires the premium plan", "error": "Forbidden", "details": { "requiredPlan": "premium" } }
{ "statusCode": 400, "code": "VALIDATION_FAILED", "message": ["name must be a string"], "error": "Bad Request",
  "errors": [{ "field": "name", "constraint": "isString", "message": "name must be a string" }] }
```
- **`code` é o que o cliente usa** (estável, `UPPER_SNAKE`; o front traduz por ele). Derivado da chave de `ErrorMessages` por `errorCodeForMessage`: chave simples → ela mesma (`CONCURRENT_UPDATE`); aninhada `NOT_FOUND.X` → `X_NOT_FOUND`. `PLAN_REQUIRED` sai de `planRequiredException(plan)` (`src/common/errors/error-codes.ts`) com `details.requiredPlan` — **nunca** `new ForbiddenException(ErrorMessages.PLAN_REQUIRED(...))`. Sem code próprio (guard, throttler, `ParseUUIDPipe`, JSON malformado) → code do status: 400 `BAD_REQUEST`, 401 `UNAUTHORIZED`, 403 `FORBIDDEN`, 404 `NOT_FOUND`, 405 `METHOD_NOT_ALLOWED`, 409 `CONFLICT`, 413 `PAYLOAD_TOO_LARGE`, 415 `UNSUPPORTED_MEDIA_TYPE`, 422 `UNPROCESSABLE_ENTITY`, 429 `TOO_MANY_REQUESTS`, 503 `SERVICE_UNAVAILABLE`; qualquer outro 4xx → `BAD_REQUEST` (erro do cliente nunca é `INTERNAL_ERROR`); 500/outros 5xx → `INTERNAL_ERROR`. Um `code` vindo no corpo da exceção só é aceito em `UPPER_SNAKE` (`^[A-Z][A-Z0-9_]*$`); fora disso cai no derivado/status.
- Todo texto string de `ErrorMessages` precisa ser **único** (o mapa texto → code não pode ser ambíguo); `src/common/errors/error-codes.spec.ts` trava isso.
- Erro não-HTTP (bug, banco sem tradução) → 500 `INTERNAL_ERROR` com `message: "Internal server error"` genérica; o erro real só vai para o log.
- `details` é **opcional** e aditivo; `errors` só existe em `VALIDATION_FAILED` (um item por constraint; `field` com o caminho completo `items.0.name`). Em campo aninhado, `message` (e `errors[].message`) mantém o texto do `ValidationPipe` do Nest com o caminho do pai: `"items.0.name must be shorter than or equal to 255 characters"` — dois itens violando a mesma regra geram duas mensagens distintas.
- `message` é **string** para exceções lançadas pelo código, e **array de strings** em `VALIDATION_FAILED`. É texto de debug em **inglês**, sempre de `ErrorMessages` (nunca string solta no `throw`). Mudar o texto ou o code de uma mensagem existente = mudança potencialmente incompatível (§10).
- Mensagens genéricas de propósito não podem ficar mais específicas (enumeração): `INVALID_TOKEN`, `DOCUMENT_UNAVAILABLE`, `SPLIT_INVALID_CONTACT`, `TRANSACTION_INVALID_CARD`, `SPLIT_INVALID_TRANSACTION`.
- **Tradução**: o backend não traduz erros. `message` é texto de debug em inglês; o cliente mostra o texto pelo `code` (i18next no front, C2).
- **`/health` fora do ar** usa o mesmo corpo: 503 `SERVICE_UNAVAILABLE` com `details` por dependência (`{ "database": { "status": "down", "message": "unavailable" }, "redis": { "status": "up" } }`). O `details` nunca traz o erro real (host, porta, credencial) — só `status` e `message: "unavailable"`.

**Quando cada status:**

| Status | Quando | Exemplo / origem |
|---|---|---|
| 400 | DTO inválido, campo extra, `:id` não-UUID, ID de **body** inexistente **ou** de outro usuário (genérico, D30), confirmação errada | `ValidationPipe`, `ParseUUIDPipe`, `TRANSACTION_INVALID_CARD`; `DELETE /users/me`: `confirmation` diferente de `"EXCLUIR"` ou ausente → `ACCOUNT_DELETION_CONFIRMATION` (conferido no controller, antes de qualquer efeito — o DTO só valida a forma), corpo malformado (`confirmation` não-string/> 20, campo extra) → `VALIDATION_FAILED` |
| 401 | Sem token / token inválido / sessão de conta excluída / login não recente | `MISSING_TOKEN`, `INVALID_TOKEN` (`firebase.strategy.ts`, `DeletedUserFilter`), `REAUTH_REQUIRED` (`RecentAuthGuard`) |
| 403 | Plano insuficiente; recurso **da rota** de outro usuário | `PLAN_REQUIRED` + `details.requiredPlan` via `planRequiredException(plan)` (`TierGuard`, `TransactionsService.create`), `ACCESS_DENIED` (padrão de posse) |
| 404 | Recurso da rota inexistente (ou de outro usuário quando a posse é por join: parcelas, splits, pagamentos/encargos de fatura); rota inexistente ou sem `/v1` | `NOT_FOUND.*` → `X_NOT_FOUND`; rota desconhecida → `NOT_FOUND` |
| 405 / 413 / 415 | Método não aceito / corpo grande demais / `Content-Type` não suportado (vêm do Express/Nest, sem code próprio) | `METHOD_NOT_ALLOWED`, `PAYLOAD_TOO_LARGE`, `UNSUPPORTED_MEDIA_TYPE` |
| 409 | Estado impede a operação; e-mail/contato duplicado; corrida de concorrência (cliente tenta de novo) | `CONTACT_HAS_SPLITS`, `CONTACT_EMAIL_IN_USE`, `EMAIL_ALREADY_REGISTERED`, `TRANSACTION_HAS_PENDING_SPLITS`, `CONCURRENT_UPDATE` |
| 422 | Entrada bem formada que viola regra de negócio | `ITEMS_TOTAL_MISMATCH`, `SPLITS_EXCEED_TOTAL`, `CARD_ARCHIVED`, `TOTAL_LESS_THAN_INSTALLMENTS`, `CARD_INSTALLMENT_PAID_VIA_INVOICE` |
| 429 | Rate limit | `TOO_MANY_REQUESTS` (throttler global e `@Throttle` de `POST /auth/register`), com `Retry-After` |
| 503 | Dependência fora: Firebase (inclusive ao validar o token em **qualquer** rota autenticada), Redis do rate limit em rota fail-closed, Postgres/Redis no `/health` | `AUTH_PROVIDER_UNAVAILABLE`, `RATE_LIMIT_UNAVAILABLE` (`@FailClosedThrottle()` e `/auth/*`), `LOGOUT_FAILED`, `SERVICE_UNAVAILABLE` (`/health`) |
| 500 | **Nunca** intencional: `INTERNAL_ERROR` com `message: "Internal server error"` (sem detalhe interno). Erro do Postgres sem tradução vira 500 — capture com `isUniqueViolation`/`isForeignKeyViolation` (nome da constraint) | `src/common/db-errors.ts` |

**Filtro por ID na query string (D28)**: `?cardId=`, `?contactId=`, `?transactionId=` de recurso inexistente ou de outro usuário → **200 com resultado vazio** (lista vazia, `total: 0`, totais zerados), **nunca** 404/403. Malformado continua 400 (`@IsUUID`). Referência: `QueryInstallmentsDto`, `QuerySplitsDto`, `ReceivablesQueryDto`; `business-rules.md` §1.

**Ordem das checagens** (afeta qual status o cliente vê): validação (400) → auth (401) → plano (403) → posse do recurso da rota (404/403) ou do ID do body (400) → regra (422/409). Plano vem antes de posse porque não depende do ID (`business-rules.md` §1).

## 5. DTOs de entrada

Referência: `src/transactions/dto/create-transaction.dto.ts`, `src/common/dto/pagination.dto.ts`, `src/cards/dto/query-cards.dto.ts`.

- `class-validator` em **todo** campo + `@ApiProperty`/`@ApiPropertyOptional` com `example` (e `minimum`/`maximum`/`enum`/`format: 'uuid'` quando houver).
- Limites sempre declarados: `@MaxLength(255)` texto livre, `@MaxLength(254)` e-mail, `@ArrayMaxSize` em arrays, `@Min`/`@Max` em números.
- **Todo validador tem espelho no schema (C21, 2026-12-08, implementada em 2026-12-25)**: o frontend gera a validação dos formulários do `openapi.json`, então body, query e path publicam **exatamente** os limites que o servidor valida — nem a menos (o formulário aceitaria o que a API recusa), nem a mais. O limite é escrito no `@ApiProperty`/`@ApiPropertyOptional`/`@ApiParam` ao lado do validador, e a trava de §8 falha nos dois sentidos. Mapeamento (OpenAPI 3.0):

  | Validador | Schema |
  |---|---|
  | `@MaxLength(n)` / `@MinLength(n)` | `maxLength` / `minLength` |
  | `@Min` / `@Max` | `minimum` / `maximum` |
  | `@IsInt` | `type: integer` |
  | `@IsNumber()` + `@MaxDecimalPlaces(6)` (ativo, C23/C25) | `type: number`, `multipleOf: 0.000001` |
  | `@IsArray` + `@ArrayMaxSize(n)` | `type: array`, `maxItems` (limites do item no componente do item) |
  | `@IsEnum(E)` / `@IsIn(lista)` | `enum` (via `enumName`) |
  | `@IsUUID()` no body; `ParseUUIDPipe` no `:id` | `format: uuid` (no `:id`, via `@ApiUuidParam()` — §8) |
  | `@IsEmail()` | `format: email` (o servidor é a autoridade nos casos de borda) |
  | `@IsIsoDate()` | `format: date` (sem `pattern`) |
  | `@Matches(re)` | `pattern: re.source` — exatamente o `.source`, regex **sem flags** |
  | `@IsOptional` | fora de `required`; `nullable: true` quando aceita `null` (C22, abaixo) |
  | `@ValidateIf(v => v !== undefined)` | fora de `required`, **sem** `nullable` (`null` → 400) |

  **Inexprimíveis** (lista `INEXPRESSIBLE` da trava, cada um com `description` no campo): `document` de `RegisterDto`/`UpdateProfileDto` (`@IsValidDocument`: dígito verificador e regra por `documentType` não cabem sem `oneOf`, que mudaria o tipo gerado — C19; publica `maxLength: 32` + `description`) e `DeleteAccountDto.confirmation` (valor exato `"EXCLUIR"` conferido no controller, D36).
- **`nullable` na entrada (C22)**: só em body. Campo de criação com `@IsOptional` em que `null` tem o **mesmo efeito de omitir** declara `nullable: true` — `CreateTransactionDto` (`category`, `cardId`, `paymentMethod`, `installmentsCount`, `items`), `CreateContactDto` (`email`, `phone`), `CreateInvoiceChargeDto.description`, `CreateInvoicePaymentDto.paidOn`, `CreateSplitDto.itemId`; cada um provado em `test/nullable-null-vs-omit.e2e-spec.ts`. `paymentMethod: null` na criação = omitir por decisão **C28** (usuário, 2026-12-25; regra em `business-rules.md`). `null` com efeito diferente de omitir, sem decisão do usuário, **não** declara `nullable` e vai para `PENDING_NULL_FINDINGS` (hoje vazia) até a decisão.
- **Decimal de ativo no front (C23)**: `multipleOf: 0.000001` com float binário rejeita valores válidos (`885.7`) num validador ingênuo — o validador gerado precisa de tolerância de precisão (Ajv `multipleOfPrecision: 6` ou equivalente).
- **Dinheiro (C3)**: **inteiro em centavos**, campo com sufixo `Cents` (`totalAmountCents`, `unitPriceCents`, `creditLimitCents`, `assignedAmountCents`, `amountCents`), com `@IsMoneyCents()` (`@IsInt` + `@Min(1)` — `{ min: 0 }` onde zero é legítimo, ex.: `creditLimitCents`, `unitPriceCents` — + `@Max(MAX_MONEY_CENTS)` = 999 999 999 999). Valor em reais (`12.5`) → 400 `VALIDATION_FAILED`; o nome antigo sem `Cents` (`totalAmount`) → 400 (whitelist). **Exceção única (C15)**: ativo — `averagePrice` em **reais**, `number` com até 6 casas, e `currentQuantity` `number` até 6 casas (`@IsNumber()` + `@MaxDecimalPlaces(6)` + `@Max(MAX_ASSET_DECIMAL)`, `multipleOf: 0.000001` no schema — C23): centavos perderiam a precisão de cripto/frações. Mais de 6 casas, inclusive em notação exponencial (`1e-7`), → 400 `VALIDATION_FAILED` (C25; o `@IsNumber({ maxDecimalPlaces })` do class-validator dava 500 abaixo de 1e-6 e não deve voltar).
- **Nunca** aceite `userId`, `plan`, `role`, `firebaseUid` (nem `id`, `createdAt`, `status` calculado) em DTO de entrada. Com `forbidNonWhitelisted`, enviá-los = 400.
- **Data de calendário (C9)**: string `YYYY-MM-DD` **estrita** em body e query — `@IsIsoDate()` (`src/common/validators/is-iso-date.decorator.ts`: `@Matches` + `@IsDateString({ strict: true })`, documenta `format: date`; rejeita horário, fuso e datas inexistentes como `2026-02-30`). `CreateTransactionDto.date` usa o par equivalente escrito à mão (mesma validação, mensagem própria). Mês em path: `YYYY-MM` (`MONTH_REGEX`, publicado como `pattern` — §8).
- Enum: `@IsEnum(Enum)` ou `@IsIn(LISTA)` com os **valores em snake_case minúsculo** (ex.: `credit_card`, `partially_paid`) e `enumName` no `@ApiProperty` (§8).
- Update = `PartialType(OmitType(Create, [imutáveis]), { skipNullProperties: false })`: campo omitido = não muda; **`null` explícito → 400** (nunca 500 de NOT NULL no banco). Campo imutável enviado no PATCH → 400 (whitelist). Exceções registradas, em que `null` **limpa** o campo (coluna anulável; `nullable: true` no schema, lista `CLEARABLE_BY_DECISION` da trava): **só** `phone` de contato (`PATCH /contacts/:id`) e `category` de transação (`PATCH /transactions/:id`). O `email` de contato saiu da lista (**C27**, usuário, 2026-12-08): no PATCH, `email: null` ou `""` → 400 `VALIDATION_FAILED` (`@ValidateIf(v => v !== undefined)` + `@IsEmail`, sem `nullable`); na criação continua opcional (omitido ou `null`). `paymentMethod: null` no `PATCH /transactions/:id` → 400 (o C28 vale só na criação).
- Query de listagem paginada estende `PaginationDto`.
- Default de campo opcional fica no DTO (`quantity = 1`, `status = 'pending'`) e aparece no Swagger com `default` — e o campo fica **fora** de `required` (ex.: `quantity` do item de transação, C24).

## 6. Respostas

Referência: `src/*/*.mapper.ts` (`AssetMapper`, `CardMapper`, `ContactMapper`, `InstallmentMapper`, `InvoicePaymentMapper`/`InvoiceChargeMapper` em `invoice-entry.mapper.ts`, `SplitMapper`, `TransactionMapper`, `UserMapper`), `src/common/money.ts`, `src/common/decorators/`.

- **Sempre** um `*ResponseDto` montado por **mapper** (C5–C8): `XMapper.toDto` puro por módulo (`TransactionMapper.toDetailDto` para o detalhe). As visões de relatório (`/reports/*`) saem já no formato do DTO pela calculadora pura do módulo. **Nunca** devolva entity crua: ela vaza colunas internas (`userId`), relações carregadas e decimais como string, e o JSON deixa de bater com o `openapi.json` (o teste de contrato pega — §8).
- **Os campos do DTO e os do mapper são os mesmos**: todo campo retornado está no DTO com `@ApiProperty`, e todo `@ApiProperty` é preenchido pelo mapper (o teste de cada mapper compara as chaves).
- **Nulos explícitos (C8)**: campo opcional vem **sempre presente**, com `null` quando vazio — nunca omitido. No DTO: `@ApiProperty({ nullable: true, type: X })` (fica em `required` no OpenAPI). Exceção de formato: `displayName` do usuário é `string` sempre — coluna `NOT NULL DEFAULT ''` (`''` até o titular informar; o `UserMapper` ainda converte `null` de perfil em cache antigo). Na entrada (`POST /auth/register` e `PATCH /users/me`) `displayName` pode ser omitido, mas `null` explícito → 400 `VALIDATION_FAILED` (C20, 2026-12-08).
- **Sem `userId` em nenhuma resposta (C5)**, nem `firebaseUid`; telefone de contato só em `/contacts` (`ContactMapper.toSummary` embutido em outro recurso = `{ id, name, email }`).
- Enum na resposta com `@ApiProperty({ enum, enumName })`; status derivado (parcela/fatura) documenta a derivação na `description` da **operação** (§8).
- Campos derivados de leitura (saldos, `coveredAmountCents`, `remainingAmountCents`, `status` do razão) só existem na resposta, nunca na entrada.

**Dinheiro (C3).** Todo valor monetário sai como **inteiro em centavos**, com sufixo `Cents` no nome (`totalAmountCents: 25090`, `amountDueCents`, `availableLimitCents`), `type: integer` no OpenAPI (`@ApiCentsProperty(example, description?)`). O mapper converte o decimal do Postgres com `toCents` (exato: `"0.29"` → 29, `"1234567.89"` → 123456789; para valor anulável, `toApiCents`, que mantém `null` → `null`); a entrada volta para a coluna com `centsToDecimalNumber(cents)` (`1250` → `12.5`, exato via `fromApiCents`; nunca `cents / 100`) — helpers em `src/common/money.ts`, regra em `patterns.md` (Dinheiro na fronteira HTTP). Nunca devolva decimal em string (`"250.90"`) nem em reais. **Exceção única (C15)**: ativo — `averagePrice` em **reais**, `number` com até 6 casas, e `currentQuantity` `number` até 6 casas (não é dinheiro), via `toApiDecimal(x, 6)`, nunca string. O cálculo interno continua em centavos como sempre (`business-rules.md` §3); mudar a unidade de um campo é quebra de contrato.

**Datas.**
- Data de calendário (coluna `date`): string `YYYY-MM-DD`, `format: date` no DTO (`InstallmentResponseDto.dueDate`, `InvoiceItemDto`, `ReceivableContactDto.oldestPendingDate`).
- Mês: string `YYYY-MM`.
- Instante (`timestamptz`: `createdAt`, `updatedAt`, `paidAt`, `archivedAt`): string ISO 8601 UTC (`2026-03-12T09:30:00.654Z`), `format: date-time`.

**Paginação (C7).** Envelope único para listas que podem crescer sem limite — **transações, parcelas, ativos, contatos e splits**. Query `page` (≥ 1, padrão 1) e `limit` (1–100, padrão 20) de `PaginationDto`. Resposta:
```json
{ "data": [ ... ], "total": 42, "page": 1, "limit": 20 }
```
Documentado com `@ApiPaginatedResponse(XResponseDto)` (`src/common/decorators/api-paginated-response.decorator.ts`: `allOf` do genérico `PaginatedResponseDto` + `data` tipado e obrigatório) — sem DTO `PaginatedXResponseDto` por módulo. **Arrays** (não paginados, registrados): `GET /cards` (poucos por usuário; exceção em `patterns.md`) e as faturas/listas embutidas em visões (`/reports/*`, `items`/`installments`/`splits` do detalhe da transação). `GET /splits` pagina, mas continua exigindo `?transactionId=` (`QuerySplitsDto`). Tornar paginada uma lista que devolve array (ou o contrário) é quebra de contrato.

## 7. Guards por rota

Referência: `src/cards/cards.controller.ts`, `src/users/users.controller.ts`, `src/auth/auth.controller.ts`, `src/health/health.controller.ts`.

- Classe: `@ApiTags('<tag>')`, `@ApiBearerAuth('firebase-jwt')`, `@UseGuards(AuthGuard, TierGuard)`. Exceções: `auth` (público; `logout` com `AuthGuard` por método) e `health` (público, sem throttle). `users` usa só `AuthGuard` (perfil vale para todo plano).
- **Plano**: `@RequiresTier(Plan.X)` na classe quando todo o recurso exige o plano (`assets`); **por método** quando o rebaixado ainda lê (`cards`, `contacts`, `splits`, `reports/receivables`) — com comentário explicando. Regra de plano que depende do body (cartão/parcelas/splits em transação) fica no service e responde o mesmo 403 `PLAN_REQUIRED`. A matriz de planos é de `business-rules.md` §1.
- **Ação sensível** (exclusão de conta): `@UseGuards(RecentAuthGuard)` → 401 `REAUTH_REQUIRED` se o login tem mais de 5 min.
- **Rate limit fail-closed**: `@FailClosedThrottle()` em rota em que o rate limit não pode ser ignorado se o Redis cair (→ 503). `/auth/*` é fail-closed por padrão.
- Todo guard que pode recusar implica o status correspondente no Swagger daquela rota (§8).

## 8. Swagger (obrigatório e fiel)

Referência: `src/config/swagger.config.ts`, `src/cards/cards.controller.ts`, `src/transactions/transactions.controller.ts`, `src/reports/reports.controller.ts`, `src/users/users.controller.ts`.

- Toda rota: `@ApiOperation({ summary })` e um decorator de sucesso com `type` (`@ApiOkResponse({ type: XResponseDto })`, `type: [XResponseDto]` para array, `@ApiPaginatedResponse(XResponseDto)` para página, `@ApiCreatedResponse`, `@ApiNoContentResponse({ description })`, `@ApiAcceptedResponse`).
- **Todo status de erro que a rota pode devolver é declarado**, com `type: ApiErrorResponseDto` e `description` citando o(s) **code(s)** e **quando** acontece (referencie a decisão: "D30", "D29"): 400 (`VALIDATION_FAILED`/`BAD_REQUEST` e os 400 de negócio), 401 (`MISSING_TOKEN`/`INVALID_TOKEN` — declarado na classe com `@ApiUnauthorizedResponse`; `REAUTH_REQUIRED` na rota), 403 (`PLAN_REQUIRED` com `details.requiredPlan`, `ACCESS_DENIED`), 404, 409, 422 e 503. Hoje toda rota autenticada declara 401 **e 503 `AUTH_PROVIDER_UNAVAILABLE`** (o `AuthGuard` responde 503 quando o Firebase está fora ao validar o token) — os dois **na classe** do controller (`@ApiUnauthorizedResponse` + `@ApiServiceUnavailableResponse({ type: ApiErrorResponseDto, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })`, constante em `api-error-response.dto.ts`); rota que declara o próprio 503 (logout, `DELETE /users/me`) sobrescreve o da classe e precisa citar `AUTH_PROVIDER_UNAVAILABLE` junto dos seus codes (`src/config/swagger.config.spec.ts` varre todas as rotas com `firebase-jwt`). Toda rota com corpo, query ou `:id` declara 400 — o teste de contrato **falha** se a resposta real tiver um status não declarado. Único implícito: **429** do throttler global (vale para qualquer rota, mesmo corpo de erro); ele é declarado só onde faz parte do fluxo esperado (`POST /auth/register`, `DELETE /users/me`). 503 de rate limit fail-closed é declarado nas rotas fail-closed.
- **Status declarado = status retornado.** Se o controller usa `@HttpCode`, `res.status()` ou o default do Nest (POST = 201), o Swagger diz o mesmo.
- **Regras de enum na operação**: `enumName` vira `$ref` no OpenAPI e o `@nestjs/swagger` descarta a `description` da propriedade. Regra de valor de enum (status derivado da parcela/fatura, `paymentMethod: null` = legado (na resposta; na entrada do POST, `null` = omitir — C28)) vai **também** na `description` do `@ApiOperation` das rotas que devolvem o campo (constante exportada do DTO, ex.: `LEDGER_INSTALLMENT_STATUS_RULE`, `INVOICE_STATUS_RULE`), com teste no spec do controller.
- **Enum anulável** (`nullable` + `enumName`) sai como `{ allOf: [{ $ref }], nullable: true }` (`nullableRefsAsAllOf` em `buildOpenApiDocument`): o OpenAPI 3.0 ignora irmãos de `$ref` e o `null` sumiria para o gerador de client.
- Propriedades com `example` realista (dinheiro em **centavos** inteiros, datas `YYYY-MM-DD`, UUID) e `format` (`uuid`, `date`, `date-time`). Todo número inteiro (contadores, `closingDay`/`dueDay`, nº de parcelas, `quantity` de item, `page`/`limit`/`total`, `statusCode`) é `type: 'integer'`; só `averagePrice`/`currentQuantity` de ativo (C15) são `number` (`swagger.config.spec.ts` trava).
- **Trava dos limites de entrada (C21)**: `findInputLimitDivergences` (`src/config/openapi-input-limits.ts`, só usada em teste) descobre os DTOs de entrada **pelas rotas** (`@Body`/`@Query`/`@Param` + `ParseUUIDPipe`, inclusive o herdado por `PartialType`/`OmitType`/`PaginationDto`), lê os metadados do class-validator e compara com o componente (body) ou o parâmetro (query/path) do documento de `buildOpenApiDocument`, pelo mapeamento de §5. Acusa validador sem palavra-chave, palavra-chave de limite sem validador, valores diferentes, validador desconhecido fora de `INEXPRESSIBLE`, `@Matches` com flags, `@IsOptional` de body sem `nullable` (salvo `PENDING_NULL_FINDINGS`), `nullable` sem `@IsOptional` e campo com default em `required`. `src/config/openapi-input-limits.spec.ts` exige lista vazia, tem prova inversa e confere que `API_CONTROLLERS` (`src/config/api-controllers.ts`, lista compartilhada com `swagger.config.spec.ts`) cobre todo controller de `src/` (exceto `HealthController`, sem entrada) — controller novo entra nessa lista. Validador novo sem linha no mapeamento → a trava falha até o mapeamento ser estendido (no helper e em §5).
- **`:id` com `format: uuid`**: toda rota com `@Param('id', ParseUUIDPipe)` declara `@ApiUuidParam()` (`src/common/decorators/api-uuid-param.decorator.ts`); `cardId`/`month` em path vêm de params DTO (`CardInvoiceParamsDto`, `ReportParamsDto`) com `@IsUUID` + `format: uuid`. O pipe continua validando — trocar por DTO mudaria o `code` do erro de `BAD_REQUEST` para `VALIDATION_FAILED` (quebra).
- **Mês `YYYY-MM` em path** (`/cards/:cardId/invoices/:month/...`, `/reports/.../:month`): `@Matches(MONTH_REGEX, { message: MONTH_MESSAGE })` e `pattern: MONTH_REGEX.source` no schema (`src/common/validators/month.ts`). Texto não vazio (`name` de contato): `NON_BLANK_REGEX` (`src/common/validators/non-blank.ts`). Regex compartilhado é sempre constante exportada, sem flags, publicada por `.source`.
- Tag nova → `.addTag(...)` em `src/config/swagger.config.ts`.
- **`openapi.json` versionado (C11)**: o documento sai de `buildOpenApiDocument(app)` (`src/config/swagger.config.ts`, o mesmo do `/docs`), com `operationId` = `<Controller sem sufixo>_<método>` (`openApiOperationId`, ex.: `Cards_findAll` — renomear método de controller muda o contrato) e `ApiErrorResponseDto` registrado como componente. Mudou rota/DTO/decorator → `npm run openapi:export` (chaves ordenadas: mesma entrada → mesmo arquivo) e commite o `openapi.json` junto; o CI (job e2e) roda o export e falha se o arquivo divergir (ou não estiver commitado). Antes de abrir o PR, `npm run openapi:breaking` compara o contrato do código com o de `origin/main` (regra C13, oasdiff — §10); o job `contract-breaking` repete a checagem no PR. O export usa `NestFactory.create(AppModule, { preview: true })` + `configureApp(app, { server: false })`: **não conecta** em Postgres/Redis/BullMQ/Firebase (provado em `test/openapi-export.e2e-spec.ts`), então nada no documento pode depender de provider instanciado ou de env.
- **Teste de contrato (C12)**: `test/contract.e2e-spec.ts` sobe o `AppModule` real (Postgres + Redis, só o `FirebaseAdminService` falso) e valida cada resposta com `expectResponseToMatchSpec(res, method, pathTemplate)` (`test/contract/openapi-contract.ts`, Ajv sobre o `openapi.json`): o status precisa estar documentado na operação e o corpo bater com o schema **sem campo a mais** (objetos viram `additionalProperties: false`, salvo `additionalProperties: true` explícito) — é o que pega `userId`/coluna de entity vazando. Status de erro documentado **sem `type: ApiErrorResponseDto`** também falha (o spec diria "sem corpo"). Rota nova → acrescente ao menos uma chamada de sucesso e uma de erro nesse teste.

## 9. Isolamento visível no contrato

Resumo de `business-rules.md` §1 (D28/D30) do ponto de vista do cliente:

| De onde vem o ID | Inexistente | De outro usuário |
|---|---|---|
| Path (`/x/:id`) | 404 | 403 (404 se posse por join) |
| Query de filtro (`?cardId=`) | 200 vazio | 200 vazio |
| Body (`cardId`, `contactId`, `transactionId`, `itemId`) | 400 genérico | 400 genérico (mesma mensagem) |

## 10. Compatibilidade e quebra de contrato

**Política (C13): dentro de `/v1` só mudanças aditivas.** Clientes (web e, depois, app nas lojas, que não atualiza junto) são gerados do `openapi.json`; uma quebra dentro de `/v1` derruba versões já instaladas.

**Incompatível (quebra)** — proibida dentro de `/v1`; exige decisão explícita do usuário e vira `/v2` da rota (abaixo):
- remover ou renomear campo de resposta, rota, parâmetro de path/query ou valor de enum;
- mudar tipo ou unidade (number → string, centavos ↔ reais, `Date` ISO → `YYYY-MM-DD`, objeto → array, array → página paginada);
- mudar o `code` de um erro existente ou o `operationId` de uma rota (renomear o método do controller);
- renomear schema de componente ou `enumName` (`components/schemas`: o client gerado usa o nome como tipo) — decisão **C19** do usuário (2026-12-08);
- tornar obrigatório um campo de entrada antes opcional, adicionar campo obrigatório, apertar limite (`@Max`, `@MaxLength`, regex);
- mudar status de sucesso ou de erro de um caso existente (ex.: 404 → 400, 200 → 204, 403 → 404);
- campo que era sempre preenchido passar a poder vir `null` ou ausente;
- mudar o texto de uma mensagem de `ErrorMessages` já usada (o cliente pode casar por ela);
- mudar default de query (`limit`, `status = 'pending'`), ordenação documentada, ou semântica de filtro (vazio ↔ 404);
- exigir plano maior, guard novo (`RecentAuthGuard`) ou trocar fail-open por fail-closed numa rota existente.

**Compatível (aditiva)**: campo **novo opcional** na entrada; campo **novo** na resposta; rota nova; valor de enum novo **somente** em campo de entrada (em resposta é quebra se o cliente faz `switch` exaustivo — trate como incompatível); afrouxar limite; novo status de erro para um caso que antes era 500; chave nova em `details` de erro (C16); `code` novo para um erro novo.

**Como tratar uma quebra necessária**: preferir a forma aditiva (campo novo ao lado do antigo, marcar o antigo com `deprecated: true` no `@ApiProperty` e remover só numa versão nova). Sem forma aditiva: perguntar ao usuário antes — nunca decidir sozinho — e, aprovado, criar a **`/v2` só da rota afetada** (`@Version('2')` no handler/controller novo, com DTOs próprios), mantendo a `/v1` funcionando e marcada `deprecated` (`@ApiOperation({ deprecated: true })`) até os clientes migrarem. Registre a quebra na spec, atualize este documento e o teste de controller/contrato que fixa cada versão.

**Checagem automática (oasdiff, ativa desde 2026-12-08)** — `scripts/openapi-breaking.sh`:
- **Onde roda**: localmente com `npm run openapi:breaking` (ou `make openapi-breaking`) — base `origin/main:openapi.json` (rode `git fetch origin main` antes; outra base com `--base-ref REF`), revisão = export do código atual para um arquivo temporário (inclui mudanças não commitadas; não toca no `openapi.json`). No CI, job `contract-breaking`: em PR, base = `HEAD^1` do merge commit (a ponta da branch de destino) e revisão = `openapi.json` commitado; em push na `main`, base = `github.event.before` — é **alerta** (a quebra já entrou; a `main` fica vermelha; push na `main` nunca é cancelado por push seguinte — `cancel-in-progress` só em PR). Base sem `openapi.json` → `::notice::` e passa; push com `before` = 000…, objeto indisponível ou falha de rede ao buscá-lo → `::warning::` e passa; revisão sem o arquivo → `::error::`; `--ci` sem `--base-ref` → `::error::` (não cai em `origin/main`); spec que o oasdiff não carrega (JSON inválido, `$ref` quebrado) → falha. **Pré-requisito**: o job `contract-breaking` precisa estar marcado como *required status check* na proteção da branch `main` (configuração do GitHub, feita pelo dono do repositório; sem isso o PR vermelho ainda pode ser mergeado). Ferramenta, isolamento e atualização: `integrations.md` (linha oasdiff).
- **Regra**: `oasdiff breaking --fail-on ERR` com `--flatten-allof` e `--include-path-params` (renomear parâmetro de path vira remoção da rota). O `--flatten-allof` é obrigatório aqui: o oasdiff rebaixa a WARN toda quebra dentro de `allOf`, e o projeto usa `allOf` em todo `$ref` anulável (§8) e no envelope paginado do `@ApiPaginatedResponse` (`allOf: [PaginatedResponseDto, { data }]`) — sem achatar, campo removido do item de **qualquer** lista paginada passaria (fixture `paginated-item-property-removed.json`).
- **Severidades elevadas** (`.oasdiff-severity-levels.txt`, formato `<id-do-check> ERR`, uma por linha — o oasdiff não aceita comentário nem linha vazia nesse arquivo, por isso a explicação fica aqui). Cada linha tem fixture em `test/fixtures/openapi-breaking/`:
  - remoção de algo já `deprecated` (o oasdiff aceita por padrão — "sancionada"): `api-path-removed-with-deprecation`, `api-removed-with-deprecation`, `request-parameter-removed-with-deprecation`, `request-property-removed-with-deprecation`, `response-required-property-removed-with-deprecation`. **Remover rota/campo `/v1` já `deprecated` falha** mesmo assim: só passa com linha no arquivo de exceção;
  - parâmetro de query ou campo de entrada removido (`request-parameter-removed`, `request-property-removed`): com `forbidNonWhitelisted` (§5) o cliente que ainda manda o campo recebe 400;
  - `response-optional-property-removed`, `response-property-enum-value-removed`, `response-non-success-status-removed` (status de erro trocado ou removido), `api-operation-id-removed` (operationId renomeado), `api-schema-removed` (schema de componente/`enumName` renomeado ou removido — C19), `request-parameter-default-value-changed`/`-removed` (default de query), `request-parameter-pattern-changed`/`request-property-pattern-changed` (o oasdiff não sabe se o regex novo aperta ou afrouxa: afrouxar de verdade passa pelo arquivo de exceção).
  - Já são ERR no oasdiff e têm fixture: campo removido da resposta (inclusive dentro de objeto anulável e do item de página paginada), rota `/v1` removida sem `deprecated`, valor de enum novo em resposta (inclusive anulável/`allOf`), `format` de resposta trocado (`date-time` → `date`), rota pública que passa a exigir autenticação (`security` novo — `api-security-anonymous-access-removed`). Também ERR por padrão, sem fixture própria: mudança de `type`, campo de resposta que passa a `nullable` ou opcional, campo de entrada novo obrigatório ou que vira obrigatório, limite apertado (`maxLength`, `maximum`...), status de sucesso trocado, valor de enum removido de entrada. Valor de enum novo num enum **compartilhado** entre entrada e resposta (mesmo `enumName`) falha pelo lado da resposta.
- **Exceção consciente** (`.oasdiff-err-ignore.md`, passado em `--err-ignore`): só com decisão explícita do usuário. Uma linha por quebra aceita: `- AAAA-MM-DD | <ID da decisão> | <METHOD /path> <texto exato do change>` (o texto em inglês que o oasdiff imprime; a linha casa se contiver método + path e o texto, sem diferenciar maiúsculas; o resto do arquivo é ignorado). **Uma linha por change**: campo removido de DTO compartilhado gera um change por operação e por status. Change de componente (C19) não tem endpoint: a linha usa `components/schemas` no lugar do método + path (`components/schemas removed the schema <Nome>`, com o nome entre crases). A linha é **removida no PR seguinte ao merge** — deixada, mascararia uma quebra futura idêntica.
- **Limites de entrada no schema (desde a fase de 2026-12-25)**: como todo limite validado está no `openapi.json` (C21, §5/§8), os checks `request-*-max-length-set`/`*-decreased`, `*-pattern-added`/`*-pattern-changed`, `*-format` etc. passam a pegar aperto de limite de verdade. A publicação inicial desses limites, que a API já aplicava, gerou 66 changes ERR registrados em `.oasdiff-err-ignore.md` (65 com **C26** — exceção do PR da fase — e 1 com **C27**, `email` do contato deixou de ser `nullable` no PATCH); as linhas saem no PR seguinte ao merge.
- **O que o oasdiff NÃO pega** (continua na revisão humana e no `api-contract`): texto de `ErrorMessages` e `code` de erro (ficam na `description`/no corpo, não no schema); guards que não mudam o `security` do documento — plano exigido (`@RequiresTier`), `RecentAuthGuard`, fail-open ↔ fail-closed (já `security` novo numa rota pública **é** pego); validação que o schema não expressa (`INEXPRESSIBLE`, §5: dígito verificador de CPF/CNPJ, `confirmation` da exclusão de conta) e a borda entre `@IsEmail`/`@IsUUID` e o `format` do schema; semântica (unidade centavos ↔ reais com o mesmo `type: integer`, ordenação, filtro vazio ↔ 404, significado de um campo); default de campo de **body** e default de query **adicionado** onde não havia (não elevados); status de erro **novo** (aceito: só é quebra se substituir um existente, e aí a remoção do antigo falha); mudança em `description`/`example`.

## Divergências em aberto

Estado do código ao fim da fase Contrato v1 (2026-11-29). As divergências 1–11 do levantamento anterior (página de transações documentada como array, entities cruas em `transactions`/`assets`, `userId` exposto, nulos de `category`/`cardId`, erros não documentados, i18n dos erros — decidido: mensagem em inglês + `code` traduzido no cliente —, `@ApiOperation` ausente, datas não estritas, 204 sem `description`) foram corrigidas pela fase. A fase de limites no schema (2026-12-25) resolveu as levantadas na spec dela: `null` aceito em campo de criação sem `nullable` no schema (C22/C28), `quantity` do item obrigatória no schema embora o servidor aceite omitir (C24) e o 500 de `POST`/`PATCH /assets` com decimal abaixo de 1e-6 (C25 → 400). Não são regras: são pontos a decidir/corrigir. Ao corrigir, remova a linha daqui; se a correção mudar o JSON, trate como quebra (§10).

| # | Onde | Divergência |
|---|---|---|
| 1 | `src/transactions/transactions.controller.ts` (`create`/`update` → `detail`) | **Aceito e documentado** (não é para "corrigir" relendo dentro da trava — `architecture.md`): `POST`/`PATCH /transactions` gravam e depois releem o detalhe fora da transação de banco: se a transação for excluída entre as duas etapas (corrida rara), a resposta é 404 `TRANSACTION_NOT_FOUND` embora a escrita tenha acontecido. O 404 está declarado no Swagger das duas rotas. Registrar se virar problema. |
| 2 | Respostas de sucesso 200/201 (ex.: `Cards_findAll`, `Transactions_create`, `Reports_*`) | `description` vazia no `openapi.json` (o `@ApiOkResponse`/`@ApiPaginatedResponse` sem `description`). Cosmético: geradores de client mostram texto vazio. (Menor.) |

## Checklist de revisão (usado pelo `api-contract`)

1. Rota: sob `/v1` (health é a única sem versão), plural/kebab-case, `me` para o próprio usuário, `:id` com `ParseUUIDPipe` ou params DTO validado, ação não-CRUD como `POST /:id/<verbo>`.
2. Método e status de sucesso conforme §3 (`@HttpCode` no DELETE/ação/logout).
3. Cada erro lançado (service, guard, pipe) tem status coerente com §4, mensagem de `ErrorMessages` (texto único → `code` derivado) e corpo do `ApiErrorFilter`; plano via `planRequiredException`; mensagens genéricas continuam genéricas.
4. Filtro por ID na query → vazio, não 404/403 (D28); ID no body → 400 genérico (D30).
5. DTO de entrada: validação + limites em todo campo, **espelhados no `@ApiProperty`/`@ApiParam`** (trava C21 verde; `nullable` só com `null` = omitir provado ou exceção registrada), sem campos proibidos, datas `@IsIsoDate()`, dinheiro `@IsMoneyCents()` com sufixo `Cents` (exceção C15), PATCH com `skipNullProperties: false` (ou exceção registrada).
6. Resposta: `*ResponseDto` + mapper; campos do DTO = campos do mapper; dinheiro inteiro em centavos (`...Cents`, `@ApiCentsProperty`); datas no formato de §6; sem `userId`/`firebaseUid`/telefone indevido; opcionais presentes com `null` e `nullable` declarado.
7. Paginação: `PaginationDto` + `@ApiPaginatedResponse(XResponseDto)` (envelope `{ data, total, page, limit }`), ou array registrado em §6.
8. Guards: Auth/Tier/`RequiresTier` coerentes com `business-rules.md` §1; `RecentAuthGuard`/`FailClosedThrottle` onde exigido.
9. Swagger: tag registrada, `ApiBearerAuth`, `summary`, sucesso com `type`, **todo** status de erro possível com `ApiErrorResponseDto` + `description` com o code (429 global é o único implícito), regras de enum na `description` da operação, status declarado = retornado, exemplos em centavos.
10. `openapi.json` regenerado (`npm run openapi:export`) e incluído no diff.
11. Compatibilidade: diff comparado com §10; dentro de `/v1` só aditivo; quebra só com aprovação e como `/v2` da rota. `npm run openapi:breaking` passa (ou a quebra aprovada tem linha datada com o ID da decisão em `.oasdiff-err-ignore.md`, e a linha sai no PR seguinte ao merge); o que o oasdiff não pega (§10) foi conferido à mão.
12. Teste: o status e o formato novos estão fixados em teste de controller e no teste de contrato (`test/contract.e2e-spec.ts`: sucesso + erro por rota nova).
13. Documento: regra nova ou exceção nova registrada aqui; divergência corrigida removida da tabela.
