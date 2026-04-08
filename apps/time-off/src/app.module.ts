import { Module } from '@nestjs/common';
import { DatabaseModule } from './database/database.module.js';
import { BalanceModule } from './balance/balance.module.js';
import { HcmModule } from './hcm/hcm.module.js';
import { RequestModule } from './request/request.module.js';
import { SyncModule } from './sync/sync.module.js';

@Module({
  imports: [
    DatabaseModule,
    BalanceModule,
    HcmModule,
    RequestModule,
    SyncModule,
  ],
})
export class AppModule {}
