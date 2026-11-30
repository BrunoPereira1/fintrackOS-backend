import { PartialType } from '@nestjs/swagger';
import { CreateAssetDto } from './create-asset.dto';

// skipNullProperties: false → só `undefined` é "não enviado"; `null` explícito vira 400
// (nenhuma coluna de asset aceita null; sem isso viraria 500 no banco)
export class UpdateAssetDto extends PartialType(CreateAssetDto, { skipNullProperties: false }) {}
