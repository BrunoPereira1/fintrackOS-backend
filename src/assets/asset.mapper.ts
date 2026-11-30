import { Asset } from './entities/asset.entity';
import { AssetResponseDto } from './dto/asset-response.dto';
import { toApiDecimal } from '../common/money';
import { toDateString } from '../common/calendar-date';

export class AssetMapper {
  /**
   * `averagePrice` (reais) e `currentQuantity` saem como `number` com até 6 casas (C15, exceção
   * única ao centavo); sem `userId`; `acquisitionDate` `YYYY-MM-DD`.
   */
  static toDto(asset: Asset): AssetResponseDto {
    return {
      id: asset.id,
      name: asset.name,
      type: asset.type,
      status: asset.status,
      // decimal chega do Postgres como string; em memória (recém-salvo) pode ser number
      averagePrice: toApiDecimal(String(asset.averagePrice), 6) as number,
      currentQuantity: toApiDecimal(String(asset.currentQuantity), 6) as number,
      acquisitionDate: toDateString(asset.acquisitionDate),
      createdAt: asset.createdAt,
      updatedAt: asset.updatedAt,
    };
  }
}
