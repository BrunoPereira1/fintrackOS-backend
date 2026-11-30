import { INestApplication, ValidationPipe, VersioningType } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import helmet from 'helmet';
import { ApiErrorFilter } from './common/errors/api-error.filter';
import { validationExceptionFactory } from './common/errors/validation-exception.factory';
import { DeletedUserFilter } from './common/filters/deleted-user.filter';
import { buildCorsOptions, isDeployedEnv, parseCorsOrigins, resolveAppEnv } from './config';

export interface ConfigureAppOptions {
  /** `true` no servidor real (`main.ts`): aplica helmet + CORS. `false` em e2e/export do OpenAPI. */
  server?: boolean;
}

/**
 * Configuração HTTP única da aplicação (C14), compartilhada por `main.ts`, e2e e o script do
 * OpenAPI. Deve ser chamada antes de `app.init()`/`listen()` e antes de gerar o Swagger.
 *  - versionamento por URI com padrão `1` (C1): rotas em `/v1/...`; `health` usa `VERSION_NEUTRAL`;
 *  - `ValidationPipe` global (`whitelist` + `forbidNonWhitelisted` + `transform`) com
 *    `exceptionFactory` de `VALIDATION_FAILED` (C2);
 *  - filtros globais registrados só aqui: `ApiErrorFilter` (corpo com `code`, C2) e
 *    `DeletedUserFilter` (D39);
 *  - `server: true`: helmet, CORS por allowlist (C10/C18) e `enableShutdownHooks()` (SIGTERM →
 *    fecha conexões).
 */
export function configureApp(app: INestApplication, options: ConfigureAppOptions = {}): void {
  if (options.server) {
    // Os defaults do helmet (CSP inclusa) são compatíveis com o Swagger UI do @nestjs/swagger:
    // scripts vêm de arquivos próprios em /docs ('self') e os <style> inline já são permitidos.
    // Em development a API roda em HTTP puro, então não pedimos upgrade para HTTPS
    // (alguns navegadores aplicariam isso até em localhost/IP da rede e quebrariam o /docs).
    const isDeployed = isDeployedEnv(resolveAppEnv(process.env));
    app.use(
      helmet({
        contentSecurityPolicy: {
          directives: { upgradeInsecureRequests: isDeployed ? [] : null },
        },
      }),
    );
    app.enableCors(buildCorsOptions(parseCorsOrigins(process.env)));
    // SIGTERM/SIGINT do orquestrador → app.close() → hooks de shutdown (Postgres, BullMQ e os
    // clientes Redis do cache e do throttler). Só no servidor: e2e/export fecham com app.close()
    // e não devem registrar listeners de sinal no processo do Jest.
    app.enableShutdownHooks();
  }

  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationExceptionFactory,
    }),
  );

  // O Nest consulta os filtros globais do último registrado para o primeiro e usa o primeiro
  // cujo @Catch casa: o DeletedUserFilter (QueryFailedError) vem por último para rodar antes
  // do ApiErrorFilter (@Catch() de tudo). Ambos montam o corpo do contrato (C2).
  const { httpAdapter } = app.get(HttpAdapterHost);
  app.useGlobalFilters(new ApiErrorFilter(httpAdapter), new DeletedUserFilter(httpAdapter));
}
