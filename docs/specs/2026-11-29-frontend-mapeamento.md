# Mapeamento — Frontend do FinTrack OS Pro Edition

> Status: **decisões iniciais tomadas pelo usuário em 2026-11-29** (abaixo); demais perguntas do §7 seguem abertas. Frontend não iniciado. Do lado do backend, a fase **Contrato da API v1** (`docs/specs/2026-11-29-contrato-api-v1.md`, implementada) já entregou `/v1`, CORS por lista, login só pelo SDK do cliente, dinheiro em centavos, erro com `code` e `openapi.json` versionado — os pontos de §1/§6 marcados ✅ abaixo; o contrato vigente está em `docs/knowledge/api-contract.md`.

## Decisões do usuário (2026-11-29)

| Pergunta | Decisão |
|---|---|
| Público | **Produto para o público** → contrato da API estável, versionamento antes de apps nas lojas, LGPD com usuários externos |
| Dispositivo principal | **Celular e computador por igual** → responsivo de verdade desde o início |
| Scanner de NF-e no MVP | **Fora do MVP** — entra com a fase de OCR do backend |
| Framework web | **React + Vite** (SPA + PWA), monorepo preparado para Expo na fase 2 (Combinação A) |

Pendentes do §7: quem constrói/prazo, notificações (push × WhatsApp), logins no lançamento, público fora do Brasil, lojas/compra in-app, offline, landing page.
> Convenção: **[fato]** = verificado no código do backend ou em fonte citada; **[opinião]** = julgamento do autor da análise; **[verificar]** = fonte secundária ou não confirmada, checar antes de depender disso.

---

## 1. Contexto do produto (o que o frontend precisa atender)

Levantado de `CLAUDE.md`, `docs/knowledge/*.md`, `src/main.ts` e dos controllers.

| Aspecto | Situação no backend | Impacto no frontend |
|---|---|---|
| Domínio | Finanças pessoais: transações (6 formas de pagamento), cartões com faturas/rotativo/encargos/limite, parcelas com cobertura FIFO, splits com contatos, resumo mensal, "quem me deve", investimentos. | Muitas telas de **formulário** (compra parcelada, split por item/contato, pagamento parcial de fatura) e de **visão** (fatura, resumo, gráficos). Perfil "dashboard autenticado". |
| Uso típico | Lançamento rápido no dia a dia (no celular, na hora da compra) + conferência de fatura/resumo (mais confortável em tela grande). | O lançamento rápido pede **mobile excelente**; a conferência funciona bem em web. |
| Planos | `basic` < `intermediate` < `premium`; cartões exigem `intermediate`; contatos/splits e OCR exigem `premium`. Plano é só atributo (sem cobrança no sistema hoje). | UI condicional por plano; sem compra in-app por enquanto (se surgir, vira tema de loja — ver §6). |
| Auth | Firebase. Backend aceita **Firebase ID Token** (Bearer) em toda rota; cria o usuário no primeiro acesso (`findOrCreate`). ✅ Login, refresh e reset de senha são **só no cliente** (SDK Firebase, C4): `POST /auth/login`, `/auth/forgot-password` e `/auth/reset-password` foram removidos; ficam `POST /v1/auth/register` (checa o documento antes de criar a conta) e `POST /v1/auth/logout` [fato]. | O cliente usa o **SDK do Firebase** (web/nativo), que renova o token sozinho; login Google/Apple só existe no SDK do cliente. |
| Ações sensíveis | `DELETE /users/me` exige login recente (`auth_time` ≤ 5 min → senão 401 `REAUTH_REQUIRED`) e body `{ "confirmation": "EXCLUIR" }` (D36). | Fluxo de **reautenticação** no cliente (popup/credential) antes de excluir a conta. |
| Logout | `POST /auth/logout` revoga refresh tokens no Firebase = **sai de todos os dispositivos** [fato]. | UX precisa distinguir "sair deste aparelho" (só SDK local) de "sair de todos" (endpoint). |
| LGPD | Exclusão imediata e definitiva (D35–D39); exportação 🔜; **revogação do Sign in with Apple 🔜 "pendente até definir o frontend"** (business-rules §9). | Este documento precisa fechar essa pendência (§6.5). |
| NF-e 🔜 | OCR de nota (premium) via fila BullMQ, stub; SEFAZ como integração futura. | Câmera/QR/código de barras no cliente. Ver §3.3: o **QR da NFC-e** já traz a URL de consulta na SEFAZ — muitas vezes nem precisa de OCR. |
| Notificações 🔜 | WhatsApp (Meta Cloud API) planejado, fail-open, via fila. | Push (FCM/APNs/Web Push) seria **canal adicional**, não substituto obrigatório. |
| i18n | pt-BR padrão, en, es; resolve idioma por header `x-lang` e `Accept-Language` [fato, `app.module.ts`]. | Front com os mesmos 3 idiomas; mandar `x-lang`. |
| API | ✅ REST em **`/v1/...`** (versionamento por URI do Nest; `/health` sem versão). Swagger em `/docs` ligado em development/staging/homologation e **desligado em production** (`APP_ENV`). CORS por **lista** `CORS_ORIGINS` (`https://` em ambiente implantado), `credentials: false`. Erro com `code` estável (`{ statusCode, code, message, error, details? }`). `openapi.json` versionado na raiz do repo, conferido no CI [fato, `src/app.setup.ts`, `api-contract.md`]. | O client tipado é gerado do `openapi.json` do repositório, não do `/docs` de produção; o front traduz erros pelo `code`. |
| Dinheiro e datas | ✅ Na API, dinheiro é **inteiro em centavos** com sufixo `Cents` (`totalAmountCents`), exceto `averagePrice` de ativo (reais, até 6 casas — C15); datas de calendário `YYYY-MM-DD` (no fuso `APP_TIMEZONE`), mês `YYYY-MM`, instantes ISO 8601 UTC. | Formatação/parse de moeda e data num pacote compartilhado (web e mobile). |

**Projetos irmãos em `../`** [fato]: não existe frontend do FinTrack. Há `degustai` (Next 15 + React 19), `formmo` (Next 15), `compette` (monorepo pnpm/turbo com `apps/web` em Next 15 e `packages/domain`, `packages/db`), `quitte` (Astro) e `fintrackOS-backend1` (cópia antiga do backend). Ou seja, **o autor já tem experiência com o ecossistema React/Next e com monorepo pnpm+turbo**; não há sinal de Angular, React Native ou Flutter.

---

## 2. Pergunta 1 — Alcance de plataforma

### 2.1 Opções

- **(a) Só web responsivo** — SPA acessada no navegador.
- **(b) Web + PWA instalável** — a mesma SPA com manifest + service worker; instala na tela inicial.
- **(c) Web + app Android/iOS** — nas lojas, por um destes caminhos:
  - **c1. Expo/React Native** com web separada em monorepo (pacotes compartilhados de API, domínio, i18n, hooks de dados);
  - **c2. Expo "universal"** (Expo Router renderiza também web via `react-native-web`) — uma base só;
  - **c3. Capacitor** (ou Ionic) embrulhando o app web existente, com plugins nativos;
  - **c4. Flutter** (só comparação);
  - **c5. "PWA primeiro, mobile depois"** — (b) agora, depois c1 ou c3.

### 2.2 Fatos relevantes de 2026 (com fontes)

- **Web Push no iOS** funciona desde o iOS 16.4, **só para web app adicionado à tela de início** e com permissão pedida após um toque do usuário; um site numa aba comum do Safari não recebe push [verificar — fontes secundárias: [MagicBell](https://www.magicbell.com/blog/pwa-ios-limitations-safari-support-complete-guide), [MobiLoud](https://www.mobiloud.com/blog/progressive-web-apps-ios), [Forrester](https://www.forrester.com/blogs/web-push-comes-to-ios-but-web-apps-are-still-second-class/)]. Não há prompt automático de instalação no iOS; o usuário precisa usar "Compartilhar → Adicionar à Tela de Início". Monterail relata que no iOS 26 sites adicionados à tela de início abrem como web app por padrão ([Monterail](https://www.monterail.com/blog/pwa-for-apple-ios)) [verificar].
- **União Europeia**: desde o iOS 17.4, por causa da DMA, web apps da tela de início na UE viram atalho para o navegador, **sem push** ([Engadget](https://www.engadget.com/apple-explains-why-web-apps-will-no-longer-work-on-european-ios-devices-112527267.html), [The Register](https://www.theregister.com/2024/02/16/apple_web_apps/)); houve recuo anunciado em 2024 ([GSMArena](https://www.gsmarena.com/apple_backtracks_wont_remove_progressive_web_apps_in_the_eu_after_all-news-61836.php)) e as fontes divergem sobre o estado atual [verificar]. **Irrelevante se o público é Brasil**, mas pesa se o app mira usuários na UE (o backend já fala en/es).
- **Expo/React Native**: SDK 56 (maio/2026) com RN 0.85 + React 19.2; SDK 57 com RN 0.86; SDK 58 em beta. Desde o SDK 55 só existe a **New Architecture** ([Expo SDK 56](https://expo.dev/changelog/sdk-56), [SDK 57](https://expo.dev/changelog/sdk-57), [New Architecture](https://docs.expo.dev/guides/new-architecture)).
- **Exclusão de conta na loja Apple**: app que permite criar conta tem de permitir **iniciar a exclusão dentro do app** (desde 30/06/2022); app com Sign in with Apple deve **revogar os tokens** via REST API da Apple (`POST /auth/revoke`) na exclusão; sem token em mãos, deve-se excluir mesmo assim, e é aceitável pedir novo login na hora da exclusão para obter um código ([Apple TN3194](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple), [Revoke tokens](https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens), [fórum Apple 707364](https://developer.apple.com/forums/thread/707364)). O Google Play também exige exclusão no app **e** um link web para pedir exclusão (Data safety) [opinião/conhecimento — conferir a política vigente do Play Console].
- **Login social em app iOS (guideline 4.8)**: desde 2024 a Apple exige uma opção de login "equivalente em privacidade", e não especificamente Sign in with Apple; na prática revisores ainda costumam pedir o Sign in with Apple quando há Google ([fórum Apple 765145](https://developer.apple.com/forums/thread/765145), [WorkOS](https://workos.com/blog/apple-app-store-authentication-sign-in-with-apple-2025)) [verificar no texto oficial das guidelines]. **Decisão prática [opinião]: se houver app iOS com Google, ofereça Apple também** — é o caminho que não gera rejeição.
- **Firebase + Apple**: o SDK iOS do Firebase tem `revokeToken(withAuthorizationCode:)`; o React Native Firebase expõe `revokeToken` (nativo) e `revokeAccessToken` (só web) ([RNFirebase revokeToken](https://reference.rnfirebase.io/_react-native-firebase/auth/revokeToken.html), [revokeAccessToken](https://reference.rnfirebase.io/_react-native-firebase/auth/revokeAccessToken.html)). No **JS web**, obter o `authorizationCode` da Apple depois do popup não é direto ([discussão firebase-ios-sdk #10565](https://github.com/firebase/firebase-ios-sdk/discussions/10565)) [verificar].
- **Câmera/QR na web**: `getUserMedia` funciona em Safari iOS e Chrome Android (HTTPS). A API nativa `BarcodeDetector` existe no Chrome/Android mas **não** no Safari [opinião/conhecimento — verificar no caniuse]; bibliotecas JS/WASM (ZXing, zbar-wasm) cobrem os dois. Leitura de QR na web é viável; código de barras do DANFE (CODE-128 da chave de 44 dígitos) e foto com OCR são mais frágeis no navegador.

### 2.3 Matriz comparativa de plataformas

Escala: ●●● bom · ●● aceitável · ● fraco. Custos em **ordem de grandeza** [opinião], para 1 dev full-stack que já conhece React.

| Critério | (a) Web responsivo | (b) Web + PWA | (c1) Web React + Expo (monorepo) | (c2) Expo universal (uma base) | (c3) Web + Capacitor | (c4) Flutter |
|---|---|---|---|---|---|---|
| Custo de construção (MVP) | ●●● 1 dev | ●●● 1 dev (+~1 semana p/ PWA) | ●● 1 dev, ~1,6–1,8× a web (telas de UI escritas 2×; API/domínio/i18n/hooks compartilhados) | ●● 1 dev, ~1,2–1,4×; UI web "menos web" (dashboards, tabelas, gráficos) | ●●● 1 dev, ~1,1–1,2× a web | ● reescreve tudo em Dart; nada compartilha com o ecossistema TS do backend |
| Manutenção | ●●● 1 deploy | ●●● 1 deploy (+ cuidado com cache do SW) | ●● 2 apps, 1 contrato; upgrades anuais de Expo/RN | ●● 1 app, mas bugs específicos de RN-web | ●● 1 base + projetos nativos Xcode/Gradle e plugins | ● stack separada |
| Câmera / QR NFC-e | ●● via navegador (QR ok; OCR de foto: upload) | ●● idem, com app "instalado" | ●●● `expo-camera` com leitura nativa de código | ●●● no mobile; ●● na web | ●●● plugin nativo de scanner (ML Kit) | ●●● |
| Push | ● só e-mail/WhatsApp | ●● Android ok; iOS só se instalado na tela inicial; UE [verificar] | ●●● FCM/APNs (expo-notifications) + Web Push na web | ●●● | ●●● plugin de push (FCM/APNs) | ●●● |
| Login Google/Apple/e-mail | ●●● SDK Firebase JS (popup/redirect) | ●●● idem (redirect em standalone iOS tem arestas [verificar]) | ●●● nativo (`@react-native-firebase` ou credential nativa) | ●●● | ●● plugin de auth nativa + Firebase JS; integração tem arestas conhecidas | ●●● |
| Exigências de loja (exclusão no app, revogação Apple, privacidade) | n/a | n/a (sem loja) | ●● obrigatórias; revogação Apple viável no cliente | ●● idem | ●● idem | ●● idem |
| Offline | ● | ●● cache de leitura + fila de lançamentos (exige idempotência — §6.7) | ●●● armazenamento local nativo | ●●● | ●● | ●●● |
| Desempenho / sensação nativa | ●● | ●● | ●●● | ●●(mobile)/●●(web) | ●● (WebView; bom para formulários, inferior em listas longas/gestos) | ●●● |
| Distribuição / descoberta | URL; sem loja | URL + "instalar" (Android fácil; iOS manual) | Lojas (Apple US$ 99/ano; Google Play taxa única de US$ 25 — [verificar]) + review a cada release; OTA (EAS Update) para JS | idem | Lojas + review; live update possível | Lojas |
| Risco de rejeição/atraso | — | — | médio (review Apple) | médio | **maior** [opinião]: app que é "só um site embrulhado" arrisca a guideline 4.2 (funcionalidade mínima) se não tiver recursos nativos | médio |
| Reaproveitamento com o que o dev já sabe | ●●● | ●●● | ●● React sim, RN aprende-se rápido | ●● | ●●● | ● |

### 2.4 Leitura da matriz [opinião]

- **(a) puro** é insuficiente para o caso "lançar compra na hora": sem atalho na tela inicial nem push. Serve só como passo zero.
- **(b) PWA** cobre ~80% do valor com custo quase zero a mais: atalho na tela inicial, abertura rápida, cache de leitura, push no Android e (instalado) no iOS, QR da NFC-e pela câmera. O ponto fraco é a **descoberta/instalação no iOS** e o push condicionado à instalação.
- **(c)** compensa quando: (i) o público-alvo espera "baixar na loja"; (ii) push confiável no iOS é central (lembrete de vencimento de fatura); (iii) o scanner de NF-e for diferencial do premium. Entre os caminhos:
  - **c1 (Expo + web React separada)** dá a melhor experiência nas duas pontas, com compartilhamento real de API client, tipos, validação (zod), regras de formatação de dinheiro/data, i18n e hooks de dados (TanStack Query). Só a camada de UI é escrita duas vezes.
  - **c2 (Expo universal)** economiza código, mas o lado web (dashboard com tabelas, gráficos, atalhos de teclado, layouts largos) fica abaixo de uma SPA web dedicada; bom se o web for secundário.
  - **c3 (Capacitor)** é o atalho mais barato para estar nas lojas a partir da PWA; bom como **ponte**, mas a sensação nativa e o risco de review são piores, e login nativo + Firebase JS exige cuidado.
  - **c4 (Flutter)** não se paga aqui: nada compartilha com o TypeScript do backend nem com a web React, e não há experiência prévia.

---

## 3. Pergunta 2 — Framework do front web

### 3.1 Perfil do app web

Dashboard autenticado; SEO irrelevante, exceto **landing page** (que pode ser site separado — Astro, como em `quitte`, ou páginas estáticas). Consome API REST NestJS com Swagger. Formulários complexos (compra parcelada no cartão, split por itens/contatos, pagamento parcial de fatura), gráficos, i18n pt-BR/en/es, PWA, e possível reaproveitamento com mobile.

### 3.2 Matriz comparativa de frameworks

| Critério | **Angular** (standalone + signals) | **Next.js** (App Router, SSR) | **Next.js `output: 'export'`** (SPA estática) | **React + Vite** (SPA) |
|---|---|---|---|---|
| Encaixe "dashboard autenticado" | ●●● feito para isso (router, forms, DI, HttpClient embutidos) | ●● SSR pouco útil: dados dependem do token Firebase, que vive no cliente; levar o token ao servidor exige cookie de sessão (`createSessionCookie`) ou proxy — complexidade extra | ●●● comporta-se como SPA ([Next static exports](https://nextjs.org/docs/app/guides/static-exports)) | ●●● |
| Restrições | — | precisa de servidor Node/edge | sem rotas dinâmicas sem `generateStaticParams`, sem middleware, Route Handlers só GET estático, `next/image` exige loader próprio ([docs](https://nextjs.org/docs/app/guides/static-exports)) — contornável com query params/rotas client-side, mas atrito constante [opinião] | nenhuma relevante |
| Client tipado a partir do OpenAPI | ●●● `openapi-generator` (typescript-angular) ou `ng-openapi-gen` | ●●● `orval` / `openapi-typescript` + `openapi-fetch` / `@hey-api/openapi-ts` | ●●● idem | ●●● idem; `orval` gera hooks TanStack Query prontos |
| Formulários complexos | ●●● Reactive Forms (FormArray para parcelas/itens de split) | ●●● react-hook-form + zod | ●●● | ●●● |
| Validação compartilhada com mobile | ● (Angular não roda em RN) | ●●● zod em pacote comum | ●●● | ●●● |
| Gráficos | ●● ngx-charts, ECharts (ngx-echarts) | ●●● Recharts, Nivo, ECharts, visx | ●●● | ●●● |
| i18n pt-BR/en/es | ●●● `@angular/localize` (build por idioma) ou Transloco (runtime) | ●● next-intl (ótimo com SSR; em export fica client-side) | ●● | ●●● i18next/react-i18next — **mesma lib no Expo** |
| PWA | ●●● `@angular/pwa` oficial | ●● sem suporte oficial; plugins da comunidade (Serwist) | ●● idem | ●●● `vite-plugin-pwa` (Workbox) maduro |
| Reaproveitamento com React Native/Expo | ● quase nada além de tipos gerados | ●●● hooks, estado, zod, i18n, client | ●●● | ●●● |
| Curva de aprendizado (para quem já usa Next/React) | ● nova stack (RxJS, DI, signals) | ●●● já conhecido; mas RSC/caching do App Router são fonte comum de bugs [opinião] | ●●● | ●●● a mais simples |
| Ecossistema | ●● coeso, menor; "tudo incluído" | ●●● | ●●● | ●●● (escolher router/estado: TanStack Router/Query) |
| Hospedagem | estático (CDN; custo ~0) | Vercel/Node: custo por uso e mais uma peça para operar | estático (custo ~0) | estático (custo ~0) |
| Testes | Jest/Vitest + Testing Library; Playwright | Vitest + RTL; Playwright; testar Server Components é mais chato | Vitest + RTL; Playwright | Vitest + RTL; Playwright; MSW mockando a API gerada |
| Afinidade com o backend NestJS | ●●● Nest é inspirado em Angular (DI, decorators, módulos) — familiar | ●● | ●● | ●● |

### 3.3 Leitura [opinião]

- **Angular** é tecnicamente excelente para este tipo de app e conversa bem com o estilo NestJS, mas **fecha a porta do compartilhamento com React Native** e é uma stack nova para o autor. Só faz sentido se a decisão for "web apenas, para sempre" ou "mobile em Capacitor" — e mesmo assim o histórico do autor favorece React.
- **Next.js com SSR** resolve um problema que este app não tem (SEO/TTFB em páginas públicas) e cria outros (sessão Firebase no servidor, custo e operação de runtime Node, interação RSC × bibliotecas client-only como Firebase Auth e gráficos). Para a **landing**, um site estático separado é mais simples.
- **Next.js em export estático** vira uma SPA com regras a mais (rotas dinâmicas, middleware, imagens). Vale só se o autor quiser manter o mesmo framework dos outros projetos (`degustai`, `formmo`, `compette`) por familiaridade/padronização.
- **React + Vite** é o mais direto para SPA autenticada + PWA, com o melhor caminho de reaproveitamento para Expo. Stack sugerida: Vite + React 19 + TypeScript strict, **TanStack Router** (rotas tipadas) + **TanStack Query** (cache de servidor, retry, invalidação), **react-hook-form + zod**, **i18next**, **orval** ou **@hey-api/openapi-ts** sobre o OpenAPI, UI com Tailwind + shadcn/ui (ou Mantine), gráficos com Recharts/ECharts, `vite-plugin-pwa`, Vitest + Testing Library + MSW + Playwright.

### 3.4 Scanner de NF-e (vale para qualquer escolha)

- **NFC-e (cupom de varejo)**: o QR code contém a **URL de consulta na SEFAZ com a chave de acesso**. O cliente só precisa ler o QR e enviar a URL/chave ao backend → o backend busca/parseia na SEFAZ (job na fila). **Funciona bem até em PWA** [opinião].
- **NF-e (DANFE)**: código de barras CODE-128 com a chave de 44 dígitos; leitura no navegador é possível mas menos robusta; nativo (ML Kit/Vision) é bem melhor.
- **Foto + OCR** (nota sem QR legível): upload de imagem → fila `OCR_QUEUE`. Funciona em qualquer plataforma (input `capture` na web).
- Conclusão: **o scanner não obriga app nativo no MVP** se o foco for NFC-e via QR; obriga se o diferencial for "aponte para qualquer nota e funciona".

---

## 4. Combinações recomendadas

### Combinação A — **React + Vite PWA agora → Expo depois, em monorepo** (recomendada)

- **Fase 1 (MVP web+PWA)**: monorepo pnpm + turbo (mesmo modelo do `compette`): `apps/web` (Vite SPA + PWA), `packages/api-client` (gerado do OpenAPI), `packages/domain` (zod, dinheiro em centavos, datas `YYYY-MM-DD`, regras de exibição), `packages/i18n` (pt-BR/en/es), `packages/query` (hooks TanStack Query). Login Firebase JS: e-mail/senha + Google. **Sem Apple** (não é exigido fora do app iOS). Lançamento rápido, cartões/faturas, resumo, splits. QR da NFC-e pela câmera se o OCR entrar.
- **Fase 2 (mobile)**: `apps/mobile` com Expo (Expo Router, EAS Build/Update), reaproveitando `api-client`, `domain`, `i18n`, `query`. Adiciona **Sign in with Apple** (+ revogação no cliente), push FCM/APNs, scanner nativo, exclusão de conta no app (já existe no backend).
- Prós: menor custo inicial; valida o produto com 1 deploy estático; compartilhamento real na fase 2; stack que o autor conhece; nenhuma decisão irreversível.
- Contras: UI escrita duas vezes na fase 2; até a fase 2, push no iOS só para quem instalar a PWA; sem presença nas lojas.

### Combinação B — **Expo universal desde o início** (mobile-first)

- **Fase 1**: um app Expo (Expo Router) publicado nas lojas **e** exportado para web.
- **Fase 2**: se o web ficar limitado para dashboards, criar `apps/web` dedicado reaproveitando os mesmos pacotes.
- Prós: lojas desde o dia 1; push/câmera/login nativo cedo; uma base de UI.
- Contras: MVP mais lento (contas de loja, review, Apple Sign in, revogação, políticas de privacidade, builds); web de dashboard inferior; curva de RN.
- Escolha esta se o público espera "baixar o app" e o uso é majoritariamente celular.

### Combinação C — **React + Vite PWA → Capacitor** (ponte barata para as lojas)

- **Fase 1**: igual à A.
- **Fase 2**: embrulhar `apps/web` com Capacitor; plugins para push, scanner (ML Kit) e login nativo (Google/Apple) + Firebase.
- Prós: chega às lojas com ~10–20% de esforço extra; uma única UI.
- Contras: sensação de WebView; risco de review (4.2) se parecer "site embrulhado"; integração login nativo ↔ Firebase JS tem arestas; migrar para nativo depois é praticamente reescrever a UI.

(Para comparação: **Angular + Capacitor** seria a variante C com Angular — viável, mas sem caminho para RN e com curva nova. **Flutter** foi descartado pelos motivos da §2.4.)

---

## 5. Recomendação

**Combinação A: React + Vite (SPA) com PWA agora, em monorepo com pacotes compartilhados; Expo na fase 2, quando o produto estiver validado ou quando push/scanner nativo/presença em loja virarem requisito.** [opinião]

Por quê:
1. **Custo**: 1 dev entrega web + "app instalável" com um único deploy estático (custo de hospedagem ~0), sem contas de loja, sem review, sem Sign in with Apple na fase 1.
2. **Encaixe técnico**: app autenticado tipo dashboard não ganha nada com SSR; Vite + TanStack Query/Router + react-hook-form/zod resolvem exatamente formulários complexos, cache de servidor e rotas tipadas.
3. **Caminho para mobile**: React/TypeScript maximiza o que o Expo reaproveita (client gerado, zod, i18next, hooks de dados, formatação de dinheiro/data). Angular e Flutter fecham essa porta; Next SSR adiciona complexidade sem retorno.
4. **Familiaridade**: os projetos irmãos mostram domínio de React/Next e monorepo pnpm+turbo.
5. **Reversível**: se as respostas da §7 indicarem "mobile é o produto" (público que só usa celular, push de vencimento é central, scanner é o diferencial do premium), troca-se para a **Combinação B** sem perder o backend nem os pacotes.

Se o autor preferir manter **Next.js** por padronização com os outros projetos, a alternativa aceitável é **Next.js com `output: 'export'`** (SPA estática) — nunca SSR para a área logada.

---

## 6. Implicações para o backend

Os itens marcados ✅ foram feitos na fase Contrato da API v1 (2026-11-29); o texto original abaixo de cada um fica como registro da análise. Os demais continuam abertos e cada um vira item próprio (com consulta aos guardiões `architect`/`integration-guard`/`security-reviewer` conforme o caso).

### 6.1 CORS
> ✅ Feito (C10/C18): `CORS_ORIGINS` (lista por vírgula; `CORS_ORIGIN` aceito como alias legado), sem `*`, só `https://` e obrigatória em ambiente implantado (boot falha sem ela), `credentials: false`, métodos/headers explícitos, `Retry-After` exposto. Em development, padrão `http://localhost:5173` e `http://localhost:3000`.


- Hoje: `origin: process.env.CORS_ORIGIN ?? 'http://localhost:3000'` — **uma única origem** [fato]. Vite usa porta 5173 por padrão (o padrão atual pressupõe Next na 3000).
- Necessário: **lista de origens** por env (produção, preview, localhost), validada no boot; nunca `*` com `credentials`.
- `credentials: true` só é necessário com cookies. Com Bearer token (recomendado), pode ser `false` — reduz superfície [opinião].
- **Capacitor** (Combinação C) envia origens próprias (`capacitor://localhost` no iOS, `https://localhost` no Android) [verificar na doc do Capacitor]; **React Native/Expo nativo não usa CORS**.

### 6.2 Client gerado a partir do Swagger
> ✅ Feito (C11/C12): `openapi.json` versionado na raiz, gerado por `npm run openapi:export` sem conectar em serviços e conferido no CI; `operationId` = `Controller_método` (ex.: `Cards_findAll`); `enumName` nos enums; corpo de erro tipado (`ApiErrorResponseDto`); teste de contrato e2e valida as respostas reais contra o documento. 🔜 `oasdiff breaking` no CI fica para depois do primeiro cliente.
>
> ✅ Feito (C21–C28, spec `docs/specs/2026-12-08-limites-no-schema.md`, 2026-12-25): o front **gera a validação dos formulários a partir do `openapi.json`** — body, query e path publicam exatamente os limites que a API valida (`maxLength`/`minLength`, `minimum`/`maximum`, `maxItems`, `pattern`, `format: uuid|email|date`, `multipleOf`, `nullable` onde `null` = omitir), travado por teste no CI (`api-contract.md` §5/§8). O que o schema não expressa (dígito verificador de CPF/CNPJ, `confirmation: "EXCLUIR"`) vem na `description` do campo e o servidor continua sendo a autoridade (o front trata o 400 `VALIDATION_FAILED`). **Atenção (C23)**: `averagePrice`/`currentQuantity` de ativo têm `multipleOf: 0.000001`; o validador gerado precisa de tolerância de precisão (Ajv `multipleOfPrecision: 6` ou equivalente no zod gerado), senão rejeita valores válidos como `885.7` por erro de float. Além disso, o front deve **arredondar** esses decimais de ativo para 6 casas antes de enviar: o servidor conta as casas de `String(n)`, então `0.1 + 0.2` (`0.30000000000000004`) → 400. **No PATCH**, `nullable` significa que `null` **limpa** o campo — só `phone` de contato e `category` de transação. O `oasdiff breaking` já roda no CI desde 2026-12-08 (`api-contract.md` §10).

- Swagger fica **desligado em produção** [fato] → exportar `openapi.json` no CI a partir do app (script que cria o documento sem `listen`), versionado como artefato/pacote consumido pelo front.
- Ajustes recomendados no documento: `operationIdFactory` (hoje sai `CardsController_create`; melhor `cards.create`/`createCard`), `enumName` nos enums (evita enums duplicados inline no client), respostas de erro tipadas (corpo padrão de erro com código de `ErrorMessages`).
- **Teste de contrato no CI**: diff do `openapi.json` contra a versão publicada (ex.: `oasdiff breaking`) para barrar mudanças que quebram clientes — essencial quando houver apps nas lojas (§6.6).

### 6.3 Autenticação, refresh e sessão
> ✅ Decidido e feito (C4/C17): todo login, refresh e reset de senha no cliente (SDK Firebase); `POST /auth/login`, `/auth/forgot-password`, `/auth/reset-password` e o cliente REST do Firebase foram removidos do backend. `POST /v1/auth/register` continua (documento checado antes de criar a conta; o front faz login pelo SDK depois); conta Google/Apple nasce no 1º acesso sem documento e o titular informa depois em `PATCH /v1/users/me`.

- Recomendação: **todo login no cliente via SDK do Firebase** (e-mail/senha, Google, Apple), que renova o ID token sozinho (`getIdToken()`); o backend continua só verificando o Bearer e criando o usuário no 1º acesso.
- `POST /auth/login` devolve `refreshToken` mas **não há endpoint de refresh** [fato] → ou se cria `POST /auth/refresh` (proxy para `securetoken.googleapis.com`), ou se declara `/auth/login`/`/auth/register` legado e o cliente usa o SDK. Decisão do usuário/architect; o uso do SDK é o caminho padrão do Firebase [opinião].
- Interceptor no cliente: em 401, forçar `getIdToken(true)` uma vez e repetir; em 401 `REAUTH_REQUIRED`, abrir reautenticação; em 503 `AUTH_PROVIDER_UNAVAILABLE`, **não deslogar** (o backend já classifica assim).
- `POST /auth/logout` revoga **todos** os dispositivos [fato] — expor como "sair de todos" e usar `signOut()` local para o "sair" comum.
- **Rate limit por IP** em `/auth/*` (5/min no login) [fato]: em redes móveis com CGNAT muitos usuários compartilham IP; se o login passar ao SDK do cliente, esse limite deixa de ser gargalo; se continuar no backend, reavaliar a chave do throttle.
- Token no navegador (IndexedDB do Firebase) é exposto a XSS → **CSP estrita no front**, sem `dangerouslySetInnerHTML` [opinião].

### 6.4 Push (FCM)
- Novo módulo `devices`/`push-tokens`: tabela `(user_id, token, platform, locale, last_seen_at)` com `ON DELETE CASCADE` (cumpre D35/D37 automaticamente), `POST /devices` e `DELETE /devices/:token` (no logout local), limpeza de tokens inválidos devolvidos pelo FCM.
- Envio via **fila BullMQ** (fail-open, como o WhatsApp); FCM HTTP v1 usa a mesma conta de serviço do Firebase Admin — o SDK Admin já presente tem `messaging()`.
- Web Push (PWA) também passa pelo FCM (chave VAPID no front). Documentar em `integrations.md` quando implementar.
- Pergunta de produto: push **substitui** ou **complementa** o WhatsApp? (§7).

### 6.5 Revogação do Sign in with Apple (pendência de business-rules §9)
- **Só é obrigatória se houver app iOS com Sign in with Apple** (Combinação A: fase 2; B: fase 1; web-only: não se aplica).
- Opção 1 — **no cliente** [recomendada, opinião]: o D36 já exige login recente para excluir; no app iOS a reautenticação com Apple fornece um `authorizationCode` novo → o app chama `revokeToken` do Firebase (`@react-native-firebase/auth` / SDK iOS) **antes** de `DELETE /users/me`. Backend não muda; zero segredo novo. Risco: se o app falhar entre revogar e excluir, o usuário fica com o vínculo Apple revogado e a conta ainda existente (inofensivo: no próximo login Apple, novo consentimento).
- Opção 2 — **no backend**: o cliente envia o `authorizationCode` no body do `DELETE /users/me`; o backend troca por token e chama `POST https://appleid.apple.com/auth/revoke` com *client secret* JWT assinado pela chave `.p8` → nova integração (timeout, retry no job `account-purge`, segredo `.p8` em env), muda o DTO (`forbidNonWhitelisted`) e a spec de exclusão. Mais robusto (revogação garantida pelo job), mais caro.
- Em ambos: a Apple aceita concluir a exclusão mesmo sem token ([TN3194](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple)).

### 6.6 Versionamento e compatibilidade com apps nas lojas
> ✅ Feito (C1/C13): rotas em `/v1/...` (`enableVersioning` por URI, padrão `1`; `/health` sem versão). Política: dentro de `/v1` só mudanças aditivas; quebra → `/v2` da rota e a v1 marcada `deprecated` (`api-contract.md` §10). `GET /app-config` e `X-App-Version` continuam 🔜.

- Hoje **não há versionamento** de rota nem prefixo global [fato]. Apps nas lojas ficam semanas/meses em versões antigas.
- Recomendado **antes do primeiro app publicado** (enquanto não há cliente, é grátis): `app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' })` (rotas `/v1/...`) **ou** compromisso formal de mudanças só aditivas + header de versão. [opinião: URI `/v1` é o mais simples de operar].
- Regras de contrato: nunca remover/renomear campo de resposta; campo novo de request sempre opcional; **cuidado com `forbidNonWhitelisted`** — remover um campo de um DTO faz clientes antigos que ainda o enviam receberem **400**; o client gerado deve tolerar valores de enum desconhecidos (ex.: nova forma de pagamento).
- `GET /app-config` (público) com `minSupportedVersion` por plataforma para forçar atualização quando inevitável; clientes enviam `X-App-Version`/`X-Platform` (útil também em log, sem PII).

### 6.7 Offline e idempotência
- Fila de lançamentos offline (PWA ou app) reenvia em caso de rede instável → `POST /transactions`, `POST /splits` e pagamentos de fatura precisam de **`Idempotency-Key`** (header, guardado por usuário com TTL) para não duplicar compras. Hoje não existe [fato: nenhuma referência no código].
- Respostas 409 `CONCURRENT_UPDATE` já existentes devem ser tratadas no cliente como "tente de novo".

### 6.8 Deep links e e-mails
- Reset de senha: o Firebase envia link com `oobCode`; ✅ o fluxo é do SDK no cliente (`POST /auth/reset-password` foi removido, C4). O **action URL** do e-mail deve apontar para uma rota do front (web) e, com app, para **Universal Links/App Links** — exige `/.well-known/apple-app-site-association` e `/.well-known/assetlinks.json` no domínio do front.
- Notificações (push/WhatsApp) devem levar a telas específicas (ex.: fatura que vence amanhã) → convenção de rotas estável entre web e app.

### 6.9 Outros
- **i18n**: enviar `x-lang` (o backend já resolve por ele e por `Accept-Language`) [fato].
- **Upload para OCR** (fase do OCR): URL assinada de storage em vez de upload pelo Nest; compressão da imagem no cliente; payload da fila só com referências (regra já existente em `integrations.md`).
- **Exclusão de conta**: o Google Play pede também um **link web** para solicitar exclusão → a SPA precisa de uma rota pública explicando/permitindo a exclusão [verificar política vigente].
- **Exportação de dados** (LGPD, 🔜): o formato (JSON/CSV para download) depende do front — vale planejar junto.

---

## 7. Perguntas que só o usuário pode responder (em ordem de impacto)

| # | Pergunta | Por que muda a decisão |
|---|---|---|
| 1 | **O FinTrack é um produto para o público (vai buscar usuários) ou, por enquanto, uso pessoal/círculo próximo?** | Uso pessoal → PWA basta por muito tempo; produto público → presença em loja e confiança de "app baixado" pesam, aproximando a Combinação B. |
| 2 | **Quem constrói e por quanto tempo? (só você, part-time? equipe?) e qual o prazo do 1º lançamento?** | 1 dev com prazo curto → A (um deploy, sem lojas). Equipe com alguém de mobile → B ou A com fase 2 em paralelo. |
| 3 | **O uso principal será no celular (lançar na hora) ou no computador (conferir fatura/resumo)?** | Celular dominante + iOS → B (ou A com fase 2 cedo). Computador relevante → web dedicada (A), não Expo universal. |
| 4 | **O scanner de NF-e precisa estar no MVP? Basta o QR da NFC-e (cupom) ou precisa ler DANFE/foto de qualquer nota?** | QR da NFC-e → funciona em PWA. DANFE/foto robusta → scanner nativo, puxa o mobile para a fase 1. |
| 5 | **Notificações (vencimento de fatura, quem me deve) são essenciais? Por push, WhatsApp ou ambos?** | Push confiável no iOS só com app nativo (ou PWA instalada). Se WhatsApp for o canal principal, a pressão por app nativo cai muito. |
| 6 | **Quais logins no lançamento: e-mail/senha, Google, Apple?** | Apple só é necessário (na prática) com app iOS que oferece Google; define quando resolver a revogação Apple (§6.5) e se `/auth/login` do backend continua. |
| 7 | **Público fora do Brasil (en/es, UE)?** | UE: PWA no iOS sem standalone/push [verificar] → força app nativo para esse público. |
| 8 | **Há orçamento/disposição para contas de loja (Apple ~US$ 99/ano; Google taxa única) e para o processo de review/privacidade?** | Sem isso, só A/web. |
| 9 | **Planeja cobrar o plano (premium) dentro do app?** | Venda de assinatura digital dentro de app iOS/Android normalmente exige compra in-app da loja (com comissão) [verificar regras vigentes por país]; muda modelo de cobrança e reforça vender pela web. |
| 10 | **Tem preferência forte por manter Next.js (padronização com seus outros projetos) ou aceita React + Vite?** | Define entre a recomendação (Vite) e a alternativa aceitável (Next `output: 'export'`); Angular só entra se houver motivo forte (ex.: equipe Angular). |
| 11 | **Offline é requisito (lançar sem sinal e sincronizar depois)?** | Exige `Idempotency-Key` no backend (§6.7) e fila local; favorece nativo se for central. |
| 12 | **Landing page faz parte deste projeto ou é site separado?** | Única razão real para SSR/SSG; separada (Astro/estático) mantém o app como SPA pura. |

---

## 8. Próximos passos sugeridos (após as respostas)

1. Registrar a decisão de plataforma/framework em `architecture.md` (e fechar a pendência Apple em `business-rules.md` §9 com a opção escolhida em §6.5).
2. ✅ Itens de backend independentes do front, de baixo custo e que convém fazer **antes** de qualquer cliente: lista de origens CORS, export do `openapi.json` no CI + `operationIdFactory`/`enumName`, decisão sobre `/auth/login` × SDK no cliente, versionamento `/v1` — feitos na fase Contrato da API v1.
3. Itens que dependem da fase: `Idempotency-Key` (offline), módulo de push, revogação Apple, `/.well-known/*`, `GET /app-config`.

---

### Fontes

- Expo: [SDK 56](https://expo.dev/changelog/sdk-56), [SDK 57](https://expo.dev/changelog/sdk-57), [New Architecture](https://docs.expo.dev/guides/new-architecture)
- Next.js: [Static exports (App Router)](https://nextjs.org/docs/app/guides/static-exports)
- Apple: [TN3194 — exclusão de conta e revogação Sign in with Apple](https://developer.apple.com/documentation/technotes/tn3194-handling-account-deletions-and-revoking-tokens-for-sign-in-with-apple), [Revoke tokens](https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens), [fórum 707364](https://developer.apple.com/forums/thread/707364), [fórum 765145 (guideline 4.8)](https://developer.apple.com/forums/thread/765145), [WorkOS sobre 4.8](https://workos.com/blog/apple-app-store-authentication-sign-in-with-apple-2025)
- Firebase: [Apple com JavaScript](https://firebase.google.com/docs/auth/web/apple), [RNFirebase revokeToken](https://reference.rnfirebase.io/_react-native-firebase/auth/revokeToken.html), [RNFirebase revokeAccessToken](https://reference.rnfirebase.io/_react-native-firebase/auth/revokeAccessToken.html), [discussão firebase-ios-sdk #10565](https://github.com/firebase/firebase-ios-sdk/discussions/10565)
- PWA no iOS: [MagicBell](https://www.magicbell.com/blog/pwa-ios-limitations-safari-support-complete-guide), [MobiLoud](https://www.mobiloud.com/blog/progressive-web-apps-ios), [Monterail](https://www.monterail.com/blog/pwa-for-apple-ios), [Forrester](https://www.forrester.com/blogs/web-push-comes-to-ios-but-web-apps-are-still-second-class/), UE/DMA: [Engadget](https://www.engadget.com/apple-explains-why-web-apps-will-no-longer-work-on-european-ios-devices-112527267.html), [The Register](https://www.theregister.com/2024/02/16/apple_web_apps/), [GSMArena](https://www.gsmarena.com/apple_backtracks_wont_remove_progressive_web_apps_in_the_eu_after_all-news-61836.php)
