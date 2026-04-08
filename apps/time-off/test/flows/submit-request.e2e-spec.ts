import request from 'supertest';
import type { App } from 'supertest/types';
import {
  createTestApp,
  destroyTestApp,
  seedBalance,
  type TestContext,
} from '../helpers/test-app.js';
import type { RequestRecord } from '../../src/request/request.repository.js';
import type { BalanceRecord } from '../../src/balance/balance.repository.js';

describe('Flow 1: Employee Submits Time-Off Request', () => {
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

  it('should create a PENDING request and reserve balance when sufficient', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 3,
        startDate: '2026-04-10',
        endDate: '2026-04-12',
      })
      .expect(201);

    const body = res.body as RequestRecord;
    expect(body.status).toBe('PENDING');
    expect(body.emp_id).toBe('emp1');
    expect(body.days).toBe(3);

    // Verify balance was reserved
    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.reserved).toBe(3);
    expect(balance.total).toBe(10);
  });

  it('should reject with 422 when balance is insufficient', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 2);

    const res = await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 5,
        startDate: '2026-04-10',
        endDate: '2026-04-14',
      })
      .expect(422);

    expect((res.body as { message: string }).message).toContain(
      'Insufficient balance',
    );

    // Verify no request was created
    const requests = ctx.db.db.prepare('SELECT * FROM requests').all();
    expect(requests).toHaveLength(0);

    // Verify balance unchanged
    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.reserved).toBe(0);
  });

  it('should reject with 422 when no balance record exists', async () => {
    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp-unknown',
        locationId: 'loc1',
        type: 'VACATION',
        days: 1,
        startDate: '2026-04-10',
        endDate: '2026-04-10',
      })
      .expect(422);
  });

  it('should return 400 for missing required fields', async () => {
    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({ empId: 'emp1' })
      .expect(400);
  });

  it('should return 400 for invalid days (zero or negative)', async () => {
    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 0,
        startDate: '2026-04-10',
        endDate: '2026-04-10',
      })
      .expect(400);
  });

  it('should correctly account for existing reservations', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10, 7); // 10 total, 7 reserved = 3 available

    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 4,
        startDate: '2026-04-10',
        endDate: '2026-04-13',
      })
      .expect(422);

    // 3 days should succeed
    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 3,
        startDate: '2026-04-10',
        endDate: '2026-04-12',
      })
      .expect(201);
  });

  it('should correctly account for existing deductions', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10, 0, 6); // 10 total, 6 deducted = 4 available

    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 5,
        startDate: '2026-04-10',
        endDate: '2026-04-14',
      })
      .expect(422);

    await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days: 4,
        startDate: '2026-04-10',
        endDate: '2026-04-13',
      })
      .expect(201);
  });
});
