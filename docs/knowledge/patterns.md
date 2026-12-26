# Padrões de código — FinTrack OS

Como escrever código neste repositório. Guardião: subagente `patterns`. Na dúvida, copie o padrão de `src/cards/` (CRUD) e de `src/transactions/` (regra de negócio mais rica).

## Estrutura de módulo

```
src/<dominio>/
  entities/<singular>.entity.ts
  dto/create-<singular>.dto.ts  update-<singular>.dto.ts  <singular>-response.dto.ts  query-<plural>.dto.ts
  <dominio>.service.ts  <dominio>.service.spec.ts
  <dominio>.controller.ts  (+ .spec.ts quando houver lógica além de delegar)
  <dominio>.module.ts
```
Para criar um módulo novo, use a skill `/new-module`.
- Filtros globais em `src/common/filters/` (ou `src/common/errors/`), registrados **só** em `configureApp` (`src/app.setup.ts`, `app.useGlobalFilters(...)`) — nunca como `APP_FILTER`: `main.ts`, e2e e o export do OpenAPI montam a app por ela (ex.: `DeletedUserFilter`).
- Operação assíncrona garantida do domínio em `src/<dominio>/<nome>/` com `<nome>.constants.ts` (fila, payload, `jobId`), `<nome>.queue.ts` (producer) e `<nome>.processor.ts` (worker) — ex.: `src/users/account-purge/`.

## Entities

- Tabela no plural, em snake_case; propriedades em camelCase com `name: 'snake_case'`; todas com `!`.
- Índices e FKs **com nome explícito**: `@Index('IDX_<tabela>_<coluna>')`, `@Index('UQ_<tabela>_<coluna>', { unique: true })`, `foreignKeyConstraintName: 'FK_<tabela>_<ref>'`. **Toda FK para `users` se chama `FK_<tabela>_user`**: o `DeletedUserFilter` (D39) converte 23503 em 401 casando `/^FK_[a-z_]+_user$/` — outro nome faria a escrita de uma sessão residual virar 500. Teste `test/account-deletion.e2e-spec.ts` cobre.
- `createdAt`/`updatedAt` como `timestamptz`; datas de calendário como `type: 'date'`.
- Dinheiro: `decimal(12,2)` (`precision: 12, scale: 2`). Quantidade de ativo: `decimal(14,6)`.
- Enums exportados no arquivo da entity, com valores em snake_case minúsculo. Enum usado por regra pura (calculadora, `*-state.ts`) fica num **arquivo folha** `<nome>.enum.ts`, reexportado pela entity (ex.: `src/installments/installment-status.enum.ts`): regra pura não importa entity.
- CHECK sempre com nome explícito: `@Check('CHK_<tabela>_<regra>', '<expressão>')` (o TypeORM compara CHECK pelo nome). Em migration que adiciona CHECK sobre dado existente, crie o CHECK **depois** do backfill.
- Enum: não declare `enumName` quando ele for igual ao padrão do TypeORM (`<tabela>_<coluna>_enum`) — senão o `migration:check` acusa diferença falsa.
- Backfill de migration que depende de "hoje" usa `(now() AT TIME ZONE 'America/Sao_Paulo')::date` (padrão de `APP_TIMEZONE`; migration não lê `ConfigService`) e documenta isso no JSDoc da migration. Deploy com `APP_TIMEZONE` diferente do padrão precisa revisar esses backfills.
- Tabela com `user_id` que referencia recurso de usuário (ex.: cartão): FK **composta** `(ref_id, user_id) → <tabela>(id, user_id)` — na entity, `@JoinColumn([{ name: 'card_id', referencedColumnName: 'id', foreignKeyConstraintName: 'FK_<tabela>_card' }, { name: 'user_id', referencedColumnName: 'userId' }])` (o TypeORM lê o nome só da 1ª coluna) e a tabela-alvo com `@Unique('UQ_<alvo>_id_user', ['id', 'userId'])`. Como `user_id` é compartilhada pelas relações `user` e `card`, grave **só as colunas escalares** (`cardId`/`userId`) ou SQL parametrizado — nunca atribua os objetos `card:`/`user:` num `save`.
- ⚠️ O TypeORM compara FK **só pelo nome**: mudar as colunas de uma FK mantendo o nome não gera diff — `migration:generate` diz "No changes" e `migration:check` passa **sem** a migration. Escreva-a à mão (`migration:create`), confira `pg_get_constraintdef` no Postgres e cubra com e2e que viole a constraint.
- Mudou a entity? Gere migration com `/create-migration` e rode `npm run migration:check`.
- Migration que altera tabela quente (`users`, `transactions`, `credit_cards`) começa com `SET LOCAL lock_timeout = '5s'` em `up()` e `down()`; coluna que vira `NOT NULL` leva backfill à mão (`SET DEFAULT` → `UPDATE ... WHERE col IS NULL` → `SET NOT NULL`; o `migration:generate` não gera o `UPDATE`). Regras e limites em architecture.md › Dados; exemplo: `1796776404016-MakeUserDisplayNameNotNull.ts`.

## DTOs

- `class-validator` em **todo** campo, mais `@ApiProperty`/`@ApiPropertyOptional` com `example`.
- Limites obrigatórios: `@MaxLength(255)` em textos livres, `@MaxLength(254)` em e-mail, `@ArrayMaxSize` em arrays, `@Min`/`@Max` em números.
- **Limite espelhado no schema (C21)**: todo limite/formato do validador aparece, com o mesmo valor, no `@ApiProperty`/`@ApiPropertyOptional`/`@ApiParam` do campo (`maxLength`, `minLength`, `minimum`, `maximum`, `maxItems`, `pattern`, `format: 'uuid' | 'email' | 'date'`, `multipleOf`, `nullable`) — mapeamento completo em `api-contract.md` §5. A trava `src/config/openapi-input-limits.spec.ts` falha nos dois sentidos (validador sem palavra-chave ou palavra-chave sem validador). Validador novo, fora do mapeamento, faz a trava falhar: estenda o mapeamento em `src/config/openapi-input-limits.ts` (e em `api-contract.md` §5) ou, se o OpenAPI 3.0 não consegue expressá-lo, registre em `INEXPRESSIBLE` com motivo e ponha a regra na `description` do campo. Controller novo entra em `src/config/api-controllers.ts`.
- **Regex**: constante exportada **sem flags**, publicada como `pattern: REGEX.source` (nunca o regex reescrito à mão): `MONTH_REGEX`/`MONTH_MESSAGE` (`src/common/validators/month.ts`), `NON_BLANK_REGEX` (`src/common/validators/non-blank.ts`).
- **`:id` de rota**: `@Param('id', ParseUUIDPipe)` + `@ApiUuidParam()` no handler (`src/common/decorators/api-uuid-param.decorator.ts`, `format: uuid`). Não troque o pipe por DTO (o `code` do erro mudaria).
- **`@IsOptional` em body = `nullable: true`** no schema, e só quando `null` tem o mesmo efeito de omitir — provado por teste (`test/nullable-null-vs-omit.e2e-spec.ts`). Se `null` faz outra coisa, não declare `nullable`, ponha o campo em `PENDING_NULL_FINDINGS` e leve ao usuário. Campo com default (`quantity = 1`) fica fora de `required`.
- **Dinheiro de entrada**: campo `xxxCents` com `@IsMoneyCents()` (`src/common/validators/is-money-cents.decorator.ts`: `@IsInt` + `@Min(1)` + `@Max(MAX_MONEY_CENTS)`; `{ min: 0 }` onde zero é legítimo). Coloque o seu `@ApiProperty`/`@ApiPropertyOptional` **acima** dele (o decorator define description/example padrão). Única exceção: preço médio/quantidade de ativo (`@IsNumber()` + `@MaxDecimalPlaces(6)` + `@Max(MAX_ASSET_DECIMAL)`, em reais — C15; `multipleOf: 0.000001` no `@ApiProperty` — C23). Use `@MaxDecimalPlaces` (`src/common/validators/max-decimal-places.decorator.ts`), **nunca** `@IsNumber({ maxDecimalPlaces })`: o do class-validator lança `TypeError` em número < 1e-6 (notação exponencial) e vira 500 (C25). Veja "Dinheiro na fronteira HTTP".
- Datas de entrada: `@IsIsoDate()` (`src/common/validators/is-iso-date.decorator.ts`: `YYYY-MM-DD` estrito, mensagem `'$property must be in YYYY-MM-DD format'`, `format: date` no Swagger; `@ApiProperty` acima dele); **não** converta com `new Date(str)` (veja Datas). Mês: `@Matches(MONTH_REGEX, { message: MONTH_MESSAGE })` + `pattern: MONTH_REGEX.source`.
- Enum: `@ApiProperty({ enum: X, enumName: 'X' })` + `@IsEnum(X)`. `enumName` vira `$ref` e o Swagger **descarta a `description`** da propriedade: regra sobre valores do enum (status derivado, `null` = legado) vai numa constante exportada do DTO e entra na `description` do `@ApiOperation` das rotas que devolvem o campo (ex.: `LEDGER_INSTALLMENT_STATUS_RULE`, `INVOICE_STATUS_RULE`), com teste no spec do controller.
- Update: `PartialType(OmitType(Create, [campos imutáveis]), { skipNullProperties: false })`. Com `skipNullProperties: false`, só `undefined` é "não enviado": `null` explícito passa pela validação e vira **400** (sem isso, `null` pula os validadores e estoura como 500 no NOT NULL do banco ou na conversão de centavos). Exceções registradas (coluna anulável em que `null` **limpa** o campo, com teste; lista `CLEARABLE_BY_DECISION` da trava) — **só duas**: `phone` de `UpdateContactDto` (usa `PartialType` padrão e redeclara o `name`, NOT NULL, com `@ValidateIf` para `null` → 400; `phone` é redeclarado com os mesmos validadores e `@ApiPropertyOptional({ type: String, nullable: true })` para o Swagger dizer que `null` é aceito) e `category` de `UpdateTransactionDto` (omitida do `PartialType` e redeclarada com `@IsOptional`, `nullable: true`). Campo que precisa rejeitar `null` mesmo herdando `@IsOptional` (ex.: `paymentMethod` de transação; `email` de contato, não removível na edição — C27) é redeclarado com `@ValidateIf((_, v) => v !== undefined)`, sem `nullable` no `@ApiPropertyOptional`.
- **`nullable` com tipo TS `X | null`**: declare `type` explícito no `@ApiProperty` (`type: String`, `type: 'integer'`, `type: [ItemDto]`) — com união o `design:type` vira `Object` e o schema perde o tipo.
- **`@ValidateIf` em DTO de entrada** só com condição sobre o próprio valor (`(_, v) => v !== undefined`); a trava C21 deduz required/nullable avaliando a condição isolada (condição cross-field não é suportada).
- Também em DTO de criação: campo opcional cuja coluna é `NOT NULL` (ex.: `displayName` do `RegisterDto`, C20) usa `@ValidateIf((_, v) => v !== undefined)` em vez de `@IsOptional` — omitido = valor padrão, `null` explícito = 400 `VALIDATION_FAILED`.
- **Nunca** aceite `userId`, `plan`, `role`, `firebaseUid` em DTO de entrada.
- Query DTO de listagem estende `PaginationDto` (`page`, `limit` ≤ 100).

## Services

- Todo método público de domínio recebe `userId` (e `userPlan` quando a regra depende do plano).
- Padrão de posse:
  ```ts
  async findOne(id: string, userId: string) {
    const x = await this.repo.findOne({ where: { id } });
    if (!x) throw new NotFoundException(ErrorMessages.NOT_FOUND.X);
    if (x.userId !== userId) throw new ForbiddenException(ErrorMessages.ACCESS_DENIED);
    return x;
  }
  ```
  `update` e `remove` reaproveitam `findOne`. Entidades sem `user_id` direto (parcelas, splits) usam `innerJoin` até a tabela dona com `t.user_id = :userId` e respondem 404.
- IDs de relação vindos do body são validados **contra o usuário** (ex.: `cardsService.findOne(cardId, userId)`).
- Exceções do Nest com mensagens de `ErrorMessages`:
  - `BadRequest` (400): entrada inválida ou referência inválida;
  - `Forbidden` (403): recurso de outro usuário ou plano insuficiente;
  - `NotFound` (404);
  - `Conflict` (409): estado impede a operação, por exemplo remover algo referenciado;
  - `UnprocessableEntity` (422): regra de negócio violada (somas que não batem, parcela coberta em fatura fechada);
  - `ServiceUnavailable` (503): dependência fora.
- Nada de string solta em mensagem de erro: adicione em `src/common/constants/error-messages.ts` com texto **único** (`error-codes.spec.ts` trava). O `code` do corpo é **derivado da chave** pelo `ApiErrorFilter` (`errorCodeForMessage`): chave simples → ela mesma (`CONCURRENT_UPDATE`); aninhada `NOT_FOUND.CARD` → `CARD_NOT_FOUND`. Então: nome da chave = `code` público (renomear a chave ou mudar o texto quebra o contrato — `api-contract.md` §4/§10); nunca monte o corpo de erro à mão nem lance `HttpException` com texto fora de `ErrorMessages` (cairia no code genérico do status). Plano insuficiente: `throw planRequiredException(plan)` (`src/common/errors/error-codes.ts`), que leva `code: 'PLAN_REQUIRED'` e `details: { requiredPlan }` — **nunca** `new ForbiddenException(ErrorMessages.PLAN_REQUIRED(...))`. Dado extra para o cliente vai em `details` (objeto; chave nova é aditiva).

### Violações do banco, IDs do body e concorrência
- Erro do Postgres → exceção HTTP com `isUniqueViolation(err, 'UQ_...')` / `isForeignKeyViolation(err, 'FK_...')` (`src/common/db-errors.ts`), **sempre com o nome da constraint**. Faça a checagem prévia (resposta amigável) **e** capture a violação no `save` (corrida).
- ID de relação vindo do **body** (não da URL) inexistente ou de outro usuário → **400 com mensagem genérica única** (ex.: `SPLIT_INVALID_CONTACT`), para não virar oráculo de IDs. 404/403 ficam para o recurso da rota.
  - Quando o ID do body passa por um helper que já checa posse com trava (`CardsService.lockOwned`, `TransactionsService.runLocked`), passe `{ onNotOwned: () => new BadRequestException(ErrorMessages.X_INVALID_Y) }`: o `SELECT ... FOR UPDATE` filtra por `id` **e** `user_id` (linha alheia nunca é travada — sem canal de tempo) e só a checagem de posse vira 400; erros do trabalho passam intactos. A posse vem antes de qualquer regra que revele o estado da referência (alheio + arquivado → 400, nunca 422 `CARD_ARCHIVED`). Teste inexistente **e** alheio com a mesma resposta (D30).
- ID usado como **filtro de listagem na query string** (`?cardId=`, `?contactId=`, `?transactionId=`) → **só entra no `WHERE`** junto do `user_id` (e de `user_id` em todo join): inexistente ou de outro usuário → **resultado vazio** (lista vazia, totais zerados), nunca 404/403 e sem `findOne` prévio — a resposta é a mesma nos dois casos, então não revela existência (business-rules §1, D28). e2e cobre id alheio **e** inexistente.
- Regra "ler, checar e gravar" que outra requisição pode violar no meio → dentro de `runLocked` (ou trava equivalente na linha pai), com e2e de concorrência (`Promise.allSettled`) — padrão em `test/concurrency.e2e-spec.ts`. Prove o teste removendo a trava: ele precisa falhar.

- Escrita que depende do estado do **cartão** (pagamento/encargo, arquivar/reativar, mudar dias): transação → `CardsService.lockOwned(em, id, userId, opts?)` (`FOR UPDATE` + 404/403; com `{ onNotOwned }`, ID do body: trava filtrando por `user_id` e lança o erro custom — D30) → serviço de domínio que recebe `(em, entidadeTravada, ...)` e **não** revalida posse; as leituras da regra usam o mesmo `em`. Ordem global de travas: cartão → transação. Envolva a transação em `mapTransactionConflict` (`db-errors.ts`): deadlock/serialização (40P01/40001) → 409 `CONCURRENT_UPDATE`.

### Leitura agregada (relatórios)
- Regras puras em `<nome>.calculator.ts` (sem I/O, `today` por parâmetro, decimais `string | number` somados em centavos) com spec próprio.
- O service só monta queries com `user_id` em **todo** join e formata `date` no SQL com `to_char(..., 'YYYY-MM-DD')` (em `getRawMany` o driver devolve `Date`). "Hoje" vem do provider `Clock`.
- **Um único "hoje" por requisição**: o service lê `clock.today()` **uma vez** e repassa o mesmo valor a tudo o que depende da data — calculadoras e `InvoiceLedgerQuery.loadLedgers(userId, { today })` / `loadLedger(userId, cardId, em, today)` (sem `today`, a query lê o `Clock` por conta própria). Evita razão e regra divergindo na virada do dia.
- **Snapshot de leitura**: visão que combina o razão (`InvoiceLedgerQuery`) com linhas descritivas/agregadas (fatura, resumo, "quem me deve", `GET /installments`) lê tudo numa transação `REPEATABLE READ` (`dataSource.transaction('REPEATABLE READ', em => ...)` ou `repo.manager.transaction(...)`; também `GET /installments/:id`) e passa o mesmo `em` ao razão — razão e linhas enxergam o mesmo estado mesmo com pagamento/compra concorrente.
- **Status derivado filtrado no SQL**: quando a listagem filtra/pagina por um status que só o razão conhece (`GET /installments?status=`), não materialize a lista no service. Reduza o razão a parâmetros (por cartão, o **limiar FIFO** da última parcela totalmente coberta — as cobertas de valor > 0 são prefixo da ordem; parcela de valor zero é `paid` em qualquer posição e é tratada à parte no `CASE` (`WHEN i.amount = 0`) — e os meses de fatura vencidos; `listingCoverage`), derive o status num `CASE` no SQL comparando tuplas com tipos nativos (`date`, `timestamptz`, `uuid`, `int`) e faça `count`/`LIMIT`/`OFFSET` no banco. O e2e compara o status do SQL com o da calculadora.
- e2e obrigatório contra o banco real (somas, limites de mês, isolamento).

### Projeções e mappers
- **Mapper obrigatório**: toda resposta é montada por `src/<dominio>/<singular>.mapper.ts` (`XMapper.toDto`, estático e puro — padrão `user.mapper.ts`/`card.mapper.ts`), chamado pelo controller ou pelo service; nunca devolva entity. O mapper escolhe campo a campo (sem spread da entity), converte dinheiro com `toCents` (`toApiCents` se o valor for anulável), preenche opcional com `null` (nunca `undefined`) e não expõe `userId`. Spec do mapper (`*.mapper.spec.ts`): centavos exatos, nulos presentes, chaves = chaves do DTO, sem `userId`.
- Contato embutido em outro recurso: `ContactMapper.toSummary` (id, nome, e-mail — sem telefone nem `userId`).

## Dinheiro e datas

- Some e compare **em centavos**: `toCents`/`sumCents` (`src/common/money.ts`). Nunca `a + b === c` com floats nem `Number(decimal)` sem arredondar.
- Divisão de valores: em centavos inteiros, com o resto na última parte — use `splitCents(totalCents, partes)` (`src/common/money.ts`), a mesma função da calculadora de parcelas e da edição só de valor (D26).
- **Dinheiro na fronteira HTTP (C3)**: a API fala **centavos inteiros** com sufixo `Cents`; banco (`decimal(12,2)`) e cálculo não mudam.
  - Entrada: DTO com `@IsMoneyCents()`; o service converte para a coluna (a entity tipa `decimal` como `number`) com **`centsToDecimalNumber(cents)`** (`1250` → `12.5`; é `Number(fromApiCents(cents))`, exato, e lança `RangeError` se não for inteiro seguro) — helper único: nunca `cents / 100` nem wrapper local por módulo. O mesmo helper serve para montar linha decimal de calculadora a partir de centavos (ex.: encargo do razão no resumo mensal).
  - Saída: mapper com `toCents(decimal)` (`'0.29'` → 29) — ou `toApiCents(decimal)` quando o valor pode ser `null` (`null` → `null`) — e o DTO com `@ApiCentsProperty(example, description?)` (`type: integer` no OpenAPI). Contadores (nº de parcelas, dias, `quantity`, paginação) também `type: 'integer'`.
  - Exceção única: ativo (C15) — `averagePrice` em reais e `currentQuantity`, ambos `number` até 6 casas via `toApiDecimal(value, 6)`; nunca string.
  - Nunca há campo de dinheiro em reais fora dessa exceção (os specs de controller conferem no OpenAPI).
- Data de calendário entra como string `YYYY-MM-DD` e é tratada como `{ year, month, day }`. Para persistir em coluna `date`, use `new Date(y, m, d)` (meia-noite local, critério do TypeORM). Coluna `date` lida do banco chega como string.
- "Hoje" é recebido por parâmetro em lógica pura e, nos services, vem do `Clock` (`ClockModule` global), que calcula a data de calendário no fuso `APP_TIMEZONE` (padrão `America/Sao_Paulo`), independente do `TZ` do processo. **Nunca** obtenha a data de calendário com `new Date().getDate()`/`toISOString()`; não chame `new Date()` escondido dentro de regras.
- Testes: unitários usam `{ provide: Clock, useValue: { today: () => 'YYYY-MM-DD' } }`; e2e que montam módulos com `Clock` importam `ClockModule` e usam `overrideProvider(Clock)`; para testar o próprio fuso, `new Clock('Asia/Tokyo')` + fake timers.

## Controllers

```ts
@ApiTags('x') @ApiBearerAuth('firebase-jwt')
@ApiUnauthorizedResponse({ type: ERR, description: 'MISSING_TOKEN / INVALID_TOKEN' })
@ApiServiceUnavailableResponse({ type: ERR, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })
@UseGuards(AuthGuard, TierGuard) @RequiresTier(Plan.X)
@Controller('x')
```
- `@CurrentUser() user: User`, passando `user.id` (e `user.plan` quando necessário); `@Param('id', ParseUUIDPipe)`.
- Resposta tipada (`*ResponseDto`, **sempre** via mapper) e decorators `@ApiOperation({ summary })` + `@ApiOkResponse`/`@ApiCreatedResponse`/`@ApiNoContentResponse({ description })`/`@ApiPaginatedResponse(XResponseDto)` (listas paginadas). Cada status de erro possível com `@Api*Response({ type: ApiErrorResponseDto, description: '<CODE>: quando' })`; 401 e 503 `AUTH_PROVIDER_UNAVAILABLE` na classe (`@ApiUnauthorizedResponse` + `@ApiServiceUnavailableResponse({ type: ApiErrorResponseDto, description: AUTH_PROVIDER_UNAVAILABLE_DESCRIPTION })`). Detalhes em `api-contract.md` §8.
- Rotas sobem em `/v1` automaticamente (`configureApp`); não escreva `v1` no `@Controller`. Só `health` declara `version: VERSION_NEUTRAL`.
- Mudou rota/DTO/decorator → `npm run openapi:export` e inclua o `openapi.json` no diff (o CI falha se divergir); depois `npm run openapi:breaking` (quebra de contrato contra `origin/main`, C13 — `api-contract.md` §10; o job `contract-breaking` do CI repete).
- `DELETE` → `@HttpCode(HttpStatus.NO_CONTENT)`.
- Rota cujo status depende do resultado (ex.: `DELETE /users/me` → 204 concluída / 202 em andamento): `@Res({ passthrough: true }) res` + `res.status(...)`, e **cada** status declarado com seu `@Api*Response`.
- Rota que não pode rodar sem rate limit (ação destrutiva/sensível fora de `/auth`): `@FailClosedThrottle()` (Redis fora → 503).
- Rotas com vários parâmetros de caminho (ex.: `/cards/:cardId/invoices/:month/payments/:id`): `@Param() params: XParamsDto` com `@IsUUID`/`@Matches` em cada campo. Remoção de sub-recurso filtra por todos os segmentos (`id`, dono, pai, mês) e responde 404 se `affected = 0`.
- Exceção registrada: `GET /cards` (`QueryCardsDto`, só `includeArchived`) não estende `PaginationDto` — nunca foi paginado e paginar mudaria o contrato.

## Cache, logs e config

- Chaves de cache via `CacheKeys`, TTL via `CacheTTL`; invalidar após escrita.
- `private readonly logger = new Logger(Classe.name)`; logue **IDs**, nunca nome, e-mail, telefone, documento, descrição de compra ou token.
- Erro de SDK (Firebase, BullMQ/ioredis, Postgres) **nunca** é logado nem relançado com `err.message` (pode ecoar e-mail, documento, host/porta): use `errorTag(err)` (`src/common/error-tag.ts` — `code` ou `name`). Job BullMQ cuja falha fica retida no Redis relança erro sanitizado (`new Error(errorTag(err))`).
  - O `ApiErrorFilter` (500 não-HTTP) loga `errorTag(exception)` + só os frames `at ...` da stack (sem a 1ª linha `Name: message`) — nunca a mensagem; teste em `api-error.filter.spec.ts` (e-mail na mensagem não aparece no log). Mesmo critério no `/health` (`redis.health.ts`).
- **Shutdown**: todo cliente de conexão criado à mão numa factory (Redis do cache, ioredis do throttler, clientes novos) é fechado num `OnApplicationShutdown` do provider que o criou, que **nunca lança nem trava**: cliente pronto → `quit()` **com teto de tempo** (ex.: `CACHE_QUIT_TIMEOUT_MS`) e `disconnect()` se falhar/estourar; cliente aberto mas não pronto (Redis fora, reconectando) → `disconnect()` direto (o `quit()` do node-redis 4.7 nunca termina nesse estado); log só com `errorTag`. Teste com cliente aberto-e-não-pronto (real numa porta fechada ou fake cujo `quit()` nunca termina). `configureApp(app, { server: true })` liga `enableShutdownHooks()` (SIGTERM → `app.close()`); e2e/export usam só `app.close()` e não mexem nos clientes internos (`test/app-shutdown.e2e-spec.ts` prova que fecham).
- Env só via `ConfigService` ou `src/config/*`.

## Testes

- Unitário ao lado do código (`*.spec.ts`), repositórios mockados com `getRepositoryToken(Entity)`; padrão em `src/cards/cards.service.spec.ts`.
- Obrigatório por service: caminho feliz checando **o que foi passado ao repositório**, 404, 403 com `OTHER_USER_ID` e cada regra de negócio com seus limites (ex.: soma exata passa, soma +1 centavo falha).
- Valores decimais nos mocks como **string** (`'200.00'`), como o Postgres devolve.
- Datas: strings `YYYY-MM-DD`; para "hoje", use `jest.useFakeTimers().setSystemTime(...)`.
- Escrita multi-tabela ou query complexa (agregações, joins): **e2e contra o Postgres real** em `test/*.e2e-spec.ts`, criando o próprio usuário e limpando no final (padrão em `test/transactions-installments.e2e-spec.ts`).
- Rota nova ou resposta alterada: acrescente chamadas (sucesso + erro) em `test/contract.e2e-spec.ts`, validadas com `expectResponseToMatchSpec` contra o `openapi.json` (api-contract.md §8).
- TDD: escreva o teste que falha antes da implementação.
- Teste de script shell: `test/<nome>.test.sh`, rodado por `npm run <nome>:test`; fixtures que não são Jest ficam em `test/fixtures/<ferramenta>/` (ex.: specs OpenAPI do `openapi-breaking`).
- Timer em teste (`setTimeout` em `Promise.race`, espera com prazo) é sempre cancelado no fim (`.finally(() => clearTimeout(t))`): timer pendurado segura o worker do Jest e gera "worker process has failed to exit gracefully".

## Antes de concluir

```bash
npm run lint:check && npm run typecheck && npm test
npm run test:e2e        # se mexeu em query/escrita multi-tabela (requer make up)
npm run migration:check # se mexeu em entity
```
Atualize `docs/knowledge/*` quando a mudança alterar uma regra, um padrão ou uma integração.
