import { Module } from '@nestjs/common';
import { RequestController } from './request.controller.js';
import { RequestService } from './request.service.js';
import { RequestRepository } from './request.repository.js';
import { BalanceModule } from '../balance/balance.module.js';
import { HcmModule } from '../hcm/hcm.module.js';

@Module({
  imports: [BalanceModule, HcmModule],
  controllers: [RequestController],
  providers: [RequestService, RequestRepository],
  exports: [RequestService, RequestRepository],
})
export class RequestModule {}
