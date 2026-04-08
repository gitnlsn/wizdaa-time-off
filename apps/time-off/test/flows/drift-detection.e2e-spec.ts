import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  destroyTestApp,
  seedBalance,
  type TestContext,
} from '../helpers/test-app.js';
import type { BalanceRecord } from '../../src/balance/balance.repository.js';
import type { SyncLogRecord } from '../../src/sync/sync.repository.js';
import type { RequestRecord } from '../../src/request/request.repository.js';

interface BatchSyncResponse {
  synced: number;
  drifts: number;
  flagged: number;
}

describe('Flow 9: Balance Drift Detection & Resolution', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestApp();
  });

  afterAll(async () => {
    await destroyTestApp(ctx);
  });

  beforeEach(() => {
    ctx.db.db.exec('DELETE FROM requests');
    ctx.db.db.exec('DELETE FROM balances');
    ctx.db.db.exec('DELETE FROM sync_logs');
    ctx.db.db.exec('DELETE FROM sync_metadata');
    ctx.mockHcm.reset();
  });

  it('should adopt HCM value when drift detected and reservations still valid', async () => {
    // Local: 10 days total, 3 reserved (from PENDING request)
    seedBalance(ctx.db, 'emp1', 'loc1', 10);

    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 3,
        startDate: '2026-04-10',
        endDate: '2026-04-12',
      });

    // HCM says balance is 8 (drift: -2). Available after deduction = 8-0=8, reserved=3, still fine
    ctx.mockHcm.setBatchBalances([
      { empId: 'emp1', locationId: 'loc1', balance: 8 },
    ]);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/sync/batch')
      .expect(201);

    const body = res.body as BatchSyncResponse;
    expect(body.drifts).toBe(1);
    expect(body.flagged).toBe(0);

    // Balance should be updated to HCM value
    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.total).toBe(8);
    expect(balance.reserved).toBe(3);

    // Request should remain PENDING
    const requests = ctx.db.db
      .prepare("SELECT * FROM requests WHERE status = 'PENDING'")
      .all();
    expect(requests).toHaveLength(1);

    // Sync log should record drift
    const logs = ctx.db.db
      .prepare('SELECT * FROM sync_logs')
      .all() as SyncLogRecord[];
    expect(logs).toHaveLength(1);
    expect(logs[0].old_total).toBe(10);
    expect(logs[0].new_total).toBe(8);
    expect(logs[0].drift_amount).toBe(-2);
    expect(logs[0].requests_flagged).toBe(0);
  });

  it('should flag requests when drift makes reservations exceed new balance', async () => {
    // Local: 10 days, submit 8-day request
    seedBalance(ctx.db, 'emp1', 'loc1', 10);

    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 8,
        startDate: '2026-04-10',
        endDate: '2026-04-17',
      });

    // HCM says balance dropped to 6. Available=6-0=6, but reserved=8 > 6
    ctx.mockHcm.setBatchBalances([
      { empId: 'emp1', locationId: 'loc1', balance: 6 },
    ]);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/sync/batch')
      .expect(201);

    expect((res.body as BatchSyncResponse).flagged).toBe(1);

    const requests = ctx.db.db
      .prepare("SELECT * FROM requests WHERE status = 'NEEDS_REVALIDATION'")
      .all();
    expect(requests).toHaveLength(1);

    const logs = ctx.db.db
      .prepare('SELECT * FROM sync_logs')
      .all() as SyncLogRecord[];
    expect(logs[0].requests_flagged).toBe(1);
  });

  it('should handle multiple employees with mixed drift scenarios', async () => {
    // emp1: 10 days, 5 reserved → HCM says 12 (increase, still valid)
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 5,
        startDate: '2026-04-10',
        endDate: '2026-04-14',
      });

    // emp2: 10 days, 9 reserved → HCM says 7 (decrease, 9 > 7, should flag)
    seedBalance(ctx.db, 'emp2', 'loc1', 10);
    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp2',
        locationId: 'loc1',
        type: 'VACATION',
        days: 9,
        startDate: '2026-04-10',
        endDate: '2026-04-18',
      });

    ctx.mockHcm.setBatchBalances([
      { empId: 'emp1', locationId: 'loc1', balance: 12 },
      { empId: 'emp2', locationId: 'loc1', balance: 7 },
    ]);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/sync/batch')
      .expect(201);

    const body = res.body as BatchSyncResponse;
    expect(body.drifts).toBe(2);
    expect(body.flagged).toBe(1); // Only emp2's request flagged

    // emp1's request should still be PENDING
    const emp1Req = ctx.db.db
      .prepare("SELECT * FROM requests WHERE emp_id = 'emp1'")
      .all() as RequestRecord[];
    expect(emp1Req[0].status).toBe('PENDING');

    // emp2's request should be NEEDS_REVALIDATION
    const emp2Req = ctx.db.db
      .prepare("SELECT * FROM requests WHERE emp_id = 'emp2'")
      .all() as RequestRecord[];
    expect(emp2Req[0].status).toBe('NEEDS_REVALIDATION');
  });

  it('should handle balance increase drift (no requests affected)', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);

    // HCM says 15 (anniversary bonus)
    ctx.mockHcm.setBatchBalances([
      { empId: 'emp1', locationId: 'loc1', balance: 15 },
    ]);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/sync/batch')
      .expect(201);

    const body = res.body as BatchSyncResponse;
    expect(body.drifts).toBe(1);
    expect(body.flagged).toBe(0);

    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.total).toBe(15);

    const logs = ctx.db.db
      .prepare('SELECT * FROM sync_logs')
      .all() as SyncLogRecord[];
    expect(logs[0].drift_amount).toBe(5);
  });
});
