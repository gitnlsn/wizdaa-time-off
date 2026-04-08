import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  destroyTestApp,
  seedBalance,
  type TestContext,
} from '../helpers/test-app.js';
import type { BalanceRecord } from '../../src/balance/balance.repository.js';

describe('Flow 6: Realtime Balance Lookup', () => {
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
    ctx.mockHcm.reset();
  });

  it('should update synced_at when balances match', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    ctx.mockHcm.setBalance('emp1', 'loc1', 10);

    await request(ctx.app.getHttpServer() as App)
      .post('/sync/refresh/emp1?locationId=loc1')
      .expect(201);

    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.total).toBe(10);
    expect(balance.synced_at).toBeTruthy();
  });

  it('should update total when HCM balance differs', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    ctx.mockHcm.setBalance('emp1', 'loc1', 15);

    await request(ctx.app.getHttpServer() as App)
      .post('/sync/refresh/emp1?locationId=loc1')
      .expect(201);

    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.total).toBe(15);
  });

  it('should create balance record if none exists locally', async () => {
    ctx.mockHcm.setBalance('new-emp', 'loc1', 20);

    await request(ctx.app.getHttpServer() as App)
      .post('/sync/refresh/new-emp?locationId=loc1')
      .expect(201);

    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('new-emp', 'loc1') as BalanceRecord;
    expect(balance).toBeDefined();
    expect(balance.total).toBe(20);
  });

  it('should not modify reserved or deducted values during refresh', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10, 3, 2);
    ctx.mockHcm.setBalance('emp1', 'loc1', 12);

    await request(ctx.app.getHttpServer() as App)
      .post('/sync/refresh/emp1?locationId=loc1')
      .expect(201);

    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.total).toBe(12);
    expect(balance.reserved).toBe(3);
    expect(balance.deducted).toBe(2);
  });
});
