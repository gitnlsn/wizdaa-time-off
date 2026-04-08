import { Module } from '@nestjs/common';
import { HcmService } from './hcm.service.js';

@Module({
  providers: [HcmService],
  exports: [HcmService],
})
export class HcmModule {}
