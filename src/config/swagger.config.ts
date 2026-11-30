import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, OpenAPIObject, SwaggerModule } from '@nestjs/swagger';
import { ApiErrorResponseDto } from '../common/errors/api-error-response.dto';

/** `CardsController.findAll` → `Cards_findAll` (C11: estável e único por operação). */
export const openApiOperationId = (controllerKey: string, methodKey: string): string =>
  `${controllerKey.replace(/Controller$/, '')}_${methodKey}`;

/**
 * Documento OpenAPI da API, usado pelo `/docs` e pelo `npm run openapi:export` (C11). A app já
 * deve ter passado por `configureApp` para os paths saírem com `/v1`.
 */
export function buildOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('FinTrack OS API')
    .setDescription('FinTrack OS Pro Edition — REST API')
    .setVersion('1.0')
    .addServer('/')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'Firebase JWT',
        description: 'Firebase ID Token obtido via autenticação no frontend',
      },
      'firebase-jwt',
    )
    .addTag('auth', 'Autenticação via Firebase')
    .addTag('users', 'Gestão de usuários')
    .addTag('cards', 'Cartões de crédito')
    .addTag('transactions', 'Transações e itens')
    .addTag('installments', 'Parcelas')
    .addTag('splits', 'Divisão de custos')
    .addTag('contacts', 'Contatos para divisão de custos (Premium)')
    .addTag('assets', 'Investimentos')
    .addTag('ocr', 'Leitura de notas fiscais (Premium)')
    .addTag('reports', 'Visões: fatura do cartão, resumo mensal e quem me deve')
    .addTag('health', 'Health checks (liveness/readiness)')
    .build();

  return nullableRefsAsAllOf(
    SwaggerModule.createDocument(app, config, {
      operationIdFactory: openApiOperationId,
      // Corpo de erro do contrato (C2), referenciado pelos `@Api*Response` dos controllers.
      extraModels: [ApiErrorResponseDto],
    }),
  );
}

/**
 * Enum anulável com `enumName` sai do @nestjs/swagger 7 como `{ $ref, nullable: true }`, mas o
 * OpenAPI 3.0 ignora irmãos de `$ref` (o `null` some para geradores de cliente). Reescreve para
 * `{ allOf: [{ $ref }], nullable: true }`, a mesma forma que o Nest usa para classe anulável.
 */
export function nullableRefsAsAllOf(document: OpenAPIObject): OpenAPIObject {
  for (const schema of Object.values(document.components?.schemas ?? {})) {
    const properties = (schema as { properties?: Record<string, Record<string, unknown>> })
      .properties;
    if (!properties) continue;
    for (const [key, property] of Object.entries(properties)) {
      if (typeof property.$ref !== 'string' || property.nullable !== true) continue;
      const { $ref, ...rest } = property;
      properties[key] = { allOf: [{ $ref }], ...rest };
    }
  }
  return document;
}

export function setupSwagger(app: INestApplication): void {
  SwaggerModule.setup('docs', app, buildOpenApiDocument(app), {
    swaggerOptions: {
      persistAuthorization: true,
    },
  });
}
