import {
  Body,
  Controller,
  Get,
  INestApplication,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Type,
} from '@nestjs/common';
import { ApiParam, ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { CONTROLLER_WATERMARK } from '@nestjs/common/constants';
import { Test } from '@nestjs/testing';
import { readdirSync } from 'fs';
import { join } from 'path';
import {
  IsHexColor,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { configureApp } from '../app.setup';
import { MaxDecimalPlaces } from '../common/validators/max-decimal-places.decorator';
import { API_CONTROLLERS } from './api-controllers';
import {
  CLEARABLE_BY_DECISION,
  findInputLimitDivergences,
  INEXPRESSIBLE,
  PENDING_NULL_FINDINGS,
} from './openapi-input-limits';
import { buildOpenApiDocument } from './swagger.config';

async function buildDoc(controllers: Type<unknown>[]) {
  const moduleRef = await Test.createTestingModule({ controllers })
    .useMocker(() => ({}))
    .compile();
  const app = moduleRef.createNestApplication({ logger: false });
  configureApp(app);
  return { app, doc: buildOpenApiDocument(app) };
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

class MaxLengthMissingDto {
  @ApiProperty()
  @IsString()
  @MaxLength(10)
  name!: string;
}

class MaxLengthOkDto {
  @ApiProperty({ maxLength: 10 })
  @IsString()
  @MaxLength(10)
  name!: string;
}

class MaxLengthWrongDto {
  @ApiProperty({ maxLength: 11 })
  @IsString()
  @MaxLength(10)
  name!: string;
}

class SchemaOnlyLimitDto {
  @ApiProperty({ maxLength: 10 })
  @IsString()
  name!: string;
}

class RegexFlagsDto {
  @ApiProperty()
  @IsString()
  @Matches(/a/i)
  code!: string;
}

class RegexOkDto {
  @ApiProperty({ pattern: '^\\d+$' })
  @IsString()
  @Matches(/^\d+$/)
  code!: string;
}

class UnknownValidatorDto {
  @ApiProperty({ description: 'Cor #RRGGBB' })
  @IsHexColor()
  color!: string;
}

class InheritBaseDto {
  @ApiProperty()
  @IsString()
  @MaxLength(10)
  name!: string;
}

class InheritPartialDto extends PartialType(InheritBaseDto, { skipNullProperties: false }) {}

class InheritOkPartialDto extends PartialType(MaxLengthOkDto, { skipNullProperties: false }) {}

class OptionalNotNullableDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  note?: string;
}

class OptionalNullableDto {
  @ApiPropertyOptional({ type: String, nullable: true })
  @IsOptional()
  @IsString()
  note?: string | null;
}

class DefinedIfSentDto {
  @ApiPropertyOptional()
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  note?: string;
}

class NullableWithoutOptionalDto {
  @ApiProperty({ type: String, nullable: true })
  @IsString()
  note!: string;
}

class DefaultValueDto {
  @ApiProperty({ type: 'integer', default: 1 })
  @IsInt()
  quantity: number = 1;
}

class OptionalQueryDto {
  @ApiPropertyOptional({ maxLength: 20 })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  search?: string;
}

class DecimalMissingDto {
  @ApiProperty({ type: 'number' })
  @IsNumber()
  @MaxDecimalPlaces(6)
  price!: number;
}

class DecimalOkDto {
  @ApiProperty({ type: 'number', multipleOf: 0.000001 })
  @IsNumber()
  @MaxDecimalPlaces(6)
  price!: number;
}

class MaxBigWrongDto {
  @ApiProperty({ type: 'integer', maximum: 999999999998 })
  @IsInt()
  @Max(999999999999)
  amount!: number;
}

class MaxBigOkDto {
  @ApiProperty({ type: 'integer', maximum: 999999999999 })
  @IsInt()
  @Max(999999999999)
  amount!: number;
}

class IsNumberPlacesDto {
  @ApiProperty({ type: 'number', multipleOf: 0.01 })
  @IsNumber({ maxDecimalPlaces: 2 })
  price!: number;
}

class DecimalFourOkDto {
  @ApiProperty({ type: 'number', multipleOf: 0.0001 })
  @IsNumber()
  @MaxDecimalPlaces(4)
  price!: number;
}

@Controller('fx')
class FixtureController {
  @Post('max-big-wrong') bw(@Body() _: MaxBigWrongDto) {}
  @Post('max-big-ok') bo(@Body() _: MaxBigOkDto) {}
  @Post('isnumber-places') ip(@Body() _: IsNumberPlacesDto) {}
  @Post('decimal-four-ok') d4(@Body() _: DecimalFourOkDto) {}
  @Post('decimal-missing') dm(@Body() _: DecimalMissingDto) {}
  @Post('decimal-ok') dk(@Body() _: DecimalOkDto) {}
  @Post('max-missing') a(@Body() _: MaxLengthMissingDto) {}
  @Post('max-ok') b(@Body() _: MaxLengthOkDto) {}
  @Post('max-wrong') c(@Body() _: MaxLengthWrongDto) {}
  @Post('schema-only') d(@Body() _: SchemaOnlyLimitDto) {}
  @Post('flags') e(@Body() _: RegexFlagsDto) {}
  @Post('regex-ok') f(@Body() _: RegexOkDto) {}
  @Post('unknown') g(@Body() _: UnknownValidatorDto) {}
  @Patch('inherit') h(@Body() _: InheritPartialDto) {}
  @Patch('inherit-ok') i(@Body() _: InheritOkPartialDto) {}
  @Post('optional') j(@Body() _: OptionalNotNullableDto) {}
  @Post('optional-nullable') k(@Body() _: OptionalNullableDto) {}
  @Post('defined-if-sent') l(@Body() _: DefinedIfSentDto) {}
  @Post('nullable-only') m(@Body() _: NullableWithoutOptionalDto) {}
  @Post('default') n(@Body() _: DefaultValueDto) {}
  @Get('query') o(@Query() _: OptionalQueryDto) {}
  @Get('uuid-missing/:id') p(@Param('id', ParseUUIDPipe) _: string) {}
  @Get('uuid-ok/:id')
  @ApiParam({ name: 'id', type: 'string', format: 'uuid' })
  q(@Param('id', ParseUUIDPipe) _: string) {}
}

/* eslint-disable @typescript-eslint/no-explicit-any -- documento OpenAPI navegado nos testes */
describe('findInputLimitDivergences (fixtures)', () => {
  let app: INestApplication;
  let doc: any;
  let all: string[];

  beforeAll(async () => {
    ({ app, doc } = await buildDoc([FixtureController]));
    all = findInputLimitDivergences(app, doc, [FixtureController]);
  });

  afterAll(async () => {
    await app?.close();
  });

  const of = (prefix: string) => all.filter((d) => d.startsWith(`${prefix}.`));

  it('@MaxLength(10) sem maxLength no schema → divergência de maxLength', () => {
    expect(of('MaxLengthMissingDto')).toEqual([expect.stringContaining('maxLength')]);
  });

  it('@MaxLength(10) com maxLength: 10 → nenhuma; com maxLength: 11 → divergência', () => {
    expect(of('MaxLengthOkDto')).toEqual([]);
    expect(of('MaxLengthWrongDto')).toEqual([expect.stringMatching(/maxLength.*11.*10/)]);
  });

  it('maxLength no schema sem validador → divergência (sentido inverso)', () => {
    expect(of('SchemaOnlyLimitDto')).toEqual([expect.stringMatching(/maxLength.*sem validador/)]);
  });

  it('@Matches com flags → divergência "flags"; regex sem flags com pattern = source → nenhuma', () => {
    expect(of('RegexFlagsDto')).toEqual([expect.stringContaining('flags')]);
    expect(of('RegexOkDto')).toEqual([]);
  });

  it('validador desconhecido fora de INEXPRESSIBLE → divergência; dentro → nenhuma', () => {
    expect(of('UnknownValidatorDto')).toEqual([expect.stringContaining('isHexColor')]);

    const withException = findInputLimitDivergences(app, doc, [FixtureController], {
      inexpressible: {
        'UnknownValidatorDto.color': { validator: 'isHexColor', reason: 'teste' },
      },
    });
    expect(withException.filter((d) => d.startsWith('UnknownValidatorDto.'))).toEqual([]);
  });

  it('ParseUUIDPipe no :id sem format uuid → divergência; com @ApiParam format uuid → nenhuma', () => {
    expect(of('GET /v1/fx/uuid-missing/{id}')).toEqual([
      expect.stringMatching(/id: ParseUUIDPipe → falta format/),
    ]);
    expect(of('GET /v1/fx/uuid-ok/{id}')).toEqual([]);
  });

  it('DTO via PartialType herda o limite e é verificado', () => {
    expect(of('InheritPartialDto')).toEqual([expect.stringContaining('maxLength')]);
    expect(of('InheritOkPartialDto')).toEqual([]);
  });

  it('@IsOptional em body sem nullable → divergência; com nullable → nenhuma', () => {
    expect(of('OptionalNotNullableDto')).toEqual([expect.stringContaining('nullable')]);
    expect(of('OptionalNullableDto')).toEqual([]);
  });

  it('@ValidateIf(v !== undefined) → opcional sem nullable; nullable sem @IsOptional → divergência', () => {
    expect(of('DefinedIfSentDto')).toEqual([]);
    expect(of('NullableWithoutOptionalDto')).toEqual([expect.stringContaining('nullable')]);
  });

  it('campo com valor padrão não pode estar em required', () => {
    expect(of('DefaultValueDto')).toEqual([expect.stringContaining('required')]);
  });

  it('@IsOptional em query não exige nullable', () => {
    expect(of('GET /v1/fx/query')).toEqual([]);
  });

  it('@MaxDecimalPlaces(6) sem multipleOf → divergência; com multipleOf 0.000001 → nenhuma', () => {
    expect(of('DecimalMissingDto')).toEqual([
      expect.stringMatching(/maxDecimalPlaces.*multipleOf/),
    ]);
    expect(of('DecimalOkDto')).toEqual([]);
  });

  it('comparação numérica exata: maximum errado por 1 num número grande → divergência', () => {
    expect(of('MaxBigWrongDto')).toEqual([
      expect.stringMatching(/maximum diverge.*999999999998.*999999999999/),
    ]);
    expect(of('MaxBigOkDto')).toEqual([]);
  });

  it('@MaxDecimalPlaces(4) com multipleOf 0.0001 (literal) → nenhuma', () => {
    expect(of('DecimalFourOkDto')).toEqual([]);
  });

  it('@IsNumber({ maxDecimalPlaces }) → proibido (C25), mesmo com multipleOf no schema', () => {
    expect(of('IsNumberPlacesDto')).toEqual([
      expect.stringMatching(/isNumber\(\{ maxDecimalPlaces \}\) → proibido \(C25\)/),
      expect.stringMatching(/multipleOf 0\.01 no schema sem validador/),
    ]);
  });

  it('a saída é ordenada e sem repetição', () => {
    expect(all).toEqual([...new Set(all)].sort());
  });
});

describe('listas de exceção da trava (spec §4.2/§4.3)', () => {
  it('INEXPRESSIBLE: só os três campos da spec', () => {
    expect(Object.keys(INEXPRESSIBLE).sort()).toEqual([
      'DeleteAccountDto.confirmation',
      'RegisterDto.document',
      'UpdateProfileDto.document',
    ]);
  });

  it('CLEARABLE_BY_DECISION: phone do contato e category da transação (C8 sem e-mail, C27)', () => {
    expect(CLEARABLE_BY_DECISION).toEqual([
      'UpdateContactDto.phone',
      'UpdateTransactionDto.category',
    ]);
  });

  it('PENDING_NULL_FINDINGS vazio (paymentMethod resolvido por C28: null = omitido)', () => {
    expect(PENDING_NULL_FINDINGS).toEqual([]);
  });
});

describe('Trava C21: limites de entrada no OpenAPI', () => {
  let app: INestApplication;
  let doc: any;

  beforeAll(async () => {
    ({ app, doc } = await buildDoc(API_CONTROLLERS));
  });

  afterAll(async () => {
    await app?.close();
  });

  it('API_CONTROLLERS cobre todo controller de src/ (exceto HealthController, sem entrada)', async () => {
    const src = join(__dirname, '..');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) =>
      f.endsWith('.controller.ts'),
    );
    const modules = await Promise.all(
      files.map((f) => import(join(src, f)) as Promise<Record<string, unknown>>),
    );
    const found = modules.flatMap((m) =>
      Object.values(m).filter(
        (e): e is Type<unknown> =>
          typeof e === 'function' && Reflect.getMetadata(CONTROLLER_WATERMARK, e) === true,
      ),
    );
    const names = (list: Type<unknown>[]) => list.map((c) => c.name).sort();
    expect(found.length).toBeGreaterThan(0);
    expect(names(found).filter((n) => n !== 'HealthController')).toEqual(names(API_CONTROLLERS));
  });

  it('prova inversa: tirar um limite do documento ou declarar um sem validador faz a trava acusar', () => {
    const base = findInputLimitDivergences(app, doc, API_CONTROLLERS);
    const mutated = structuredClone(doc);
    delete mutated.components.schemas.RegisterDto.properties.password.minLength;
    mutated.components.schemas.UpdateInstallmentDto.properties.status.maxLength = 5;

    const added = findInputLimitDivergences(app, mutated, API_CONTROLLERS).filter(
      (d) => !base.includes(d),
    );
    expect(added).toEqual([
      'RegisterDto.password: minLength(8) → falta minLength 8',
      'UpdateInstallmentDto.status: maxLength 5 no schema sem validador',
    ]);
  });

  it('todo DTO de entrada publica os limites que valida (C21)', () => {
    expect(findInputLimitDivergences(app, doc, API_CONTROLLERS)).toEqual([]);
  });
});
