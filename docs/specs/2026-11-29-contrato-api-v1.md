# Spec — Contrato da API v1 (antes do primeiro cliente)

> Status: **implementada** (2026-11-29, plano `docs/specs/2026-11-29-contrato-api-v1-plano.md`) — decisões C1–C18 aprovadas pelo usuário em 2026-11-29 após consulta a `api-contract`, `architect` e `integration-guard` (C6 ampliada na review da Task 7: `POST`/`PATCH /transactions` devolvem o detalhe). Regras de contrato vigentes em `docs/knowledge/api-contract.md`.

## 1. Intenção

O FinTrack será um **produto público** com frontend React + Vite (PWA) e, depois, app Expo, ambos usando um **client gerado do OpenAPI** (`docs/specs/2026-11-29-frontend-mapeamento.md`). Hoje **nenhum cliente consome a API**: toda quebra de contrato é gratuita agora e cara depois (app antigo nas lojas não atualiza). Esta fase congela um contrato **v1** limpo, fiel ao Swagger e verificado automaticamente.

**Objetivos:** `/v1` com espaço para `/v2` por rota; respostas sempre por DTO + mapper; dinheiro em centavos inteiros sem ambiguidade; erro com `code` estável; Swagger completo e **provado** igual ao retorno real; `openapi.json` publicado e checado no CI; superfície de auth mínima (login no cliente via SDK Firebase).
**Fora do escopo:** frontend; endpoint novo de produto; tradução das mensagens no backend; `oasdiff breaking` no CI (fora desta fase; **ativado em 2026-12-08**: `scripts/openapi-breaking.sh`, job `contract-breaking` — `api-contract.md` §10); mudanças de regra financeira.
**Anti-objetivos:** quebrar regra de negócio ao trocar unidade (cálculo continua em centavos, como hoje); Swagger "bonito" que não bate com o retorno; duas fontes de configuração da app (main × testes).

## 2. Decisões

| # | Decisão |
|---|---|
| C1 | **Versionamento do Nest por URI**, padrão `1`: todas as rotas em `/v1/...`. `health` fica **sem versão** (`VERSION_NEUTRAL`) para os probes; `/docs` continua fora. Um `/v2` futuro é por rota/controller (`@Version('2')`). |
| C2 | **Erro com `code` estável**: corpo `{ statusCode, code, message, error }`. `code` em `UPPER_SNAKE` (ex.: `CARD_NOT_FOUND`), derivado de `ErrorMessages`; `message` continua em inglês (debug). Validação: `code: 'VALIDATION_FAILED'` + `errors: [{ field, constraint, message }]`, mantendo `message` como array. Exceções de guard/throttler/Nest sem `code` próprio recebem um code por status (`UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `TOO_MANY_REQUESTS`, `INTERNAL_ERROR`…). O front traduz pelo `code` (i18next). |
| C3 | **Dinheiro em centavos inteiros**, campos renomeados com sufixo `Cents` (`totalAmountCents`, `amountCents`, `creditLimitCents`, `assignedAmountCents`, `unitPriceCents`, totais de relatório…), em **entrada e saída**. Limites (`MAX_MONEY`) convertidos para centavos. Cálculo interno inalterado. |
| C4 | **Login no cliente via SDK Firebase** (login, refresh, Google/Apple, reset de senha). Backend **remove** `POST /auth/login`, `/auth/forgot-password`, `/auth/reset-password` (e o cliente REST do Firebase que só eles usam). Mantém `POST /auth/register` (checa documento antes de criar a conta), `POST /auth/logout`, `GET/PATCH/DELETE /users/me`. |
| C5 | `userId` **fora de todas as respostas**. |
| C6 | `GET /transactions/:id` → `TransactionDetailResponseDto` (com `items`, `installments` e `splits` tipados); `GET /transactions` → resumo sem eles. **`POST` e `PATCH /transactions` também devolvem o detalhe** (decisão do usuário, 2026-11-29, review da Task 7): o cliente recebe parcelas geradas e ids dos itens sem um GET extra. |
| C7 | **Envelope único de paginação** `{ data, total, page, limit }` (`PaginatedResponseDto<T>` genérico no Swagger) para listas que podem crescer sem limite: transações, parcelas, ativos, contatos, splits. Cartões e faturas ficam array. |
| C8 | Campos opcionais da resposta **sempre presentes**, `null` quando vazios (`@ApiProperty({ nullable: true })`), garantido por teste de mapper. |
| C9 | Datas de query e body sempre `YYYY-MM-DD` estrito (`@Matches` + `@IsDateString({ strict: true })`); mês `YYYY-MM`. |
| C10 | **CORS**: `CORS_ORIGINS` (lista por vírgula, sem `*`, `https://` em produção; obrigatória em produção — boot falha sem ela), `credentials: false`, headers/métodos explícitos. `CORS_ORIGIN` aceito como alias legado. |
| C11 | **`openapi.json` versionado** no repo, gerado por script **sem conectar** em Postgres/Redis/Firebase; CI falha se divergir; `operationId` estável (`Controller_method`), `@ApiOperation` e `enumName` em tudo. |
| C12 | **Teste de contrato**: e2e valida as respostas reais contra o schema do `openapi.json`. |
| C13 | **Política**: dentro de `/v1` só mudanças aditivas (§10 do api-contract); quebra → `/v2` da rota, v1 `deprecated`. |
| C14 | **`configureApp(app)`** único (versionamento, pipes, filtros, CORS/helmet conforme o caso) usado por `main.ts`, e2e e script do OpenAPI. |
| C15 | **Ativos — exceção ao C3**: `averagePrice` continua **em reais, `number` com até 6 casas** (cripto/frações; centavos perderiam precisão), registrado como exceção no `api-contract.md`. `currentQuantity` (não é dinheiro) é `number` decimal com até 6 casas. Ambos saem como `number` (não string) pelo mapper. |
| C16 | **Erro com dados**: corpo ganha `details` **opcional** (objeto); `PLAN_REQUIRED` → `{ code: 'PLAN_REQUIRED', details: { requiredPlan } }`. Chaves novas em `details` são aditivas. |
| C17 | **Cadastro**: `POST /auth/register` continua como está (e-mail + senha + documento; checa o documento antes de criar a conta no Firebase; o front faz login pelo SDK depois). Conta Google/Apple nasce pelo `findOrCreate` sem documento; o titular informa depois via `PATCH /users/me` (já valida unicidade). |
| C18 | **Ambientes** (exigência do usuário, 2026-11-29): tudo funciona em `development`, `staging`, `homologation` e `production`. Nova variável **`APP_ENV`** (esses 4 valores; padrão `development`) separada de `NODE_ENV` (modo do Node: `development`/`test`/`production` — a imagem Docker usa `production` em todo ambiente implantado). "Implantado" = `staging`, `homologation`, `production`: segurança de produção (DB SSL por padrão, senha do banco obrigatória, `CORS_ORIGINS` obrigatória e só `https://`, CSP `upgrade-insecure-requests`). Swagger **ligado** em development/staging/homologation e **desligado** em production (salvo `SWAGGER_ENABLED=true`). `NODE_ENV=production` sem `APP_ENV` → boot falha (evita staging rodando sem saber que é staging). `/v1`, formato de erro e contrato são idênticos em todos. *(Desenho do controller; o usuário fixou só os 4 ambientes.)* |
| C19 | *(2026-12-08, fase de pendências técnicas)* **Renomear componente de schema ou `enumName` do OpenAPI é quebra** (quebra os imports de tipo do client gerado): entra no C13 e o check `api-schema-removed` do oasdiff é elevado a erro (`api-contract.md` §10). |
| C20 | *(2026-12-08)* `displayName` na entrada (`POST /auth/register` e `PATCH /users/me`): omitido = sem nome (`''`); `null` explícito → 400 `VALIDATION_FAILED` (antes, no register, o `null` ia cru ao Firebase e virava 503). Coluna `users.display_name` passa a `NOT NULL DEFAULT ''` (backfill `NULL → ''`); o `UserMapper` mantém `?? ''` só por perfil em cache antigo. |

**Chamadas do builder (decididas sem o usuário):** export do OpenAPI sem conectar (mecanismo provado por teste no plano); biblioteca do teste de contrato; `CORS_ORIGINS` em dev com `http://localhost:5173` e `:3000`; `code` derivado da chave de `ErrorMessages` (ex.: `NOT_FOUND.CARD` → `CARD_NOT_FOUND`); `GET /splits` continua exigindo `transactionId`.

Também entram as divergências 1–11 de `api-contract.md` (as que não forem cobertas pelas decisões acima: Swagger da página de transações, entities cruas → mappers em `transactions`/`assets`, nulos de `category`/`cardId`, `@Api*Response` de erro em `reports`/`cards`/`card-invoices`/`assets` e o 409 de `DELETE /transactions/:id`, health documentado, `description` nos 204).

## 3. Abordagens consideradas

| Abordagem | Trade-off | Decisão |
|---|---|---|
| **A. Uma fase, em ordem: fundação (configureApp, /v1, erro com code, CORS, export OpenAPI) → módulo a módulo (DTO+mapper+centavos+Swagger) → auth → teste de contrato e CI** | Cada módulo fica coerente de uma vez; o teste de contrato no fim prova tudo | **Escolhida** |
| B. Por tipo de mudança (primeiro todos os centavos, depois todos os mappers, depois Swagger) | Passa várias vezes pelos mesmos arquivos; estados intermediários incoerentes | Descartada |
| C. Manter rotas sem versão e só corrigir divergências | Barato agora, mas app nas lojas não convive com quebra futura | Descartada pelo usuário (C1) |

## 4. Desenho

- **Fundação (`src/app.setup.ts`)**: `configureApp(app)` aplica `enableVersioning({ type: URI, defaultVersion: '1' })`, o `ValidationPipe` global (com `exceptionFactory` do C2), o filtro global de formato de erro (C2, junto com `DeletedUserFilter`) e, quando for o servidor, helmet + CORS (C10). `main.ts`, e2e e o script do OpenAPI chamam a mesma função.
- **Erro (C2)**: `ErrorMessages` passa a ter um `code` por mensagem (ex.: mapa `ErrorCodes` ou estrutura `{ code, message }`) sem mudar os textos; um filtro global monta o corpo. `isFailClosedRoute`/`@FailClosedThrottle` não mudam (leem metadata, não a URL).
- **Dinheiro (C3)**: helpers em `src/common/money.ts` para entrada/saída em centavos; DTOs de entrada recebem inteiros (`@IsInt`, `@Min`, `@Max(MAX_MONEY_CENTS)`); mappers convertem decimal do banco → centavos.
- **Mappers (C5–C8)**: `XMapper.toDto` puro por módulo (padrão de `user.mapper.ts`), nunca entity crua no controller.
- **OpenAPI (C11–C12)**: `buildOpenApiDocument(app)` extraído de `setupSwagger`; script `npm run openapi:export` cria a app sem conectar (preview/overrides — a definir no plano, provado por teste) e grava `openapi.json` com chaves estáveis; CI: export + `git diff --exit-code openapi.json`. Teste de contrato valida respostas dos e2e contra o documento.
- **Auth (C4)**: remover as 3 rotas, DTOs, `FirebaseAuthService` (REST) se ficar sem uso, mensagens e i18n órfãos, linhas da matriz de integrações.

## 5. Testes essenciais

- Unit: `configureApp` (versão, pipe, filtro); filtro de erro (code por mensagem, validação com `errors[]`, exceções sem code → code por status); cada mapper (centavos, nulos presentes, sem `userId`); `parseCorsOrigins`.
- E2e: rotas respondem só em `/v1/...` (sem prefixo → 404), health sem versão, throttler fail-closed em `/v1/auth/*` e `DELETE /v1/users/me`; teste de contrato (C12) cobrindo ao menos uma rota de cada controller.
- CI: export do OpenAPI sem serviços e diff limpo.

## 6. Documentos a atualizar

`api-contract.md` (§1, §3, §4 formato de erro, §6 respostas/centavos, §10 política v1/v2, remover divergências corrigidas), `architecture.md` (configureApp, versionamento, mappers, pipeline OpenAPI), `integrations.md` (CORS, remoção do Firebase REST, OpenAPI no CI), `patterns.md` (dinheiro em centavos na API, mapper obrigatório, code de erro), `business-rules.md` se algum texto citar valores em reais na API, `.env.example`/`validate-env.sh` (`CORS_ORIGINS`), spec do frontend (§ auth e dinheiro já alinhados).
