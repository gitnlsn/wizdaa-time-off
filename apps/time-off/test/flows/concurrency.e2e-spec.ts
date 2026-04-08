import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  destroyTestApp,
  seedBalance,
  type TestContext,
} from '../helpers/test-app.js';
import type { BalanceRecord } from '../../src/balance/balance.repository.js';

describe('Flow 8: Concurrency / Race Condition', () => {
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

  it('should prevent double-booking when two concurrent requests exceed balance', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 5);

    // Fire two 3-day requests simultaneously
    const [res1, res2] = await Promise.all([
      request(ctx.app.getHttpServer() as App)
        .post('/requests')
        .send({
          empId: 'emp1',
          locationId: 'loc1',
          type: 'VACATION',
          days: 3,
          startDate: '2026-04-10',
          endDate: '2026-04-12',
        }),
      request(ctx.app.getHttpServer() as App)
        .post('/requests')
        .send({
          empId: 'emp1',
          locationId: 'loc1',
          type: 'VACATION',
          days: 3,
          startDate: '2026-04-15',
          endDate: '2026-04-17',
        }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 422]);

    // Verify only one request exists
    const requests = ctx.db.db
      .prepare(
        "SELECT * FROM requests WHERE emp_id = 'emp1' AND location_id = 'loc1'",
      )
      .all();
    expect(requests).toHaveLength(1);

    // Verify balance consistency
    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.reserved).toBe(3);
    expect(balance.total).toBe(5);
  });

  it('should allow both requests when combined days fit within balance', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);

    const [res1, res2] = await Promise.all([
      request(ctx.app.getHttpServer() as App)
        .post('/requests')
        .send({
          empId: 'emp1',
          locationId: 'loc1',
          type: 'VACATION',
          days: 3,
          startDate: '2026-04-10',
          endDate: '2026-04-12',
        }),
      request(ctx.app.getHttpServer() as App)
        .post('/requests')
        .send({
          empId: 'emp1',
          locationId: 'loc1',
          type: 'VACATION',
          days: 3,
          startDate: '2026-04-15',
          endDate: '2026-04-17',
        }),
    ]);

    expect(res1.status).toBe(201);
    expect(res2.status).toBe(201);

    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.reserved).toBe(6);
  });

  it('should allow concurrent requests for different employees', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 5);
    seedBalance(ctx.db, 'emp2', 'loc1', 5);

    const [res1, res2] = await Promise.all([
      request(ctx.app.getHttpServer() as App)
        .post('/requests')
        .send({
          empId: 'emp1',
          locationId: 'loc1',
          type: 'VACATION',
          days: 4,
          startDate: '2026-04-10',
          endDate: '2026-04-13',
        }),
      request(ctx.app.getHttpServer() as App)
        .post('/requests')
        .send({
          empId: 'emp2',
          locationId: 'loc1',
          type: 'VACATION',
          days: 4,
          startDate: '2026-04-10',
          endDate: '2026-04-13',
        }),
    ]);

    expect(res1.status).toBe(201);
    expect(res2.status).toBe(201);
  });
});
