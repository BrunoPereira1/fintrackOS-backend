import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `users.display_name` passa a `NOT NULL DEFAULT ''` (C20, 2026-12-08): o banco garante o
 * contrato `string` do `displayName` ("" até o titular informar).
 *
 * Backfill: linhas com `NULL` (legado ou criadas fora do `findOrCreate`) viram `''`. O UPDATE em
 * SQL cru não mexe em `updated_at` (preenchido pela aplicação): é um ajuste técnico, não uma edição
 * do titular. O `down()` volta o schema exatamente ao anterior, mas não recupera os `NULL` (ficam
 * `''`) — inofensivo, pois o `UserMapper` já respondia `''` para `NULL`.
 *
 * Ordem DEFAULT → UPDATE → SET NOT NULL: sob a trava ACCESS EXCLUSIVE (até o COMMIT) a ordem é
 * indiferente para escritas concorrentes; DEFAULT primeiro só por clareza.
 *
 * `lock_timeout`: enquanto espera a trava, a migration enfileira atrás de si as queries em `users`
 * (AuthGuard, `findOrCreate`); com 5 s o bloqueio fica limitado a isso, em vez de durar uma exclusão
 * de conta em cascata inteira (até 120 s de trava). Falha por timeout desfaz tudo e pode ser
 * repetida. O `SET LOCAL` só vale porque as migrations rodam em transação (padrão do TypeORM,
 * `-t all`/`each`; com `-t none` vira no-op com WARNING) — ver architecture.md › Dados.
 */
export class MakeUserDisplayNameNotNull1796776404016 implements MigrationInterface {
  name = 'MakeUserDisplayNameNotNull1796776404016';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "display_name" SET DEFAULT ''`);
    await queryRunner.query(`UPDATE "users" SET "display_name" = '' WHERE "display_name" IS NULL`);
    await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "display_name" SET NOT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`SET LOCAL lock_timeout = '5s'`);
    await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "display_name" DROP NOT NULL`);
    await queryRunner.query(`ALTER TABLE "users" ALTER COLUMN "display_name" DROP DEFAULT`);
  }
}
