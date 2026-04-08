import { Controller, Param, Post, Query } from '@nestjs/common';
import { SyncService } from './sync.service.js';

@Controller('sync')
export class SyncController {
  constructor(private readonly syncService: SyncService) {}

  @Post('batch')
  async triggerBatchSync() {
    return this.syncService.runBatchSync();
  }

  @Post('refresh/:empId')
  async refreshBalance(
    @Param('empId') empId: string,
    @Query('locationId') locationId: string,
  ) {
    await this.syncService.refreshBalance(empId, locationId);
    return { ok: true };
  }
}
