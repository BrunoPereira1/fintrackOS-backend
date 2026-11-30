import { Controller, Get, Logger, VERSION_NEUTRAL } from '@nestjs/common';
import {
  ApiOkResponse,
  ApiOperation,
  ApiServiceUnavailableResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrorResponseDto } from '../common/errors/api-error-response.dto';
import { HealthResponseDto, LivenessResponseDto } from './dto/health-response.dto';
import { SkipThrottle } from '@nestjs/throttler';
import {
  HealthCheck,
  HealthCheckError,
  HealthCheckService,
  HealthIndicatorResult,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';
import { errorTag } from '../common/error-tag';
import { RedisHealthIndicator } from './redis.health';

@ApiTags('health')
// SkipThrottle() sem argumentos só pula o throttler "default"; os nomeados precisam ser listados.
@SkipThrottle({ default: true, short: true, medium: true })
// Fora do versionamento (C1): probes de liveness/readiness não mudam com /v1, /v2...
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private readonly health: HealthCheckService,
    private readonly db: TypeOrmHealthIndicator,
    private readonly redis: RedisHealthIndicator,
  ) {}

  /** Liveness: o processo está de pé (não verifica dependências). */
  @Get('live')
  @ApiOperation({ summary: 'Liveness: o processo está de pé (não verifica dependências)' })
  @ApiOkResponse({ type: LivenessResponseDto, description: 'Processo ativo' })
  live(): LivenessResponseDto {
    return { status: 'ok' };
  }

  /** Readiness: PostgreSQL e Redis respondendo. */
  @Get()
  // swaggerDocumentation: false → o terminus documentaria 503 com o corpo dele, que o
  // ApiErrorFilter global reescreve; documentamos explicitamente abaixo.
  @HealthCheck({ swaggerDocumentation: false })
  @ApiOperation({ summary: 'Readiness: PostgreSQL e Redis respondendo' })
  @ApiOkResponse({ type: HealthResponseDto, description: 'Todas as dependências respondem' })
  @ApiServiceUnavailableResponse({
    type: ApiErrorResponseDto,
    description: 'SERVICE_UNAVAILABLE: PostgreSQL ou Redis não respondem',
  })
  check() {
    return this.health.check([() => this.databaseCheck(), () => this.redis.isHealthy('redis')]);
  }

  /**
   * O endpoint é público: o `pingCheck` do terminus devolveria `err.message` (host, porta,
   * credencial) em `details.database`. Só `{ status: 'down', message: 'unavailable' }` sai;
   * o log leva apenas code/name do erro (mesmo critério do Redis).
   */
  private async databaseCheck(): Promise<HealthIndicatorResult> {
    try {
      return await this.db.pingCheck('database', { timeout: 2000 });
    } catch (error) {
      this.logger.error(`Database health check failed: ${errorTag(error)}`);
      throw new HealthCheckError('Database check failed', {
        database: { status: 'down', message: 'unavailable' },
      });
    }
  }
}
