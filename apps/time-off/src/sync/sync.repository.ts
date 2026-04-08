import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

export interface SyncLogRecord {
  id: number;
  emp_id: string;
  location_id: string;
  old_total: number;
  new_total: number;
  drift_amount: number;
  requests_flagged: number;
  created_at: string;
}

@Injectable()
export class SyncRepository {
  constructor(private readonly database: DatabaseService) {}

  insertSyncLog(
    empId: string,
    locationId: string,
    oldTotal: number,
    newTotal: number,
    driftAmount: number,
    requestsFlagged: number,
  ): void {
    this.database.db
      .prepare(
        `INSERT INTO sync_logs (emp_id, location_id, old_total, new_total, drift_amount, requests_flagged)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(empId, locationId, oldTotal, newTotal, driftAmount, requestsFlagged);
  }

  getLastBatchSync(): string | null {
    const row = this.database.db
      .prepare("SELECT value FROM sync_metadata WHERE key = 'last_batch_sync'")
      .get() as { value: string } | undefined;
    return row?.value ?? null;
  }

  setLastBatchSync(timestamp: string): void {
    this.database.db
      .prepare(
        `INSERT INTO sync_metadata (key, value) VALUES ('last_batch_sync', ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(timestamp);
  }

  getSyncLogs(): SyncLogRecord[] {
    return this.database.db
      .prepare('SELECT * FROM sync_logs ORDER BY created_at DESC')
      .all() as SyncLogRecord[];
  }
}
