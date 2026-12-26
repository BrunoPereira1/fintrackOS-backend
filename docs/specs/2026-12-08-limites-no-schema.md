# Spec — Limites de validação no schema OpenAPI

> Status: **implementada** (2026-12-25); aprovada pelo usuário em 2026-12-08, plano em `docs/specs/2026-12-08-limites-no-schema-plano.md`. Decisões C21–C27 tomadas pelo usuário em 2026-12-08 após consulta ao `api-contract`; C28 tomada pelo usuário em 2026-12-25, durante a implementação (achado do teste de `null` × omitir, §4.3). Continua a numeração C da spec `2026-11-29-contrato-api-v1.md` (C19/C20 foram da fase anterior).

## 1. Intenção

O frontend (React + Vite PWA agora, Expo depois) vai **gerar a validação dos formulários a partir do `openapi.json`**. Hoje o schema publicado mostra só uma parte dos limites que a API aplica: 23 `@MaxLength` no código × 4 `maxLength` no schema, 5 `@Matches` × 0 `pattern`, o `:id` dos paths sem `format: uuid`. Resultado: o formulário gerado aceitaria o que a API recusa, e o oasdiff (C13, já no CI) não percebe quando um limite aperta, porque o limite não está no documento.

Esta fase faz o schema de **entrada** dizer exatamente o que o servidor valida, e trava isso no CI para nunca mais divergir.

**Objetivos:**
- Todo limite/formato que o class-validator (ou o `ParseUUIDPipe`) aplica a body, query ou path aparece no schema, com o mesmo valor.
- Um teste falha se um validador ficar sem espelho no schema, se o schema declarar um limite sem validador, ou se aparecer um validador que a trava não conhece.
- O que o schema não consegue expressar fica numa lista explícita de exceções, com motivo e `description` no campo.

**Fora do escopo:** DTOs de resposta (não têm class-validator; o formato já é provado pelo teste de contrato com Ajv, C12); mudar mensagens de erro; plugin `classValidatorShim` do Nest CLI e geração automática no `buildOpenApiDocument` (abordagens descartadas, §3).

**Anti-objetivos:** mudar o comportamento de validação da API (exceto o bug de C25); schema "aproximado" (um `pattern` parecido com o regex do servidor mas não igual); limite escrito à mão sem a trava (diverge no primeiro PR descuidado).

## 2. Decisões

| # | Decisão |
|---|---|
| C21 | **Limites espelhados + trava** (abordagem C, §3): cada `@ApiProperty`/`@ApiPropertyOptional`/`@ApiParam`/`@ApiQuery` de entrada declara os mesmos limites que o validador do campo. Um teste compara os metadados do class-validator (e os pipes de rota) com o documento gerado por `buildOpenApiDocument` e falha nos dois sentidos. |
| C22 | **`@IsOptional` que aceita `null` → `nullable: true` no schema.** Onde o servidor aceita `null` em campo de criação (ex.: `category`, `cardId`, `installmentsCount`, `items` da transação; `email`/`phone` do contato; `itemId`, `description` de encargo, `paidOn`), o schema passa a declarar `nullable: true`. Só vale para campos em que `null` tem o **mesmo efeito que omitir** — ver §4.3. |
| C23 | **Casas decimais de ativo como `multipleOf: 0.000001`** (`averagePrice`, `currentQuantity`). Consequência documentada para o front: o validador gerado precisa de tolerância de precisão (Ajv `multipleOfPrecision: 6` ou equivalente), senão rejeita valores válidos como `885.7` por erro de float. |
| C24 | **`CreateTransactionItemDto.quantity` sai de `required`**: o servidor já aceita omitir (default 1); o schema passa a dizer isso. Aditivo. *(Chamada do controller, aceita pelo usuário sem objeção.)* |
| C25 | **Bug: `@IsNumber({ maxDecimalPlaces: 6 })` lança `TypeError` para números < 1e-6** (`0.0000001` chega como `1e-7`; o class-validator faz `split('.')` e quebra) → hoje 500 `INTERNAL_ERROR` em `POST`/`PATCH /v1/assets`. Corrigir com validador próprio de casas decimais que trate notação exponencial → 400 `VALIDATION_FAILED`. Aditivo (500 → 400). |
| C27 | **E-mail do contato não é removível na edição** (usuário, 2026-12-08; revoga parte da exceção do C8): em `PATCH /v1/contacts/:id`, `email: null` e `email: ""` → 400 `VALIDATION_FAILED`; depois de informado, o e-mail só é **trocado** por outro válido. Na criação continua opcional (omitido ou `null` = sem e-mail, C22). `phone: null` continua apagando o telefone (exceção do C8 mantida). Schema: `UpdateContactDto.email` perde `nullable`. É quebra dentro da `/v1` (sem cliente ainda) → linha própria no `.oasdiff-err-ignore.md` com `C27`. Regra registrada em `business-rules.md` (contatos). |
| C26 | **Exceção do oasdiff no PR desta fase**: acrescentar limite onde não havia é quebra de requisição para o oasdiff (`request-*-max-length-set`, `*-pattern-added`, `*-format` etc. são ERR). Como a API já aplicava esses limites, cada change vira **uma linha** no `.oasdiff-err-ignore.md` com data e `C26`, removidas no PR seguinte ao merge (regra do §10). Estimativa do `api-contract`: 61 linhas + as do `multipleOf` (C23); o número exato sai da implementação. **Implementado (2026-12-25): 66 changes do oasdiff = 65 linhas `C26` + 1 linha `C27`.** |
| C28 | **`paymentMethod: null` na criação de transação = omitir** (usuário, 2026-12-25): em `POST /v1/transactions`, `null` com `cardId` ⇒ `credit_card` e sem `cardId` ⇒ `pix`, como a forma omitida. Antes, `null` com cartão dava 422 `CARD_REQUIRES_CREDIT_CARD_METHOD` (único campo de criação em que `null` divergia de omitir). Schema: `CreateTransactionDto.paymentMethod` declara `nullable` (C22). `PATCH` inalterado: `paymentMethod: null` → 400 `VALIDATION_FAILED`. Aditivo (o oasdiff não acusa: aceitar `null` na entrada afrouxa). Regra em `business-rules.md` (transações). |

## 3. Abordagens consideradas

| Abordagem | Trade-off | Decisão |
|---|---|---|
| A. Gerador no `buildOpenApiDocument` (lê `getMetadataStorage()` e escreve os limites) | Uma fonte, zero edição de DTO; mas código central "mágico", precisa casar classe ↔ componente (inclusive `PartialType`) e query/path desmontados em parâmetros, e o limite some da leitura do DTO | Descartada (pode voltar se a duplicação incomodar) |
| B. Decorators compostos (`@IsText({max})`, `@IsList({max})`…), padrão do `@IsMoneyCents` | Limite escrito uma vez; mas reescreve quase todos os DTOs e herda a armadilha de ordem do `@ApiProperty` | Descartada |
| **C. Explícito + trava** | Menor mudança, revisável campo a campo; número aparece duas vezes, mas a trava torna a divergência impossível no CI | **Escolhida pelo usuário** |
| Plugin `classValidatorShim` do Nest CLI | Automático, mas exige configurar `nest build`, o `ts-node` do export e o Jest | Descartada |

## 4. Desenho

### 4.1 Mapeamento validador → schema (OpenAPI 3.0)

| Validador | Schema | Observação |
|---|---|---|
| `@MaxLength(n)` / `@MinLength(n)` | `maxLength` / `minLength` | exato |
| `@Min` / `@Max` | `minimum` / `maximum` | exato |
| `@IsInt` | `type: integer` | já travado (F7) |
| `@IsNumber({ maxDecimalPlaces: 6 })` → validador de C25 | `type: number`, `multipleOf: 0.000001` | C23 |
| `@IsArray` + `@ArrayMaxSize(n)` | `type: array`, `maxItems` | limites do item ficam no componente do item |
| `@IsEnum(E)` / `@IsIn(lista)` | `enum` (via `enumName`) | trava compara os valores |
| `@IsUUID()` | `format: uuid` | equivalência aceita (diferenças de borda entre validator, `ParseUUIDPipe` e `ajv-formats` documentadas; o front só envia ids emitidos pelo servidor) |
| `ParseUUIDPipe` em `@Param` | `format: uuid` no parâmetro | via `@ApiParam`; **não** trocar por DTO (o `code` do erro mudaria de `BAD_REQUEST` para `VALIDATION_FAILED` = quebra) |
| `@IsEmail()` | `format: email` | equivalência aceita; servidor é a autoridade em casos de borda |
| `@IsIsoDate()` (e o par `@Matches(^\d{4}-\d{2}-\d{2}$)` + `@IsDateString({strict})`) | `format: date` | sem `pattern`: `full-date` da RFC 3339 já é `YYYY-MM-DD` e os validadores do front rejeitam datas inexistentes |
| `@Matches(re)` | `pattern: re.source` | exatamente o `.source`; a trava exige `re.flags === ''`; regex compartilhado vira constante exportada (ex.: mês `YYYY-MM`) |
| `@IsOptional` | fora de `required`; `nullable: true` quando aceita `null` (C22) | |
| `@ValidateIf(v => v !== undefined)` | fora de `required`, **sem** `nullable` | `null` → 400 |

### 4.2 Exceções (inexprimíveis no schema)

Lista explícita na trava, `{ 'Dto.campo': { validador, motivo } }`, e `description` no campo:
- `RegisterDto.document` / `UpdateProfileDto.document` — `@IsValidDocument`: dígito verificador de CPF/CNPJ e regra por `documentType` não cabem em OpenAPI 3.0 sem `oneOf` (que mudaria o tipo gerado = quebra C19). Publica `maxLength: 32` + `description` por tipo.
- `DeleteAccountDto.confirmation` — valor exato `"EXCLUIR"` checado no controller (D36), `@IsOptional` de propósito.
Validador fora do mapeamento e fora da lista → a trava falha.

### 4.3 Regra do `nullable` (C22)

Só **body** (query e path nunca recebem `null`). Para cada campo de entrada com `@IsOptional`, a implementação **prova com teste** o efeito de `null`:
- `null` tem o mesmo efeito de omitir → declara `nullable: true`.
- `null` **limpa** o campo por decisão já registrada (exceções do C8 que continuam: `UpdateContactDto.phone`, `UpdateTransactionDto.category` — `patterns.md` §DTOs) → já declara `nullable: true` e **continua assim**; a trava os conhece como categoria própria, "limpável por decisão". `UpdateContactDto.email` sai dessa lista (C27): `@ValidateIf(v => v !== undefined)` + `@IsEmail` (rejeita `null` e `""`), sem `nullable`.
- `null` tem qualquer outro efeito (quebra no service, vira 500, efeito diferente de omitir sem decisão registrada) → **não** declara e o campo vai para a lista de achados levada ao usuário antes de seguir. Nenhum comportamento de `null` muda sem decisão dele.

A trava passa a exigir: `@IsOptional` ⇒ `nullable: true` no schema (seja "igual a omitir" ou "limpável por decisão"), salvo exceção registrada; `nullable: true` sem `@IsOptional` ⇒ falha. As três listas — inexprimíveis (§4.2), limpáveis por decisão e achados pendentes — são separadas no código da trava.

### 4.4 A trava

Teste Jest (local sugerido: `src/config/swagger.config.spec.ts`, que já monta o documento com todos os controllers):
1. **Descobre os DTOs de entrada pelas rotas**, não por lista fixa: para cada handler, `ROUTE_ARGS_METADATA` + `design:paramtypes` (`@Body`, `@Query`, `@Param`), inclusive `ParseUUIDPipe` em `@Param('id', ...)`. DTO novo não escapa.
2. Lê `getMetadataStorage().getTargetValidationMetadatas(Dto, '', true, false)` (inclui o herdado por `PartialType`/`OmitType`/`PaginationDto`).
3. Compara com o componente (body) ou com `operation.parameters[nome].schema` (query/path), pelo mapeamento de §4.1.
4. Falha: validador sem palavra-chave; palavra-chave de limite sem validador; valores diferentes; validador desconhecido fora de §4.2; `@Matches` com flags.
5. **Prova inversa obrigatória**: remover um `maxLength` do schema, ou um `@MaxLength` do DTO, faz a trava falhar (mostrar RED).

### 4.5 oasdiff

PR desta fase: `.oasdiff-err-ignore.md` com uma linha por change, no formato já usado pelo arquivo (data, `C26`, método + path e o texto exato do change). O job `contract-breaking` deve passar com elas e falhar sem elas. No PR seguinte ao merge as linhas são removidas. Depois da fase os checks `*-set`/`*-decreased`/`*-pattern-changed` continuam ERR: passam a pegar aperto de limite de verdade.

## 5. Testes essenciais
- Trava (§4.4) com prova inversa.
- C25: `0.0000001`, `1e-7`, `1.1234567` → 400 `VALIDATION_FAILED`; `0.000001`, `885.7` → aceito (unit do validador + e2e/contract de `POST /v1/assets`).
- C22: para cada campo, `null` × omitido com o mesmo resultado (unit de service ou e2e).
- C24: item sem `quantity` → 201 com `quantity` 1 e resposta válida no teste de contrato.
- C27: `PATCH /v1/contacts/:id` com `email: null` e com `email: ""` → 400 `VALIDATION_FAILED` sem alterar o contato; troca por e-mail válido → 200; `phone: null` → 200 e telefone apagado; `POST /v1/contacts` com `email: null` → 201 sem e-mail.
- `openapi.json` regenerado; `npm run openapi:breaking` passa **só** com as linhas de C26 e C27.

## 6. Documentos a atualizar
- `docs/knowledge/api-contract.md`: §5 (regra "todo validador tem espelho" + tabela §4.1 + exceções §4.2 + C22/C23 para o front); §8 (a trava; `format: uuid` no `:id`; `pattern` do mês); §10 (tirar a "lacuna conhecida" dos limites; registrar C26); tabela de divergências (`null` aceito, `quantity`, 500 de C25 → resolvidos).
- `docs/knowledge/patterns.md` §DTOs: `@ApiProperty` declara os mesmos limites do validador; regex como constante com `.source`; `:id` com decorator de `ApiParam` uuid; validador novo exige entrada no mapeamento da trava.
- `docs/knowledge/business-rules.md` (contatos) e `api-contract.md` §5/C8 + `patterns.md` §DTOs: e-mail do contato não removível na edição (C27); a lista de exceções "null limpa" fica só com `phone` e `category`.
- `docs/specs/2026-11-29-frontend-mapeamento.md`: o front gera validação do `openapi.json` e precisa de `multipleOfPrecision` (C23).

## 7. Deixado para quem implementa
- Nome e local exatos dos helpers (ex.: `@ApiUuidParam()`, constante do regex do mês, validador de casas decimais).
- Se `IsIsoDate`/`IsMoneyCents` passam a carregar mais limites próprios.
- Organização da trava em um ou mais `describe`.
- Ordem das tarefas, desde que a trava venha primeiro (RED) e o `openapi.json` seja regenerado no fim.
