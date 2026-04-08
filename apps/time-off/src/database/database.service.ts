import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import Database from 'better-sqlite3';

@Injectable()
export class DatabaseService implements OnModuleInit, OnModuleDestroy {
  private _db: Database.Database;

  constructor(private readonly dbPath: string = './timeoff.db') {}

  get db(): Database.Database {
    return this._db;
  }

  onModuleInit() {
    this._db = new Database(this.dbPath);
    this._db.pragma('journal_mode = WAL');
    this._db.pragma('foreign_keys = ON');
    this.createSchema();
  }

  onModuleDestroy() {
    this._db?.close();
  }

  private createSchema() {
    this._db.exec(`
      CREATE TABLE IF NOT EXISTS requests (
        id TEXT PRIMARY KEY,
        emp_id TEXT NOT NULL,
        location_id TEXT NOT NULL,
        type TEXT NOT NULL,
        days REAL NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE INDEX IF NOT EXISTS idx_requests_emp_loc_status
        ON requests(emp_id, location_id, status);

      CREATE TABLE IF NOT EXISTS balances (
        emp_id TEXT NOT NULL,
        location_id TEXT NOT NULL,
        total REAL NOT NULL DEFAULT 0,
        reserved REAL NOT NULL DEFAULT 0,
        deducted REAL NOT NULL DEFAULT 0,
        synced_at TEXT,
        PRIMARY KEY (emp_id, location_id)
      );

      CREATE TABLE IF NOT EXISTS sync_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        emp_id TEXT NOT NULL,
        location_id TEXT NOT NULL,
        old_total REAL NOT NULL,
        new_total REAL NOT NULL,
        drift_amount REAL NOT NULL,
        requests_flagged INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS sync_metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
  }
}
