# Limites de validação no schema OpenAPI — Plano de implementação

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** o `openapi.json` de entrada (body, query, path) declara exatamente os limites que a API valida, travado por teste no CI, com C22–C27 aplicados.

**Architecture:** abordagem explícita + trava (C21). Os limites são escritos nos `@ApiProperty`/`@ApiParam` existentes; um helper puro compara os metadados do class-validator e os pipes de rota com o documento de `buildOpenApiDocument` e devolve a lista de divergências; um spec Jest exige lista vazia. Nenhuma mudança de comportamento da API além de C25 (500 → 400) e C27 (`email: null`/`""` no PATCH de contato → 400).

**Tech Stack:** NestJS 10, `@nestjs/swagger` 7.4.2 (OpenAPI 3.0.0), class-validator 0.14.4, Jest, oasdiff via `scripts/openapi-breaking.sh`.

**Spec:** `docs/specs/2026-12-08-limites-no-schema.md` (decisões C21–C27). Leia antes de começar; este plano não repete o mapeamento da §4.1 nem as listas da §4.2/§4.3.

## Global Constraints

- **Não commitar** — o usuário commita entre fases. Nada de `git add/commit/stash/checkout`.
- Nunca ler, criar ou editar `.env*`. Editar arquivos **só com Edit/Write** (nada de sed/python em código; houve truncamento antes). Depois de editar, conferir `git diff --numstat`.
- Ambiente local: Postgres/Redis do fintrack em **55432/56379** (as portas padrão são de outro projeto). Antes de e2e/migration: `export DATABASE_URL='postgresql://fintrack:test%40123@127.0.0.1:55432/fintrack_db' DB_HOST=127.0.0.1 DB_PORT=55432 DB_PASSWORD='test@123' REDIS_HOST=127.0.0.1 REDIS_PORT=56379 REDIS_PASSWORD=fintrack_redis_dev`. Se `docker ps` não mostrar `fintrack_postgres`, suba com override de portas (`ports: !override`) fora do repo.
- `pattern` = exatamente `regex.source`; regex com flags é proibido em DTO de entrada.
- Decimal de ativo: `multipleOf: 0.000001` (C23), 6 casas, `MAX_ASSET_DECIMAL` de `src/common/money-limits.ts`.
- `:id` continua com `ParseUUIDPipe` (não trocar por DTO: o `code` do erro mudaria).
- Toda linha nova no `.oasdiff-err-ignore.md` segue o formato do arquivo: `- 2026-12-08 | C26 | METHOD /path <texto exato>` (C27 para a linha do e-mail de contato).
- Mensagens novas para o usuário em `common/constants/error-messages.ts` + 3 arquivos `src/i18n/translations/*/common.json` (esperado: nenhuma nesta fase).
- Antes de declarar pronto: `npm run lint:check && npm run typecheck && npm test`, `npm run test:e2e`, `npm run openapi:export` + `git diff --exit-code openapi.json` limpo depois de regenerado, `npm run openapi:breaking:test`, `npm run openapi:breaking`.

## Review Focus

1. **DTO herdado** (`UpdateCardDto`, `UpdateAssetDto`, `UpdateTransactionDto` via `PartialType(..., { skipNullProperties: false })`): o `@ApiProperty` também é herdado? Limite novo no Create precisa aparecer no componente do Update — a trava deve cobrir todos os componentes de entrada, não só os Create (Task 1, caso de fixture com `PartialType`).
2. **Query string numérica/booleana** (`page`, `limit`, `includeArchived`): o valor chega como texto e é transformado; a trava compara o **parâmetro** (não um componente) e não pode exigir `nullable` em query (Task 1).
3. **`null` em campo de criação com efeito diferente de omitir** (ex.: `items: null` no service, `installmentsCount: null` com cartão): se quebrar ou divergir, não declarar `nullable` e parar para o usuário (Task 5, teste por campo).
4. **`email: ""` no PATCH de contato**: `@IsEmail` já rejeita `""`? Provar com teste explícito, não presumir (Task 5).
5. **Valores decimais de borda em ativo**: `1e-7`, `0.0000001`, `1.1234567`, `-0`, `885.7`, `MAX_ASSET_DECIMAL` (Task 2).

---

### Task 1: Trava de limites de entrada (helper + spec)

**Files:**
- Create: `src/config/openapi-input-limits.ts`
- Create: `src/config/openapi-input-limits.spec.ts`

**Interfaces:**
- Produces:
  - `findInputLimitDivergences(app: INestApplication, doc: OpenAPIObject, controllers: Type<unknown>[]): string[]` — percorre cada handler (`ROUTE_ARGS_METADATA` + `design:paramtypes`) para `@Body`/`@Query`/`@Param`, lê `getMetadataStorage().getTargetValidationMetadatas(Dto, '', true, false)` e pipes (`ParseUUIDPipe`), compara com o componente (body) ou `operation.parameters` (query/path) segundo a §4.1 da spec. Cada divergência é uma string legível `"<Dto|METHOD /path>.<campo>: <validador> → falta/<diverge> <palavra-chave>"`.
  - `INEXPRESSIBLE: Record<string, { validator: string; reason: string }>` — chaves `'RegisterDto.document'`, `'UpdateProfileDto.document'`, `'DeleteAccountDto.confirmation'`.
  - `CLEARABLE_BY_DECISION: readonly string[]` — `['UpdateContactDto.phone', 'UpdateTransactionDto.category']`.
  - `PENDING_NULL_FINDINGS: readonly string[]` — começa vazio; Task 5 só acrescenta campo com decisão pendente do usuário.
- Consumes: `buildOpenApiDocument` e `configureApp` (já existem); a mesma lista de controllers do `swagger.config.spec.ts` (reaproveite o `beforeAll` dele ou extraia).

- [ ] **Step 1: Testes do helper com DTOs de fixture** (controller de teste declarado no próprio spec):
  - `@MaxLength(10)` sem `maxLength` → divergência contendo `maxLength`.
  - `@MaxLength(10)` com `maxLength: 10` → nenhuma; com `maxLength: 11` → divergência.
  - `maxLength: 10` no schema sem validador → divergência (sentido inverso).
  - `@Matches(/a/i)` → divergência "flags".
  - `@Matches(/^\d+$/)` com `pattern: '^\\d+$'` → nenhuma.
  - Validador desconhecido (ex.: `@IsHexColor`) fora de `INEXPRESSIBLE` → divergência; dentro → nenhuma.
  - `@Param('id', ParseUUIDPipe)` sem `format: uuid` → divergência; com `@ApiParam({ name: 'id', format: 'uuid' })` → nenhuma.
  - DTO de fixture via `PartialType` herda o limite e é verificado.
  - `@IsOptional` em body sem `nullable` → divergência; em query → nenhuma.
- [ ] **Step 2:** `npx jest src/config/openapi-input-limits.spec.ts` → FAIL (módulo não existe).
- [ ] **Step 3:** Implementar o helper e as três listas.
- [ ] **Step 4:** Rodar de novo → os testes de fixture passam.
- [ ] **Step 5: Teste real** no mesmo spec: `it('todo DTO de entrada publica os limites que valida (C21)')` com `expect(findInputLimitDivergences(app, doc, CONTROLLERS)).toEqual([])`. Rodar → **FAIL** listando as lacunas atuais (≈61 entradas, ver relatório do api-contract na spec). Guardar a lista impressa: é o checklist das Tasks 2–5. Esse teste fica vermelho até a Task 5.

### Task 2: C25 + C23 — casas decimais de ativo

**Files:**
- Create: `src/common/validators/max-decimal-places.decorator.ts` (+ `max-decimal-places.decorator.spec.ts`)
- Modify: `src/assets/dto/create-asset.dto.ts` (`averagePrice`, `currentQuantity`, `name`)
- Modify: `src/config/openapi-input-limits.ts` (mapear `maxDecimalPlaces` → `multipleOf: 10 ** -places`)
- Test: `test/contract.e2e-spec.ts` (casos de assets)

**Interfaces:**
- Produces: `MaxDecimalPlaces(places: number): PropertyDecorator` — registra validador class-validator de nome `maxDecimalPlaces` (constraint `[places]`), aceita só `number` finito, conta casas pela forma decimal sem notação exponencial (ex.: `Number.prototype.toFixed(20)` + remoção de zeros à direita, ou equivalente que trate `1e-7`), mensagem `'$property must have at most $constraint1 decimal places'`.

- [ ] **Step 1: Testes unit** do decorator: aceita `0`, `0.000001`, `885.7`, `37.42`, `MAX_ASSET_DECIMAL`; rejeita `0.0000001`, `1e-7`, `1.1234567`; rejeita `NaN`, `Infinity`, `'1.5'` (string) — nenhum caso lança.
- [ ] **Step 2: Teste e2e** em `test/contract.e2e-spec.ts`: `POST /v1/assets` com `averagePrice: 0.0000001` → 400 `VALIDATION_FAILED` (hoje 500). Rodar ambos → FAIL.
- [ ] **Step 3:** Implementar; em `CreateAssetDto` trocar `@IsNumber({ maxDecimalPlaces: 6 })` por `@IsNumber()` + `@MaxDecimalPlaces(6)` e acrescentar `multipleOf: 0.000001` no `@ApiProperty` dos dois campos; `name` ganha `minLength: 1, maxLength: 255`.
- [ ] **Step 4:** unit + e2e verdes; o `UpdateAssetDto` herda (conferir no doc gerado).

### Task 3: Limites de body e query (strings, arrays, formatos) + C24

**Files (Modify):** `src/cards/dto/create-card.dto.ts`, `src/auth/dto/register.dto.ts`, `src/users/dto/update-profile.dto.ts`, `src/contacts/dto/create-contact.dto.ts`, `src/splits/dto/create-split.dto.ts`, `src/transactions/dto/create-transaction.dto.ts` (inclui `CreateTransactionItemDto`), `src/transactions/dto/update-transaction.dto.ts` (se redeclara campos), `QueryContactsDto` (`search`), `QueryTransactionsDto` (`category`), `src/common/validators/document.validator.ts` só se precisar de `description`.
- Test: `src/config/openapi-input-limits.spec.ts` (a lista da Task 1 encolhe); `test/contract.e2e-spec.ts` (C24).

- [ ] **Step 1: Teste C24** em `test/contract.e2e-spec.ts`: `POST /v1/transactions` com `items: [{ name: 'Café', unitPriceCents: 500 }]` (sem `quantity`) → 201, item com `quantity: 1`, resposta válida contra o spec. Deve passar já hoje no runtime; falha no contrato só se o schema exigir — registre o resultado.
- [ ] **Step 2:** Aplicar, campo a campo, os limites que a Task 1 listou para estes DTOs: `minLength`/`maxLength`, `maxItems: 200` em `items`, `format: 'email'`, `format: 'uuid'` (splits: `contactId`, `transactionId`, `itemId`), `pattern: '\\S'` (via `/\S/.source`) no `name` de contato; `quantity` deixa de ser `required` (`@ApiPropertyOptional` com `default: 1`). `document`: `maxLength: 32` + `description` "CPF (11 dígitos), CNPJ (14) ou passaporte (6–20 letras/dígitos); validado no servidor".
- [ ] **Step 3:** `npx jest src/config/openapi-input-limits.spec.ts` → a lista não tem mais nenhum item destes DTOs (o teste real segue vermelho só com os itens das Tasks 4–5).

### Task 4: Path params — `:id` uuid e `month` pattern

**Files:**
- Create: `src/common/decorators/api-uuid-param.decorator.ts`
- Create: `src/common/validators/month.ts`
- Modify: os 6 controllers com `ParseUUIDPipe` (`assets`, `cards`, `contacts`, `installments`, `splits`, `transactions`) e `src/reports/dto/report-params.dto.ts`, `src/cards/dto/card-invoice-params.dto.ts` (e demais DTOs de `month` que a Task 1 listar).

**Interfaces:**
- Produces:
  - `ApiUuidParam(name = 'id'): MethodDecorator` → `ApiParam({ name, type: 'string', format: 'uuid' })`.
  - `MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/` e `MONTH_MESSAGE = 'month must be in the format YYYY-MM'` exportados de `src/common/validators/month.ts` (remover as cópias locais).

- [ ] **Step 1:** Rodar a trava e anotar os 18+ `:id` e as 6 operações de `month` ainda pendentes.
- [ ] **Step 2:** `@ApiUuidParam()` em toda rota com `@Param('id', ParseUUIDPipe)`; `month` com `@ApiProperty({ ..., pattern: MONTH_REGEX.source })`.
- [ ] **Step 3:** Trava sem itens de path. `npx jest src/config/swagger.config.spec.ts` continua verde.

### Task 5: C22 (`nullable` onde `null` = omitir) e C27 (e-mail de contato)

**Files:**
- Modify: `src/contacts/dto/update-contact.dto.ts`, `src/contacts/dto/create-contact.dto.ts`, `src/transactions/dto/create-transaction.dto.ts`, `src/invoices/dto/create-invoice-charge.dto.ts`, `src/invoices/dto/create-invoice-payment.dto.ts`, `src/splits/dto/create-split.dto.ts`
- Modify tests: `src/contacts/contacts.controller.spec.ts:155,241`, `src/contacts/contacts.service.spec.ts:222` (caso "email null limpa" sai — o DTO não deixa mais chegar), `src/common/dto/dto-limits.spec.ts:117` (título/asserções de "email null limpa")
- Test: e2e por campo onde o efeito de `null` depende do service (`test/transactions-installments.e2e-spec.ts`, `test/contacts-splits.e2e-spec.ts`, `test/invoices.e2e-spec.ts`)

- [ ] **Step 1: Testes C27** (controller spec, `ValidationPipe` real): `PATCH /v1/contacts/:id` com `{ email: null }` → 400 `VALIDATION_FAILED` e service não chamado; `{ email: '' }` → 400; `{ email: 'novo@x.com' }` → 200; `{ phone: null }` → 200 e service chamado com `{ phone: null }`; `POST /v1/contacts` com `{ name: 'Ana', email: null }` → 201. Rodar → FAIL nos dois primeiros.
- [ ] **Step 2:** `UpdateContactDto.email`: `@ValidateIf((_, v) => v !== undefined)` + `@IsEmail()` + `@MaxLength(254)`, sem `nullable`, `description` "Único por usuário (sem caixa); depois de informado só pode ser trocado (C27)". Ajustar os specs antigos listados acima. Verde.
- [ ] **Step 3: Teste por campo C22** — para cada `@IsOptional` de body na lista da Task 1 (`category`, `cardId`, `paymentMethod`, `installmentsCount`, `items` da transação; `email`/`phone` do contato; `description` do encargo; `paidOn` do pagamento; `itemId` do split): o resultado com `null` é igual ao resultado com o campo omitido (mesmo status e mesmo estado gravado). Rodar.
- [ ] **Step 4:** Campo cujo teste passa → `nullable: true` no `@ApiPropertyOptional` (com `type` explícito). Campo cujo teste falha → **não** declarar, acrescentar em `PENDING_NULL_FINDINGS` com o efeito observado e **parar a fase para perguntar ao usuário** (spec §4.3).
- [ ] **Step 5:** `npx jest src/config/openapi-input-limits.spec.ts` → **PASS** (lista vazia). Prova inversa: apagar um `maxLength` de um DTO → FAIL; desfazer.

### Task 6: Contrato publicado, oasdiff e documentação

**Files:**
- Modify: `openapi.json` (só via `npm run openapi:export`), `.oasdiff-err-ignore.md`
- Modify docs: `docs/knowledge/api-contract.md` (§5, §8, §10, C8 e tabela de divergências), `docs/knowledge/patterns.md` (§DTOs: limites espelhados, regex como constante `.source`, `@ApiUuidParam`, `MaxDecimalPlaces`, exceções "null limpa" só `phone`/`category`), `docs/knowledge/business-rules.md` §6 (contatos: e-mail não removível na edição, C27), `docs/specs/2026-11-29-frontend-mapeamento.md` (front gera validação do `openapi.json`; `multipleOfPrecision` para C23), spec da fase (status "implementada").

- [ ] **Step 1:** `npm run openapi:export`; `npm run openapi:breaking` → FAIL listando os changes.
- [ ] **Step 2:** Em `.oasdiff-err-ignore.md`, seção "Exceções ativas": uma linha por change (C26; a do e-mail de contato com C27). `npm run openapi:breaking` → PASS. Prova inversa: remover uma linha → FAIL; restaurar.
- [ ] **Step 3:** Atualizar os docs listados.
- [ ] **Step 4:** Verificação completa dos Global Constraints, mais `npm run test:e2e` e `npm run migration:check` (esperado "No changes": nenhuma entity muda).
- [ ] **Step 5:** Guardiões depois (CLAUDE.md): `api-contract`, `patterns`, `business-rules` (C27) sobre o diff; corrigir violações; reportar ao usuário as decisões tomadas sozinho. Não commitar.
