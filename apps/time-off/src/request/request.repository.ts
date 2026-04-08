import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { RequestStatus } from './request-status.enum.js';

export interface RequestRecord {
  id: string;
  emp_id: string;
  location_id: string;
  type: string;
  days: number;
  start_date: string;
  end_date: string;
  status: RequestStatus;
  created_at: string;
  updated_at: string;
}

@Injectable()
export class RequestRepository {
  constructor(private readonly database: DatabaseService) {}

  create(record: Omit<RequestRecord, 'created_at' | 'updated_at'>): void {
    this.database.db
      .prepare(
        `INSERT INTO requests (id, emp_id, location_id, type, days, start_date, end_date, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.id,
        record.emp_id,
        record.location_id,
        record.type,
        record.days,
        record.start_date,
        record.end_date,
        record.status,
      );
  }

  findById(id: string): RequestRecord | undefined {
    return this.database.db
      .prepare('SELECT * FROM requests WHERE id = ?')
      .get(id) as RequestRecord | undefined;
  }

  updateStatus(id: string, status: RequestStatus): void {
    this.database.db
      .prepare(
        "UPDATE requests SET status = ?, updated_at = datetime('now') WHERE id = ?",
      )
      .run(status, id);
  }

  findPendingByEmpAndLocation(
    empId: string,
    locationId: string,
  ): RequestRecord[] {
    return this.database.db
      .prepare(
        'SELECT * FROM requests WHERE emp_id = ? AND location_id = ? AND status = ?',
      )
      .all(empId, locationId, RequestStatus.PENDING) as RequestRecord[];
  }
}
