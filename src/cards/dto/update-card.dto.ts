import { PartialType } from '@nestjs/swagger';
import { CreateCardDto } from './create-card.dto';

// skipNullProperties: false → só `undefined` é "não enviado"; `null` explícito passa pela
// validação e vira 400 (nenhuma coluna de cartão aceita null; sem isso viraria 500 no banco)
export class UpdateCardDto extends PartialType(CreateCardDto, { skipNullProperties: false }) {}
