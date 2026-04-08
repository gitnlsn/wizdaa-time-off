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

describe('Flow 2: Manager Approves Request', () => {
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

  async function submitRequest(
    empId = 'emp1',
    locationId = 'loc1',
    days = 3,
  ): Promise<RequestRecord> {
    const res = await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId,
        locationId,
        type: 'VACATION',
        days,
        startDate: '2026-04-10',
        endDate: '2026-04-12',
      });
    return res.body as RequestRecord;
  }

  it('should approve when HCM confirms deduction', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    ctx.mockHcm.setDeductionResponse(200);
    const req = await submitRequest();

    const res = await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'APPROVED' })
      .expect(200);

    expect((res.body as RequestRecord).status).toBe('APPROVED');

    // Verify balance: reserved cleared, deducted increased
    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.reserved).toBe(0);
    expect(balance.deducted).toBe(3);
  });

  it('should mark FAILED and release reservation when HCM rejects', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    const req = await submitRequest();

    // Configure HCM to reject
    ctx.mockHcm.setDeductionResponse(409, {
      message: 'Insufficient balance in HCM',
    });

    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'APPROVED' })
      .expect(409);

    const dbReq = ctx.db.db
      .prepare('SELECT * FROM requests WHERE id = ?')
      .get(req.id) as RequestRecord;
    expect(dbReq.status).toBe('FAILED');

    // Reservation should be released
    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.reserved).toBe(0);
    expect(balance.deducted).toBe(0);
  });

  it('should mark INVALID when balance changed and is no longer sufficient', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    const req = await submitRequest('emp1', 'loc1', 8);

    // Reduce balance after submission (simulating sync)
    ctx.db.db
      .prepare(
        'UPDATE balances SET total = ? WHERE emp_id = ? AND location_id = ?',
      )
      .run(5, 'emp1', 'loc1');

    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'APPROVED' })
      .expect(409);

    const dbReq = ctx.db.db
      .prepare('SELECT * FROM requests WHERE id = ?')
      .get(req.id) as RequestRecord;
    expect(dbReq.status).toBe('INVALID');

    // Reservation should be released
    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.reserved).toBe(0);
  });

  it('should return 404 for non-existent request', async () => {
    await request(ctx.app.getHttpServer() as App)
      .patch('/requests/non-existent-id')
      .send({ status: 'APPROVED' })
      .expect(404);
  });

  it('should return 409 when request is not in PENDING state', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    ctx.mockHcm.setDeductionResponse(200);
    const req = await submitRequest();

    // Approve first
    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'APPROVED' })
      .expect(200);

    // Try to approve again
    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'APPROVED' })
      .expect(409);
  });
});
