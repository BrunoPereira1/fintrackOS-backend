import { Module } from '@nestjs/common';
import { FirebaseAdminService } from './firebase-admin.service';

/** Módulo folha: não importa nenhum módulo de domínio. */
@Module({
  providers: [FirebaseAdminService],
  exports: [FirebaseAdminService],
})
export class FirebaseAdminModule {}
