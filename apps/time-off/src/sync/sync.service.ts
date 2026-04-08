import { Injectable, Logger } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { BalanceRepository } from '../balance/balance.repository.js';
import { RequestRepository } from '../request/request.repository.js';
import { RequestStatus } from '../request/request-status.enum.js';
import { HcmService } from '../hcm/hcm.service.js';
import { SyncRepository } from './sync.repository.js';

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly syncRepo: SyncRepository,
    private readonly balanceRepo: BalanceRepository,
    private readonly requestRepo: RequestRepository,
    private readonly hcmService: HcmService,
    private readonly database: DatabaseService,
  ) {}

  async runBatchSync(): Promise<{
    synced: number;
    drifts: number;
    flagged: number;
  }> {
    const hcmBalances = await this.hcmService.getBatchBalances();
    const now = new Date().toISOString();

    let synced = 0;
    let drifts = 0;
    let totalFlagged = 0;

    for (const hcmRecord of hcmBalances) {
      const local = this.balanceRepo.getBalance(
        hcmRecord.empId,
        hcmRecord.locationId,
      );

      if (!local) {
        // New employee/location — insert
        this.balanceRepo.upsert(
          hcmRecord.empId,
          hcmRecord.locationId,
          hcmRecord.balance,
          now,
        );
        synced++;
        continue;
      }

      if (local.total === hcmRecord.balance) {
        // No drift — just update synced_at
        this.balanceRepo.updateSyncedAt(
          hcmRecord.empId,
          hcmRecord.locationId,
          now,
        );
        synced++;
        continue;
      }

      // Drift detected
      drifts++;
      const driftAmount = hcmRecord.balance - local.total;

      const flagged = this.database.db.transaction(() => {
        this.balanceRepo.updateTotal(
          hcmRecord.empId,
          hcmRecord.locationId,
          hcmRecord.balance,
          now,
        );

        // Check if pending requests still valid under new balance
        const pendingRequests = this.requestRepo.findPendingByEmpAndLocation(
          hcmRecord.empId,
          hcmRecord.locationId,
        );

        const totalReserved = pendingRequests.reduce(
          (sum, r) => sum + r.days,
          0,
        );
        const newAvailable = hcmRecord.balance - local.deducted;
        let requestsFlagged = 0;

        if (totalReserved > newAvailable) {
          // Flag all pending requests as needing revalidation
          for (const req of pendingRequests) {
            this.requestRepo.updateStatus(
              req.id,
              RequestStatus.NEEDS_REVALIDATION,
            );
            requestsFlagged++;
          }
        }

        this.syncRepo.insertSyncLog(
          hcmRecord.empId,
          hcmRecord.locationId,
          local.total,
          hcmRecord.balance,
          driftAmount,
          requestsFlagged,
        );

        return requestsFlagged;
      })();

      totalFlagged += flagged;
      synced++;
    }

    this.syncRepo.setLastBatchSync(now);

    this.logger.log(
      `Batch sync complete: ${synced} synced, ${drifts} drifts, ${totalFlagged} requests flagged`,
    );

    return { synced, drifts, flagged: totalFlagged };
  }

  async refreshBalance(empId: string, locationId: string): Promise<void> {
    const hcmBalance = await this.hcmService.getBalance(empId, locationId);
    const now = new Date().toISOString();

    const local = this.balanceRepo.getBalance(empId, locationId);

    if (!local) {
      this.balanceRepo.upsert(empId, locationId, hcmBalance.balance, now);
      return;
    }

    if (local.total === hcmBalance.balance) {
      this.balanceRepo.updateSyncedAt(empId, locationId, now);
    } else {
      this.balanceRepo.updateTotal(empId, locationId, hcmBalance.balance, now);
    }
  }
}
