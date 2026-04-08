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

describe('Flow 5: Batch Sync from HCM', () => {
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

  it('should update balances when no drift detected', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    ctx.mockHcm.setBatchBalances([
      { empId: 'emp1', locationId: 'loc1', balance: 10 },
    ]);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/sync/batch')
      .expect(201);

    const body = res.body as BatchSyncResponse;
    expect(body.synced).toBe(1);
    expect(body.drifts).toBe(0);
    expect(body.flagged).toBe(0);

    // No sync logs for no-drift
    const logs = ctx.db.db.prepare('SELECT * FROM sync_logs').all();
    expect(logs).toHaveLength(0);
  });

  it('should update balance when drift detected and no affected requests', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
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

    // Sync log should be created
    const logs = ctx.db.db
      .prepare('SELECT * FROM sync_logs')
      .all() as SyncLogRecord[];
    expect(logs).toHaveLength(1);
    expect(logs[0].old_total).toBe(10);
    expect(logs[0].new_total).toBe(15);
    expect(logs[0].drift_amount).toBe(5);
  });

  it('should flag PENDING requests when balance decreases below reservations', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);

    // Create a PENDING request for 8 days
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

    // HCM says balance is now 5 (available = 5 - 0 deducted = 5, but 8 reserved)
    ctx.mockHcm.setBatchBalances([
      { empId: 'emp1', locationId: 'loc1', balance: 5 },
    ]);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/sync/batch')
      .expect(201);

    const body = res.body as BatchSyncResponse;
    expect(body.drifts).toBe(1);
    expect(body.flagged).toBe(1);

    // Request should be flagged
    const requests = ctx.db.db
      .prepare('SELECT * FROM requests WHERE emp_id = ? AND location_id = ?')
      .all('emp1', 'loc1') as RequestRecord[];
    expect(requests[0].status).toBe('NEEDS_REVALIDATION');
  });

  it('should keep PENDING requests when balance decrease still covers reservations', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);

    // Create a PENDING request for 3 days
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

    // HCM says balance is now 8 (available = 8 - 0 deducted = 8, 3 reserved is fine)
    ctx.mockHcm.setBatchBalances([
      { empId: 'emp1', locationId: 'loc1', balance: 8 },
    ]);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/sync/batch')
      .expect(201);

    const body = res.body as BatchSyncResponse;
    expect(body.drifts).toBe(1);
    expect(body.flagged).toBe(0);

    const requests = ctx.db.db
      .prepare('SELECT * FROM requests WHERE emp_id = ? AND location_id = ?')
      .all('emp1', 'loc1') as RequestRecord[];
    expect(requests[0].status).toBe('PENDING');
  });

  it('should create new balance records for unknown employees', async () => {
    ctx.mockHcm.setBatchBalances([
      { empId: 'new-emp', locationId: 'loc1', balance: 20 },
    ]);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/sync/batch')
      .expect(201);

    expect((res.body as BatchSyncResponse).synced).toBe(1);

    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('new-emp', 'loc1') as BalanceRecord;
    expect(balance.total).toBe(20);
  });

  it('should update sync_metadata with last batch sync timestamp', async () => {
    ctx.mockHcm.setBatchBalances([]);

    await request(ctx.app.getHttpServer() as App)
      .post('/sync/batch')
      .expect(201);

    const meta = ctx.db.db
      .prepare("SELECT value FROM sync_metadata WHERE key = 'last_batch_sync'")
      .get() as { value: string } | undefined;
    expect(meta).toBeDefined();
    expect(meta!.value).toBeTruthy();
  });
});
