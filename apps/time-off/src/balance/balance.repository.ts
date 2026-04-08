import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

export interface BalanceRecord {
  emp_id: string;
  location_id: string;
  total: number;
  reserved: number;
  deducted: number;
  synced_at: string | null;
}

@Injectable()
export class BalanceRepository {
  constructor(private readonly database: DatabaseService) {}

  getBalance(empId: string, locationId: string): BalanceRecord | undefined {
    return this.database.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get(empId, locationId) as BalanceRecord | undefined;
  }

  getAllByEmployee(empId: string): BalanceRecord[] {
    return this.database.db
      .prepare('SELECT * FROM balances WHERE emp_id = ?')
      .all(empId) as BalanceRecord[];
  }

  getAll(): BalanceRecord[] {
    return this.database.db
      .prepare('SELECT * FROM balances')
      .all() as BalanceRecord[];
  }

  upsert(
    empId: string,
    locationId: string,
    total: number,
    syncedAt?: string,
  ): void {
    this.database.db
      .prepare(
        `INSERT INTO balances (emp_id, location_id, total, reserved, deducted, synced_at)
         VALUES (?, ?, ?, 0, 0, ?)
         ON CONFLICT(emp_id, location_id) DO UPDATE SET
           total = excluded.total,
           synced_at = excluded.synced_at`,
      )
      .run(empId, locationId, total, syncedAt ?? null);
  }

  updateTotal(
    empId: string,
    locationId: string,
    total: number,
    syncedAt: string,
  ): void {
    this.database.db
      .prepare(
        'UPDATE balances SET total = ?, synced_at = ? WHERE emp_id = ? AND location_id = ?',
      )
      .run(total, syncedAt, empId, locationId);
  }

  updateSyncedAt(empId: string, locationId: string, syncedAt: string): void {
    this.database.db
      .prepare(
        'UPDATE balances SET synced_at = ? WHERE emp_id = ? AND location_id = ?',
      )
      .run(syncedAt, empId, locationId);
  }

  reserve(empId: string, locationId: string, days: number): void {
    this.database.db
      .prepare(
        'UPDATE balances SET reserved = reserved + ? WHERE emp_id = ? AND location_id = ?',
      )
      .run(days, empId, locationId);
  }

  releaseReservation(empId: string, locationId: string, days: number): void {
    this.database.db
      .prepare(
        'UPDATE balances SET reserved = reserved - ? WHERE emp_id = ? AND location_id = ?',
      )
      .run(days, empId, locationId);
  }

  confirmDeduction(empId: string, locationId: string, days: number): void {
    this.database.db
      .prepare(
        `UPDATE balances SET reserved = reserved - ?, deducted = deducted + ?
         WHERE emp_id = ? AND location_id = ?`,
      )
      .run(days, days, empId, locationId);
  }

  restoreDeduction(empId: string, locationId: string, days: number): void {
    this.database.db
      .prepare(
        'UPDATE balances SET deducted = deducted - ? WHERE emp_id = ? AND location_id = ?',
      )
      .run(days, empId, locationId);
  }
}
