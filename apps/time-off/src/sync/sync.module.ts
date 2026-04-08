import { Module } from '@nestjs/common';
import { SyncController } from './sync.controller.js';
import { SyncService } from './sync.service.js';
import { SyncRepository } from './sync.repository.js';
import { BalanceModule } from '../balance/balance.module.js';
import { HcmModule } from '../hcm/hcm.module.js';
import { RequestModule } from '../request/request.module.js';

@Module({
  imports: [BalanceModule, HcmModule, RequestModule],
  controllers: [SyncController],
  providers: [SyncService, SyncRepository],
  exports: [SyncService],
})
export class SyncModule {}
