import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { isSwaggerEnabled, parseTrustProxy, setupSwagger } from './config';

async function bootstrap() {
  const logger = new Logger('Bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // Atrás de load balancer/proxy, req.ip (usado pelo throttler) precisa vir do X-Forwarded-For.
  const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);
  if (trustProxy !== false) app.set('trust proxy', trustProxy);

  // Versionamento, pipes, filtros, helmet e CORS — antes do Swagger, para o doc já sair em /v1.
  configureApp(app, { server: true });

  const swaggerEnabled = isSwaggerEnabled(process.env);
  if (swaggerEnabled) setupSwagger(app);

  const port = process.env.PORT ?? 3001;
  await app.listen(port);
  logger.log(`Application running on http://localhost:${port}`);
  if (swaggerEnabled) logger.log(`Swagger docs at http://localhost:${port}/docs`);
}

void bootstrap();
