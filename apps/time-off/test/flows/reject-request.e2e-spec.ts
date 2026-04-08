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

describe('Flow 3: Manager Rejects Request', () => {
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

  async function submitRequest(days = 3): Promise<RequestRecord> {
    const res = await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days,
        startDate: '2026-04-10',
        endDate: '2026-04-12',
      });
    return res.body as RequestRecord;
  }

  it('should reject a PENDING request and release reservation', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    const req = await submitRequest();

    const res = await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'REJECTED' })
      .expect(200);

    expect((res.body as RequestRecord).status).toBe('REJECTED');

    // Balance reservation should be released
    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.reserved).toBe(0);
    expect(balance.total).toBe(10);
  });

  it('should return 409 when trying to reject an already approved request', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    ctx.mockHcm.setDeductionResponse(200);
    const req = await submitRequest();

    // Approve first
    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'APPROVED' })
      .expect(200);

    // Try to reject
    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'REJECTED' })
      .expect(409);
  });

  it('should return 404 for non-existent request', async () => {
    await request(ctx.app.getHttpServer() as App)
      .patch('/requests/non-existent')
      .send({ status: 'REJECTED' })
      .expect(404);
  });

  it('should not make any HCM calls when rejecting', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    // Set HCM to fail — if it's called, it would blow up
    ctx.mockHcm.setDeductionResponse(500);
    ctx.mockHcm.setReversalResponse(500);

    const req = await submitRequest();

    // Reject should succeed without HCM
    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'REJECTED' })
      .expect(200);
  });
});
