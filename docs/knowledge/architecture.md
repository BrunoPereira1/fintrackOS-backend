# Arquitetura — FinTrack OS Backend

Como o sistema é organizado e quais fronteiras não podem ser cruzadas. Guardião: subagente `architect`.

## Stack
NestJS 10 · TypeScript strict · TypeORM 0.3 + PostgreSQL 16 · Redis (cache-manager/Keyv, throttler, BullMQ) · Firebase Admin · nestjs-i18n · Swagger · Node 20.

## Camadas e responsabilidades

```
HTTP /v1/... ─► Guards (Throttler global → AuthGuard → TierGuard) ─► ValidationPipe ─► Controller ─► Service ─► Repository (TypeORM) ─► Postgres
   (erro em qualquer ponto ─► DeletedUserFilter / ApiErrorFilter)      │           │
                                                    Mapper (entity → *ResponseDto) ◄┘           ├─► outros Services (via módulo exportado)
                                                                                                ├─► Cache (TokenCacheService / CACHE_MANAGER)
                                                                                                └─► Filas BullMQ (producer) ─► Processor (worker)
```

| Camada | Pode | Não pode |
|---|---|---|
| **Controller** | Validar entrada (DTO + pipes), extrair `@CurrentUser()`, chamar **um** service, mapear para `*ResponseDto` **via mapper**, definir status HTTP e Swagger | Regra de negócio, acesso a repositório, chamadas externas, montar query, devolver entity |
| **Mapper** (`<dominio>/<singular>.mapper.ts`, `XMapper.toDto`) | Função pura entity/visão → `*ResponseDto`: centavos (`toCents`; `toApiCents` se anulável), nulos explícitos, campos expostos escolhidos um a um | I/O, regra de negócio, expor `userId`/colunas internas |
| **Service** | Regra de negócio, isolamento por `userId`, orquestrar repositórios do próprio módulo e services de outros módulos, lançar exceções HTTP do Nest | Ler `process.env` direto (use `ConfigService`/config), conhecer `Request`/`Response`, acessar repositório de entidade de **outro** módulo |
| **Calculadoras / funções puras** (ex.: `InstallmentCalculatorService`, `common/money.ts`) | Regra determinística sem I/O | Acessar banco, cache, relógio implícito (receba datas por parâmetro) |
| **Entity** | Mapeamento do schema | Lógica de negócio |
| **Processor (BullMQ)** | Trabalho assíncrono, idempotente, com retries | Responder HTTP; confiar que roda uma única vez |

## Módulos

Um módulo por domínio em `src/<dominio>/`. Dependências permitidas (seta = "importa"):

```
transactions ─► cards, installments(calculadora), invoices(InvoiceLedgerQuery + CardInvoiceDatesService.findRecorded (D32) + funções puras do calculator: D20/D24 sob a trava do cartão)
               + arquivos de mapper: installments(InstallmentMapper), splits(SplitMapper)   ← import de arquivo, não de módulo
splits       ─► transactions, contacts  (+ arquivo de mapper: contacts(ContactMapper))
contacts     ─► (nenhum)                (não importa splits: evita ciclo)
cards        ─► invoices, installments  (installments: só o reagendamento D14, ver exceção abaixo; + arquivo de mapper: invoices(InvoicePaymentMapper/InvoiceChargeMapper))
invoices     ─► (nenhum)                (lê installments/transactions/credit_cards via DataSource — exceção de leitura)
installments ─► invoices                (InvoiceLedgerQuery: status derivado na listagem/consulta)
reports      ─► cards, invoices, installments(só installment-state.ts, função pura)  (lê transactions/installments/credit_cards/cost_splits/contacts/invoice_charges via DataSource — exceção de leitura; `?contactId=` é só filtro SQL, sem ContactsService — D28)
users        ─► TokenCacheModule, FirebaseAdminModule  (+ fila `account-purge` e `AccountPurgeProcessor` dentro de users)
auth         ─► users, TokenCacheModule, FirebaseAdminModule   (só register/logout + estratégia/guards; login é no cliente, sem cliente REST do Firebase; + arquivo de mapper: users(UserMapper))
firebase     ─► (nenhum)                (FirebaseAdminModule: módulo folha; `FirebaseAdminService` isola o SDK Admin para desativar/revogar/apagar conta)
ocr          ─► (fila) 🔜 transactions, notifications
health       ─► (TypeORM, Redis)
```

Regras:
- **Sem ciclos.** Se dois módulos precisam um do outro, extraia o pedaço comum (exemplo real: `TokenCacheModule` saiu de `auth` para `users` poder derrubar sessões).
- Módulo expõe **services**, nunca repositórios. Quem precisa de dado de outro domínio chama o service dele (ex.: splits valida a transação via `TransactionsService.findOne(id, userId)`).
- **Mapper é a única peça importada por arquivo entre módulos** (sem `imports` no `@Module`): `XMapper` é puro (sem I/O, sem DI), então pode ser importado de outro módulo para embutir a resposta dele (`TransactionMapper` → `InstallmentMapper`/`SplitMapper`, `SplitMapper` → `ContactMapper`, `CardInvoicesService` → `InvoicePaymentMapper`/`InvoiceChargeMapper`, `AuthController` → `UserMapper`). **Nunca** service ou repositório por import de arquivo. Arquivo de mapper importa só DTOs, tipos/funções puras e outros mappers **na direção do grafo** — nunca de volta (ex.: `split.mapper.ts` não importa nada de `transactions`), para não criar ciclo de arquivo.
- Exceção controlada: **visões de leitura agregada** (relatórios, fatura, resumo) podem usar `QueryBuilder` com joins entre tabelas de domínios diferentes, em um módulo/serviço de leitura dedicado, **sempre filtrando por `user_id`** e sem escrever nada.
- **`invoices`** (razão do cartão, spec 2026-11-24-modelo-de-pagamento): entities `InvoicePayment`/`InvoiceCharge`; `invoice-ledger.calculator.ts` (puro); `invoice-status.ts` (arquivo folha, sem entities); `InvoiceLedgerQuery` (leitura **em lote por usuário** via `DataSource`/`EntityManager` opcional: cartões + 4 consultas — parcelas de transações com cartão, encargos, pagamentos, datas gravadas por fatura (D31) —, sempre `user_id`, inclui cartões arquivados; `today` opcional para o chamador usar um único "hoje" por requisição); `InvoiceEntriesService` (grava/remove pagamento e encargo recebendo `em` + cartão **já verificado e travado**); `CardInvoiceDatesService` + entity `CardInvoiceDate` (`card_invoice_dates`, D31: `recordClosedInvoices` grava, com `ON CONFLICT DO NOTHING`, as datas das faturas fechadas — chamado por `CardsService.update` sob a trava do cartão **antes** de salvar os dias novos, porque lê o razão com os dias ainda no banco; `findRecorded` dá o mapa mês → datas para a calculadora de parcelas aplicar D32 na compra nova, no `em` da trava). Precedência das datas da fatura no razão (D25): tabela → parcelas → dias atuais do cartão. Não importa módulos de domínio; as entities referenciam `CreditCard` só com `@ManyToOne` (sem `@OneToMany` inverso em `CreditCard`, para não criar ciclo de arquivo). As rotas ficam em `cards` (`CardInvoicesController`).
- **Exceção registrada (D14)**: a escrita de datas em parcelas ao mudar `closingDay`/`dueDay` fica em `InstallmentsService.rescheduleOpenInvoices(em, cardId, userId, days, today)`, chamada por `CardsService.update` **sob a trava do cartão** e na mesma transação de banco. É a única escrita em `Installment` fora do agregado Transação: muda só `closing_date`/`due_date` (mantém o mês da fatura) de faturas não fechadas e nunca de mês presente em `card_invoice_dates` (D31). Lê `transactions` e `card_invoice_dates` (SQL parametrizado) só para filtrar por `card_id`/`user_id`/mês. Permitido porque `installments` não importa `cards` (sem ciclo); se um dia `installments` precisar de `CardsService`/`lockOwned`, a orquestração fica em `cards`/`transactions`, nunca em `installments`.
- **Exclusão de conta** (D35–D39): `UsersService.deleteAccount` orquestra; `AccountPurgeQueue` (producer, `jobId` determinístico) e `AccountPurgeProcessor` (worker, chama `UsersService.purgeAccount`) ficam em `src/users/account-purge/`. A cascata é do banco (`DELETE FROM users WHERE id`); o service não apaga tabela a tabela. `DeletedUserFilter` (`src/common/filters/`, filtro global registrado em `configureApp`) converte 23503 em `FK_<tabela>_user` (escrita com sessão residual) em 401. `RecentAuthGuard` (`auth/guards/`) exige login recente.
- Recursos globais: `ConfigModule`, `CacheModule`, `ThrottlerModule`, `I18nModule`, `BullModule`, `AuthModule` (`@Global`, reexporta `TokenCacheModule`), `ClockModule` (`@Global`, provider `Clock`), `APP_GUARD` `AppThrottlerGuard`. Filtros, pipe e versionamento **não** são providers do `AppModule`: ficam em `configureApp` (abaixo).

## Montagem da aplicação (`configureApp`)

`src/app.setup.ts` — `configureApp(app, { server })` é o **único** lugar que configura a app HTTP (C14). `main.ts` (`server: true`), os e2e e o export do OpenAPI (`server: false`) chamam a mesma função, então o que os testes veem é o que roda em produção. Nunca registre pipe, filtro ou versionamento como `APP_FILTER`/`APP_PIPE` nem direto no `main.ts`.
- **Versionamento** por URI, padrão `1` (C1): rotas em `/v1/...`. `HealthController` usa `VERSION_NEUTRAL` (probes sem versão); `/docs` fica fora. Rota `/v2` futura é por handler/controller com `@Version('2')`.
- **`ValidationPipe` global** (`whitelist`, `forbidNonWhitelisted`, `transform`) com `exceptionFactory: validationExceptionFactory` (`VALIDATION_FAILED` + `errors[]`).
- **Filtros globais**, em ordem: `app.useGlobalFilters(new ApiErrorFilter(...), new DeletedUserFilter(...))`. O Nest consulta os filtros globais **do último registrado para o primeiro** e usa o primeiro cujo `@Catch` casa: o `DeletedUserFilter` (`@Catch(QueryFailedError)`, estende `ApiErrorFilter`) precisa vir **por último** para rodar antes do `ApiErrorFilter` (`@Catch()` de tudo). Inverter faz o 23503 de sessão residual virar 500 (o e2e D39 de `test/account-deletion-http.e2e-spec.ts` trava).
- **`server: true`** (só `main.ts`): helmet (CSP com `upgrade-insecure-requests` só em ambiente implantado), CORS por allowlist (`parseCorsOrigins` + `buildCorsOptions`, `src/config/cors.config.ts`) e `app.enableShutdownHooks()` (SIGTERM/SIGINT do orquestrador → `app.close()`). `trust proxy` e Swagger continuam no `main.ts`, depois de `configureApp` (para o documento já sair com `/v1`). Com `server: false` (e2e/export) não há listeners de sinal: quem encerra é o `app.close()` do teste/script.
- **Shutdown**: `app.close()` fecha Postgres (TypeORM), BullMQ (`@nestjs/bullmq`) e os clientes Redis criados nas factories — o node-redis do cache em `CacheConfig.onApplicationShutdown` e o ioredis do throttler em `ThrottlerStorageRedis.onApplicationShutdown` (o `ThrottlerModule` expõe a instância como provider `ThrottlerStorage`). Nunca lança nem trava o SIGTERM: cliente **pronto** → `quit()` (o do cache com teto de 2 s, `CACHE_QUIT_TIMEOUT_MS`), `disconnect()` se falhar/estourar; cliente aberto mas **não pronto** (Redis fora, reconectando) → `disconnect()` direto — nesse estado o `quit()` do node-redis 4.7 nunca termina (`src/config/cache.config.real-redis.spec.ts` prova com node-redis real numa porta fechada); ioredis lazy nunca conectado (`wait`) → `disconnect()`. Log só com `errorTag`. Provado por `test/app-shutdown.e2e-spec.ts`; nenhum teste precisa fechar cliente interno à mão.

## Contrato HTTP e OpenAPI

Regras do contrato em `api-contract.md`; aqui só a mecânica.
- **Mapper obrigatório**: todo controller responde `*ResponseDto` montado por mapper puro do módulo (`XMapper.toDto`); visões de relatório saem no formato do DTO pela calculadora. Entity nunca chega ao JSON.
- **Dinheiro na fronteira**: o domínio continua em decimal do Postgres + centavos no cálculo; a conversão para a API (centavos inteiros, sufixo `Cents`) acontece **só** nos DTOs de entrada (`@IsMoneyCents` → `centsToDecimalNumber` no service ao gravar) e nos mappers (`toCents`/`toApiCents`). Regra financeira não muda com a unidade do JSON.
- **Pipeline do `openapi.json`** (C11): `buildOpenApiDocument(app)` (`src/config/swagger.config.ts`) é a fonte única do `/docs` e do arquivo. `npm run openapi:export` (`scripts/export-openapi.ts`) cria a app com `NestFactory.create(AppModule, { preview: true })` — monta o grafo e lê a metadata sem instanciar providers nem conectar em Postgres/Redis/BullMQ/Firebase —, chama `configureApp(app, { server: false })`, gera o documento e grava com chaves ordenadas (determinístico). Consequência: nada no documento pode depender de provider instanciado ou de env. CI: o job e2e roda o export e falha se `openapi.json` divergir do commitado.
- **Teste de contrato** (C12): `test/contract.e2e-spec.ts` sobe o `AppModule` real e valida as respostas contra o `openapi.json` (Ajv, `test/contract/openapi-contract.ts`).

## Dados

- Schema muda **só** por migration (`synchronize: false`); entities espelham exatamente o schema (`npm run migration:check` no CI garante).
- Toda tabela de domínio tem `user_id` (direto ou via FK para uma tabela que tem) e índice nele.
- Escritas que tocam mais de uma tabela de forma interdependente usam **transação de banco** (`repo.manager.transaction`) — ex.: troca de parcelas ao editar uma transação.
- **Checagem + escrita sob concorrência**: invariantes que dependem de ler e depois gravar (Σ splits ≤ total, D20/D24) são verificadas **depois** de travar a(s) linha(s) pai, dentro da mesma transação de banco. Para a transação financeira, use `TransactionsService.runLocked(id, userId, (tx, em, card?) => ..., { lockCard? })` (FOR UPDATE + relações recarregadas após a trava); escreva com `em.getRepository(...)`. Leituras que embasam a decisão (ex.: razão via `InvoiceLedgerQuery.loadLedger(userId, cardId, em)`) usam o mesmo `em`.
- **Concorrência — ordem global de travas: cartão → transação.** Quem precisa das duas trava primeiro o cartão (`CardsService.lockOwned(em, id, userId)`: `FOR UPDATE` + 404/403) e depois a transação. Travam o cartão: pagamento/encargo (e desfazer), arquivar/reativar, edição do cartão (inclusive a gravação D31 das datas de faturas fechadas — antes do reagendamento D14 e do `save` dos dias novos, na mesma transação) e **toda escrita de compra no cartão**: `create` (`lockOwned` antes de ler as datas gravadas — `findRecorded`, D32 — e de gravar transação + parcelas; a ordem importa) e `update`/`remove` via `runLocked(..., { lockCard: true })` — lê `card_id` sem trava, trava o cartão, trava a transação (FOR UPDATE, sem relations) e confere que o `card_id` não mudou (senão 409), depois recarrega as relações. Splits (criar, mudar status, remover) usam `runLocked` **sem** `lockCard` (só a transação): quem segura só a transação nunca espera pelo cartão, então não existe a ordem inversa; `update`/`remove` reabrem o split a partir da transação travada, então não correm com a exclusão da transação (409 de split pendente). Edição só de valor (D26) atualiza o `amount` das parcelas existentes pelo cascade do `save` da transação (mesmos IDs, datas intactas); só a mudança de data apaga e recalcula. O recálculo apaga as parcelas com `em.delete(Installment, { transactionId })` simples: os escritores concorrentes estão cobertos — pagamento/encargo de fatura e reagendamento D14 rodam sob a trava do cartão, e o PATCH de status só vale para órfã legada sem cartão, que nunca recalcula (422). Deadlock/serialização (SQLSTATE `40P01`/`40001`) → 409 `CONCURRENT_UPDATE` via `mapTransactionConflict` (`src/common/db-errors.ts`) em toda transação de banco aberta por `cards` (`CardsService`, `CardInvoicesService`) e `transactions` (`create` com cartão, `runLocked`). Comprovado em `test/concurrency.e2e-spec.ts` (pagamento × recálculo, arquivar × criar, D14 × criar, split → pendente × excluir transação, sem deadlock — cada um falha se a trava for removida). **Exclusão de conta** é a exceção: o `DELETE FROM users WHERE id` em cascata **não** segue a ordem cartão → transação (o Postgres apaga as filhas na ordem dos triggers) e não usa `mapTransactionConflict`/409 — re-tenta até 2× em 40P01/40001, cada tentativa numa **transação nova**; esgotado → `'pending'` (202) e o job conclui. É seguro porque a cascata é atômica (tudo ou nada), a FK de split→contato é diferida (checa no COMMIT) e o conflito só aborta a tentativa, sem estado parcial. A transação da cascata roda com `SET LOCAL statement_timeout = 120000` (o padrão de 15 s abortaria para sempre a cascata de uma conta grande).
- **Agregado Transação**: `TransactionItem` e `Installment` pertencem ao agregado `Transaction` — criados, trocados e removidos só via `TransactionsService`; o módulo installments apenas lê, muda status e (exceção D14) reagenda datas de faturas não fechadas.
- **Resposta de `POST`/`PATCH /transactions` (C6)**: o controller relê o detalhe com `TransactionsService.findDetail` **depois** que a escrita commitou — leitura própria em `REPEATABLE READ`, **sem trava**, fora da transação da escrita (razão e linhas no mesmo snapshot). Exclusão concorrente entre o commit e a releitura → 404 `TRANSACTION_NOT_FOUND` embora a escrita tenha acontecido: corrida **aceita** e declarada no Swagger (`api-contract.md`, divergência 1). Não "corrija" relendo dentro da trava/transação da escrita: alongaria a trava do cartão/transação com a leitura do razão inteiro.
- **Cartão nunca é apagado** (D12): `DELETE /cards/:id` arquiva (`archived_at`). As FKs `FK_invoice_payments_card`/`FK_invoice_charges_card` são `CASCADE` só para a exclusão do usuário.
- **Posse garantida no banco**: `FK_invoice_payments_card`, `FK_invoice_charges_card` e `FK_card_invoice_dates_card` são **compostas** — `(card_id, user_id) → credit_cards(id, user_id)` `ON DELETE CASCADE`, com alvo na constraint única `UQ_credit_cards_id_user` —, então nenhuma linha pode apontar para cartão de outro usuário, mesmo que um bug no service passe o `userId` errado. Tabela nova que referencia cartão **e** tem `user_id` segue o mesmo padrão. Exceção: `FK_transactions_card` continua simples (`card_id → credit_cards(id)`, `SET NULL` do legado D18) — composta com `SET NULL` anularia também o `user_id`; trocar exigiria `ON DELETE SET NULL (card_id)` (PG15+).
- Datas de calendário em coluna `date` (string `YYYY-MM-DD` no driver); instantes em `timestamptz`.
- Exclusão: `ON DELETE CASCADE` a partir de `users`; relações opcionais `SET NULL`; relações que não podem sumir barram a remoção com FK `NO ACTION DEFERRABLE INITIALLY DEFERRED` (ex.: `FK_cost_splits_contact`), convertida em 409 com `isForeignKeyViolation`. **Não use `RESTRICT`** em FK para tabela que também é apagada em cascata a partir de `users`: a checagem imediata depende da ordem dos triggers (OID, que muda após dump/restore) e pode impedir a exclusão do usuário.

## Autenticação e sessão

1. `AuthGuard` (Passport `firebase`) → `FirebaseStrategy`:
   - nível 1: sessão em cache `auth:session:<sha256(token)>` (TTL ≤ 5 min e ≤ `exp` do token), validada contra a versão de sessão do usuário `auth:sessver:<uid>`;
   - senão `verifyIdToken(token, checkRevoked=true)`;
   - nível 2: perfil em cache `user:profile:<uid>` (10 min, não renovado na leitura);
   - fallback: banco (`findOrCreate`).
2. `TierGuard` + `@RequiresTier(plan)`.
3. Invalidação: `TokenCacheService.invalidateAllSessions(uid)` (troca a versão) — usada em logout, update de perfil, mudança de plano e exclusão de conta.
4. `RecentAuthGuard` (ações sensíveis, ex.: `DELETE /users/me`): roda depois do `AuthGuard` e **sempre** revalida o token no Firebase com `checkRevoked`, fora do cache de sessão, exigindo `auth_time` ≤ 5 min.

## Cache e Redis

- Chaves **sempre** via `CacheKeys` (`src/common/cache-keys.ts`) e TTL via `CacheTTL`.
- Cache é otimização: falha de cache **nunca** derruba a requisição (try/catch + log) — exceto rate limit de `/auth/*` (fail-closed, 503).
- Conexão Redis centralizada em `src/config/redis-connection.ts` (senha/TLS por env). DBs: cache, BullMQ, throttler (db 2).

## Configuração

- Tudo por variável de ambiente, lida via `ConfigService` ou funções de `src/config/*` (testáveis com `EnvReader`). Novo env → `.env.example` + `scripts/validate-env.sh` (se obrigatório em ambiente implantado — mesmo critério de `isDeployedEnv`).
- `APP_TIMEZONE` (opcional, padrão `America/Sao_Paulo`): fuso único que define "hoje" nas regras de data; não depende do `TZ` do servidor.
- **Ambiente lógico `APP_ENV`** (C18, `src/config/app-env.ts`): `development | staging | homologation | production`, padrão `development`, separado de `NODE_ENV` (modo do Node; a imagem Docker usa `production` em todo ambiente implantado). `resolveAppEnv(env)` lança erro (boot falha) com valor inválido ou com `NODE_ENV=production` sem `APP_ENV`. `isDeployedEnv(appEnv)` = staging/homologation/production. Toda regra "de produção" de segurança usa `isDeployedEnv`, **não** `NODE_ENV`: TLS do Postgres por padrão, senha do banco obrigatória (boot falha), `CORS_ORIGINS` obrigatória e só `https://` (boot falha), CSP `upgrade-insecure-requests`; `scripts/validate-env.sh` aplica o mesmo critério e também exige `REDIS_PASSWORD`. Só o Swagger olha para `production` especificamente (por padrão desligado lá e ligado em staging/homologation; `SWAGGER_ENABLED` explícito vence: `true` liga, `false` desliga). Rotas e contrato são idênticos nos quatro.
- `NODE_ENV=production` com `APP_ENV=development` (ex.: imagem de produção rodando local) **sobe**, mas sem o endurecimento de ambiente implantado: `resolveAppEnv` loga um `warn` alto **uma vez por processo** (flag de módulo — o env é lido várias vezes no boot); `scripts/validate-env.sh` **reprova** essa combinação (e faz trim de `APP_ENV`/`CORS_ORIGINS`/`CORS_ORIGIN`, como o boot).
- **Imagem Docker**: o `Dockerfile` fixa `NODE_ENV=production`; o orquestrador **precisa injetar `APP_ENV`** (staging | homologation | production) em cada ambiente — sem ele o boot falha.
- **Swagger em staging/homologation é intencional (C18)**: `/docs` fica **público** nesses ambientes (sem auth; só documenta o contrato, os dados continuam atrás do `AuthGuard`). Para esconder `/docs` num ambiente, `SWAGGER_ENABLED=false` (explícito vence em qualquer `APP_ENV`, `isSwaggerEnabled`); `SWAGGER_ENABLED=true` liga até em production.
- Implantado: SSL do Postgres validando certificado, helmet, CORS por allowlist, `TRUST_PROXY` conforme a infra; Swagger desligado em production.

## Observabilidade

- `Logger` do Nest por classe; logs com IDs, nunca dados pessoais.
- `GET /health/live` (processo) e `GET /health` (Postgres + Redis), públicos, sem throttle e sem versão (`VERSION_NEUTRAL`). Dependência fora → 503 no corpo de erro padrão (`integrations.md`).

## Peças comuns
- `src/common/clock.ts` (`Clock`) + `src/common/clock.module.ts` (`ClockModule`, `@Global`, registrado no `AppModule`): fonte injetável de "hoje" (`YYYY-MM-DD`) no fuso `APP_TIMEZONE` (padrão `America/Sao_Paulo`), **independente do `TZ` do processo** — `Intl.DateTimeFormat` + `formatToParts`, formatter criado uma vez. O fuso é lido via `ConfigService` na factory do módulo; fuso inválido derruba o boot. Calculadoras recebem `today` por parâmetro. Testes com `Test.createTestingModule` que montam um módulo dependente de `Clock` importam `ClockModule` (junto do `ConfigModule` global) e, se precisarem de data fixa, `overrideProvider(Clock)`; unitários de service passam `{ provide: Clock, useValue }`.
- `src/auth/token-cache.module.ts`: módulo folha (só depende do `CACHE_MANAGER`), importado por auth e users.

## Decisões registradas (ADR curto)

| Decisão | Motivo |
|---|---|
| Firebase para identidade, Postgres para perfil/plano | Auth gerenciada; regras de plano ficam no nosso banco |
| Versão de sessão por usuário em vez de índice de tokens | O store Keyv não expõe SADD; versão é O(1) e invalida tudo de uma vez |
| Parcelas materializadas na criação | Fatura/resumo viram somas simples; edição de data recalcula atomicamente; edição só de valor redistribui os valores mantendo as parcelas (D26) |
| Um único "hoje" por requisição: o service lê `clock.today()` uma vez e repassa a `InvoiceLedgerQuery` (`today` opcional) e às calculadoras | Razão e regras não divergem na virada do dia (D19) |
| Enum usado por regra pura em arquivo folha `<nome>.enum.ts`, reexportado pela entity (`installment-status.enum.ts`, `payment-method.enum.ts`, `split-status.enum.ts`) | Calculadoras e `*-state.ts` sem importar entities (spec §5) |
| Vencida calculada na consulta até existir job | Evita status desatualizado sem infraestrutura de agendamento |
| Contato como entidade | Agrupamento confiável de "quem me deve" (decisão de 2026-11-22) |
| FK de referência obrigatória como `NO ACTION DEFERRABLE INITIALLY DEFERRED` (ex.: `FK_cost_splits_contact`) | RESTRICT é imediato e falha na exclusão em cascata do usuário conforme a ordem dos triggers; diferida checa no COMMIT. Contrato: o `remove()` precisa comitar a própria transação para o 23503 virar 409 |
| Relatórios em SQL de leitura (`DataSource` + `getRawMany`) com datas via `to_char` | Agregação entre domínios sem acoplar services; evita o fuso do driver pg em colunas `date`. Nomes de tabela literais são cobertos pelos e2e |
| Trava pessimista na transação financeira (`runLocked`) | Corrida real comprovada em e2e: sem trava, 4 splits de R$ 30 entraram numa compra de R$ 100 |
| Rebaixado lê, paga fatura (D8) e marca paga só parcela órfã legada (D18) | Não perder acesso ao próprio histórico nem impedir registrar pagamentos (decisão de 2026-11-22; parcela de cartão é paga pela fatura desde a spec 2026-11-24) |
| Razão do cartão (ledger) derivado na consulta: pagamentos são **da fatura** e alocados em FIFO; status de parcela/fatura calculados, não gravados (spec 2026-11-24 §2/§5) | Rotativo, pagamento parcial e crédito sem estado duplicado; compra retroativa ou exclusão realoca sozinha. `installments.status` só vale para órfãs legadas (D18) |
| Carga do razão **em lote por usuário** (`InvoiceLedgerQuery`, cartões + 4 consultas) | Listagem de cartões com limite disponível sem N+1 |
| `GET /installments?status=` filtra e pagina **no SQL**: o razão vira, por cartão, o limiar da última parcela totalmente coberta (as cobertas são prefixo da ordem FIFO) + os meses de fatura vencidos (`listingCoverage`), comparados com tipos nativos (`date`, `timestamptz`, `uuid`, `int`) | Página e `total` corretos sem materializar a lista inteira no service; e2e compara o status do SQL com o da calculadora e falha se o limiar mudar |
| Visões que combinam razão + linhas descritivas (fatura, resumo, "quem me deve", listagem de parcelas) leem num snapshot `REPEATABLE READ` | Razão e linhas enxergam o mesmo estado mesmo com pagamento/compra concorrente (sem parcela "fora do razão") |
| Timestamps de ordenação entram na calculadora só como `YYYY-MM-DDTHH:MM:SS.ffffffZ` (gerados no SQL com `to_char(... AT TIME ZONE 'UTC', ...)`) | Ordem FIFO estável sem depender do fuso do driver; formato errado é erro de programação (D25) |
| Cada parcela grava `closing_date` (D14); mudar os dias do cartão reagenda só faturas não fechadas, sob a trava do cartão | Fatura fechada não muda de data; backfill = última ocorrência do `closing_day` atual estritamente antes do vencimento (C5) |
| Cartão arquivado em vez de apagado (D12) | Histórico, faturas, saldo e pagamentos continuam; FK CASCADE só para exclusão do usuário |
| `cards ─► installments` só para o reagendamento D14 (`InstallmentsService.rescheduleOpenInvoices` com o `em` do chamador) | Escrita de datas sob a trava do cartão, na mesma transação, sem criar ciclo; `installments` nunca importa `cards` |
| Ordem global de travas cartão → transação (`runLocked({ lockCard })`, `create` com `lockOwned`); 40P01/40001 → 409 | Evita deadlock entre pagamento/arquivamento/D14 e criação/edição/exclusão de compra e torna D20/D24/arquivado/D14 consistentes sob concorrência (e2e com prova de mutação); quando acontecer conflito, o cliente tenta de novo |
| Datas por fatura gravadas em `card_invoice_dates` (D31) só para faturas fechadas (e as que reabririam pelos dias novos), imutáveis (`ON CONFLICT DO NOTHING`), gravadas por `CardsService.update` sob a trava do cartão **antes** de salvar os dias novos; precedência no razão: tabela → parcelas → dias atuais (D25); a fatura da compra respeita as datas gravadas (D32) | Fatura fechada não "reabre" quando os dias do cartão mudam, mesmo sem parcelas no mês; backfill = max(closing/due) das parcelas de meses já fechados (sem mudar comportamento no deploy) |
| FKs compostas `(card_id, user_id) → credit_cards(id, user_id)` (alvo `UQ_credit_cards_id_user`) em `invoice_payments`, `invoice_charges` e `card_invoice_dates` | Posse do cartão garantida pelo banco, não só pelo service; `FK_transactions_card` fica fora (SET NULL). Migration escrita à mão: o TypeORM compara FK só pelo nome |
| ID do body com trava (`lockOwned`/`runLocked` com `onNotOwned`) filtra por `id` **e** `user_id` no `SELECT ... FOR UPDATE` (D30) | Linha de outro usuário nunca é travada: sem canal de tempo nem disputa de trava com a vítima; mesma resposta 400 para inexistente e alheio |
| Exclusão de conta: agenda job `account-purge` → desativa no provedor → invalida sessões → `DELETE` em cascata → `deleteUser` no provedor → limpeza por `firebase_uid`; o job **nunca** é cancelado — falha na desativação o mantém e, no sucesso, ele roda como varredura final (D38) | Nenhuma exclusão confirmada fica pela metade nem conta desativada com dados retidos; uma requisição em voo que recrie o usuário depois da limpeza é apagada pela varredura; a purga é idempotente e o job conclui o que o request não conseguiu. Comprovado em `test/account-deletion.e2e-spec.ts` |
| `FirebaseAdminModule` folha (`src/firebase/`): único ponto do SDK Admin, timeout de 5 s por chamada, `auth/user-not-found` = sucesso em `disableAndRevoke`/`deleteUser` | Sem ciclo `users ↔ auth`; nenhuma chamada ao Firebase pendura a requisição; purga repetida é idempotente |
| `DeletedUserFilter` como filtro global (`src/common/filters/`, registrado em `configureApp` depois do `ApiErrorFilter`): 23503 em FK `FK_<tabela>_user` → 401 | Escrita com sessão residual de conta excluída vira 401, nunca 500 (D39). Exige o nome `FK_<tabela>_user` em **toda** FK para `users` (patterns.md) |
| "Hoje" no fuso da aplicação (`APP_TIMEZONE`, padrão `America/Sao_Paulo`) via `ClockModule` global, independente do `TZ` do processo | Datas de vencimento/fatura/pagamento não podem depender da configuração do servidor; fuso inválido derruba o boot (fail-closed) em vez de calcular datas erradas (spec 2026-11-24, D19) |
| `configureApp(app, { server })` como ponto único de montagem HTTP (spec 2026-11-29-contrato-api-v1, C14) | `main.ts`, e2e e export do OpenAPI não divergem (versionamento, pipe, filtros); helmet/CORS só no servidor real |
| Versionamento do Nest por URI, padrão `1` (`/v1`), `health` com `VERSION_NEUTRAL` (C1) | App nas lojas não atualiza junto: quebra futura vira `/v2` da rota, mantendo a v1; probes não mudam com a versão |
| Corpo de erro único (`ApiErrorFilter`) com `code` derivado da chave de `ErrorMessages`, sem mudar textos (C2/C16) | Cliente traduz pelo `code` estável; nenhum `throw` precisou mudar; 500 nunca vaza mensagem interna |
| Dinheiro em centavos inteiros só na fronteira HTTP (DTO de entrada + mapper), banco e cálculo inalterados (C3); exceção `averagePrice` de ativo em reais (C15) | Sem ambiguidade de float no cliente e sem migration; regra financeira intocada |
| Mapper puro obrigatório por módulo; `userId` fora de toda resposta; opcionais presentes com `null` (C5–C8) | JSON = DTO = OpenAPI; entity crua vazava colunas e decimais em string |
| `APP_ENV` separado de `NODE_ENV`, com "implantado" = staging/homologation/production (C18) | A imagem Docker é `NODE_ENV=production` em todo ambiente; staging precisa de segurança de produção mas com Swagger; boot falha se `APP_ENV` faltar com `NODE_ENV=production` |
| `openapi.json` versionado, gerado com `NestFactory.create(..., { preview: true })` sem conexões, conferido no CI; teste de contrato com Ajv sobre ele (C11/C12) | Client do front gerado de um arquivo revisável; o teste prova que o retorno real bate com o documento (sem campo a mais) |
| Login só no cliente (SDK Firebase); backend só com o Admin SDK (C4) | Refresh/Google/Apple só existem no SDK; menos superfície e nenhuma chave de cliente Web no servidor |
| Mapper puro importado por arquivo entre módulos (nunca service/repositório; mapper não importa de volta) | Resposta embutida (parcelas/splits no detalhe da transação, contato no split) sem `imports` de módulo nem ciclo |
| Detalhe de `POST`/`PATCH /transactions` relido depois do commit, sem trava (REPEATABLE READ próprio); 404 de exclusão concorrente aceito e documentado | Não segura a trava do cartão/transação durante a leitura do razão; corrida rara e visível ao cliente como 404 |
| `enableShutdownHooks()` só com `server: true`; clientes Redis das factories fechados em `OnApplicationShutdown` | SIGTERM do orquestrador encerra conexões sem vazar; e2e/export não registram listeners de sinal |
| `NODE_ENV=production` + `APP_ENV=development`: boot só avisa, `validate-env.sh` reprova | Rodar a imagem de produção local continua possível; deploy com a combinação errada é barrado antes de subir |
