import 'reflect-metadata';
import { Controller, Get, Query } from '@nestjs/common';
import { ApiProperty, DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { Test } from '@nestjs/testing';
import { validate } from 'class-validator';
import { ApiPaginatedResponse } from './decorators/api-paginated-response.decorator';
import { PaginationDto } from './dto/pagination.dto';
import { ApiErrorResponseDto } from './errors/api-error-response.dto';
import { fromApiCents, toApiCents, toApiDecimal } from './money';
import { MAX_MONEY_CENTS } from './money-limits';
import { IsIsoDate } from './validators/is-iso-date.decorator';
import { IsMoneyCents } from './validators/is-money-cents.decorator';

describe('money API helpers', () => {
  it('toApiCents converte decimal do banco em centavos exatos', () => {
    expect(toApiCents('0.29')).toBe(29);
    expect(toApiCents('1234567.89')).toBe(123456789);
    expect(toApiCents(null)).toBeNull();
    expect(toApiCents(12.5)).toBe(1250);
    expect(toApiCents('-12.50')).toBe(-1250);
  });

  it('fromApiCents devolve decimal com 2 casas', () => {
    expect(fromApiCents(1250)).toBe('12.50');
    expect(fromApiCents(1)).toBe('0.01');
    expect(fromApiCents(0)).toBe('0.00');
    expect(fromApiCents(-1250)).toBe('-12.50');
    expect(fromApiCents(-5)).toBe('-0.05');
    expect(fromApiCents(MAX_MONEY_CENTS)).toBe('9999999999.99');
  });

  it('fromApiCents rejeita valores que não são inteiros seguros', () => {
    expect(() => fromApiCents(1.5)).toThrow(RangeError);
    expect(() => fromApiCents(NaN)).toThrow(RangeError);
    expect(() => fromApiCents(Infinity)).toThrow(RangeError);
  });

  it('toApiDecimal lança em string não numérica e trata null/undefined', () => {
    expect(() => toApiDecimal('abc', 6)).toThrow();
    expect(toApiDecimal(undefined, 6)).toBeNull();
  });

  it('toApiDecimal converte ativo para number respeitando casas', () => {
    expect(toApiDecimal('0.000123', 6)).toBe(0.000123);
    expect(toApiDecimal(null, 6)).toBeNull();
    expect(toApiDecimal('1.23456789', 6)).toBe(1.234568);
  });
});

class MoneyDto {
  @IsMoneyCents()
  amountCents!: number;
}
class ZeroDto {
  @IsMoneyCents({ min: 0 })
  amountCents!: number;
}
class DateDto {
  @IsIsoDate()
  date!: string;
}

const check = async (cls: new () => object, key: string, value: unknown) => {
  const o = Object.assign(new cls(), { [key]: value });
  return (await validate(o)).length;
};

describe('IsMoneyCents', () => {
  it('valida inteiros em centavos', async () => {
    expect(await check(MoneyDto, 'amountCents', 1250)).toBe(0);
    expect(await check(MoneyDto, 'amountCents', 12.5)).toBe(1);
    expect(await check(MoneyDto, 'amountCents', 0)).toBe(1);
    expect(await check(MoneyDto, 'amountCents', MAX_MONEY_CENTS + 1)).toBe(1);
    expect(await check(MoneyDto, 'amountCents', MAX_MONEY_CENTS)).toBe(0);
    expect(await check(MoneyDto, 'amountCents', '1250')).toBe(1);
  });

  it('aceita zero com min: 0', async () => {
    expect(await check(ZeroDto, 'amountCents', 0)).toBe(0);
    expect(await check(ZeroDto, 'amountCents', -1)).toBe(1);
  });
});

describe('IsIsoDate', () => {
  it('exige YYYY-MM-DD estrito', async () => {
    expect(await check(DateDto, 'date', '2026-11-29')).toBe(0);
    expect(await check(DateDto, 'date', '2026-11-29T10:00:00Z')).toBe(1);
    expect(await check(DateDto, 'date', '2026-02-30')).toBe(1);
  });

  it('mensagem cita o nome da propriedade', async () => {
    class PaidOnDto {
      @IsIsoDate()
      paidOn!: string;
    }
    const [error] = await validate(Object.assign(new PaidOnDto(), { paidOn: '15/03/2026' }));
    expect(Object.values(error.constraints ?? {})).toContain('paidOn must be in YYYY-MM-DD format');
  });
});

class ItemDto {
  @ApiProperty() name!: string;
  @IsMoneyCents({ min: 0 }) amountCents!: number;
  @IsIsoDate() date!: string;
}

@Controller('items')
class ItemsController {
  @Get()
  @ApiPaginatedResponse(ItemDto)
  list() {
    return null;
  }
}

describe('Swagger metadata', () => {
  it('ApiPaginatedResponse gera { data: Model[], total, page, limit } e decorators expõem tipos', async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [ItemsController] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc: any = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    const schema = doc.paths['/items'].get.responses['200'].content['application/json'].schema;
    const flat = JSON.stringify(schema);
    expect(schema.allOf).toBeDefined();
    expect(flat).toContain('#/components/schemas/PaginatedResponseDto');
    const props = schema.allOf[1].properties;
    expect(props.data).toEqual({
      type: 'array',
      items: { $ref: '#/components/schemas/ItemDto' },
    });
    expect(Object.keys(props).sort()).toEqual(['data']);
    // F3: `data` é obrigatório no envelope (o gerador de client não pode tipá-lo como opcional)
    expect(schema.allOf[1].required).toEqual(['data']);
    const base = doc.components.schemas.PaginatedResponseDto.properties;
    expect(Object.keys(base).sort()).toEqual(['limit', 'page', 'total']);
    // F7: contadores da página são inteiros
    for (const key of ['limit', 'page', 'total']) expect(base[key].type).toBe('integer');
    const item = doc.components.schemas.ItemDto.properties;
    expect(item.amountCents.type).toBe('integer');
    expect(item.date.format).toBe('date');
    expect(item.date.type).toBe('string');
    await app.close();
  });

  it('PaginationDto documenta page e limit como integer na query', async () => {
    @Controller('paged')
    class PagedController {
      @Get()
      list(@Query() _query: PaginationDto) {
        return null;
      }
    }
    const moduleRef = await Test.createTestingModule({ controllers: [PagedController] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc: any = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    const params: { name: string; in: string; schema: { type: string } }[] =
      doc.paths['/paged'].get.parameters;
    for (const name of ['page', 'limit']) {
      const param = params.find((p) => p.name === name);
      expect(param).toMatchObject({ in: 'query', schema: { type: 'integer' } });
    }
    await app.close();
  });

  it('ApiErrorResponseDto.statusCode é integer', async () => {
    const moduleRef = await Test.createTestingModule({ controllers: [ItemsController] }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc: any = SwaggerModule.createDocument(app, new DocumentBuilder().build(), {
      extraModels: [ApiErrorResponseDto],
    });
    expect(doc.components.schemas.ApiErrorResponseDto.properties.statusCode.type).toBe('integer');
    await app.close();
  });

  it('ApiPaginatedResponse aceita description', async () => {
    @Controller('described')
    class DescribedController {
      @Get()
      @ApiPaginatedResponse(ItemDto, { description: 'Página de itens' })
      list() {
        return null;
      }
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [DescribedController],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const doc: any = SwaggerModule.createDocument(app, new DocumentBuilder().build());
    expect(doc.paths['/described'].get.responses['200'].description).toBe('Página de itens');
    await app.close();
  });
});
