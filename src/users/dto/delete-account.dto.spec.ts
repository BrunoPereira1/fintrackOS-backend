import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { ACCOUNT_DELETION_CONFIRMATION, DeleteAccountDto } from './delete-account.dto';

async function errorsFor(plain: Record<string, unknown>) {
  return validate(plainToInstance(DeleteAccountDto, plain));
}

/**
 * O DTO valida só a **forma** (string ≤ 20, opcional): o valor exato "EXCLUIR" é conferido no
 * controller, que responde 400 `ACCOUNT_DELETION_CONFIRMATION` (D36) — o `ValidationPipe`
 * transformaria qualquer falha aqui em `VALIDATION_FAILED`.
 */
describe('DeleteAccountDto', () => {
  it('a confirmação esperada é exatamente EXCLUIR', () => {
    expect(ACCOUNT_DELETION_CONFIRMATION).toBe('EXCLUIR');
  });

  it.each([['EXCLUIR'], ['excluir'], [' EXCLUIR'], ['']])(
    'aceita a forma de %p (o valor é conferido no controller)',
    async (v) => {
      expect(await errorsFor({ confirmation: v })).toHaveLength(0);
    },
  );

  it('confirmation ausente passa na forma (o controller responde ACCOUNT_DELETION_CONFIRMATION)', async () => {
    expect(await errorsFor({})).toHaveLength(0);
  });

  it('rejeita não-string com isString', async () => {
    const errors = await errorsFor({ confirmation: 123 });
    expect(errors).toHaveLength(1);
    expect(errors[0].constraints).toHaveProperty('isString');
  });

  it('rejeita texto acima de 20 caracteres com maxLength', async () => {
    const errors = await errorsFor({ confirmation: 'E'.repeat(21) });
    expect(errors).toHaveLength(1);
    expect(errors[0].constraints).toHaveProperty('maxLength');
  });
});
