import { AssetMapper } from './asset.mapper';
import { Asset, AssetStatus, AssetType } from './entities/asset.entity';

const asset = (over: Record<string, unknown> = {}): Asset =>
  ({
    id: 'asset-1',
    name: 'PETR4',
    type: AssetType.STOCKS,
    status: AssetStatus.ACTIVE,
    averagePrice: '37.420000', // decimal chega do Postgres como string
    currentQuantity: '100.000000',
    acquisitionDate: '2026-01-15',
    userId: 'user-1',
    createdAt: new Date('2026-01-15T10:00:00.000Z'),
    updatedAt: new Date('2026-01-16T10:00:00.000Z'),
    ...over,
  }) as unknown as Asset;

describe('AssetMapper.toDto', () => {
  it('averagePrice (reais) e currentQuantity saem como number, nunca string (C15)', () => {
    const dto = AssetMapper.toDto(asset());
    expect(dto.averagePrice).toBe(37.42);
    expect(dto.currentQuantity).toBe(100);
    expect(typeof dto.averagePrice).toBe('number');
    expect(typeof dto.currentQuantity).toBe('number');
  });

  it('preserva até 6 casas decimais sem ruído de ponto flutuante', () => {
    const dto = AssetMapper.toDto(
      asset({ averagePrice: '0.000123', currentQuantity: '99999999.999999' }),
    );
    expect(dto.averagePrice).toBe(0.000123);
    expect(dto.currentQuantity).toBe(99999999.999999);
  });

  it('aceita number em memória (entity recém-salva)', () => {
    const dto = AssetMapper.toDto(asset({ averagePrice: 37.42, currentQuantity: 0.1 }));
    expect(dto.averagePrice).toBe(37.42);
    expect(dto.currentQuantity).toBe(0.1);
  });

  it('acquisitionDate YYYY-MM-DD (string do driver ou Date local); sem userId', () => {
    expect(AssetMapper.toDto(asset()).acquisitionDate).toBe('2026-01-15');
    expect(
      AssetMapper.toDto(asset({ acquisitionDate: new Date(2026, 1, 3) })).acquisitionDate,
    ).toBe('2026-02-03');
    const dto = AssetMapper.toDto(asset());
    expect(dto).not.toHaveProperty('userId');
    expect(dto).not.toHaveProperty('user');
  });

  it('formato completo', () => {
    expect(AssetMapper.toDto(asset())).toEqual({
      id: 'asset-1',
      name: 'PETR4',
      type: 'stocks',
      status: 'active',
      averagePrice: 37.42,
      currentQuantity: 100,
      acquisitionDate: '2026-01-15',
      createdAt: new Date('2026-01-15T10:00:00.000Z'),
      updatedAt: new Date('2026-01-16T10:00:00.000Z'),
    });
  });

  it('decimal não numérico lança (nunca vaza NaN)', () => {
    expect(() => AssetMapper.toDto(asset({ averagePrice: 'abc' }))).toThrow(RangeError);
  });
});
