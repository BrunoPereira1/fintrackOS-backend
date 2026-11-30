import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from './entities/user.entity';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { TokenCacheModule } from '../auth/token-cache.module';
import { FirebaseAdminModule } from '../firebase/firebase-admin.module';
import { ACCOUNT_PURGE_QUEUE } from './account-purge/account-purge.constants';
import { AccountPurgeQueue } from './account-purge/account-purge.queue';
import { AccountPurgeProcessor } from './account-purge/account-purge.processor';

@Module({
  imports: [
    TypeOrmModule.forFeature([User]),
    TokenCacheModule,
    FirebaseAdminModule,
    BullModule.registerQueue({ name: ACCOUNT_PURGE_QUEUE }),
  ],
  providers: [UsersService, AccountPurgeQueue, AccountPurgeProcessor],
  controllers: [UsersController],
  exports: [UsersService],
})
export class UsersModule {}
