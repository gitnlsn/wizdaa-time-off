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

describe('Flow 4b: Cancel APPROVED Request', () => {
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

  async function submitAndApprove(days = 3): Promise<RequestRecord> {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    ctx.mockHcm.setDeductionResponse(200);

    const submitRes = await request(ctx.app.getHttpServer() as App)
      .post('/requests')
      .send({
        empId: 'emp1',
        locationId: 'loc1',
        type: 'VACATION',
        days,
        startDate: '2026-04-10',
        endDate: '2026-04-12',
      });

    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${(submitRes.body as RequestRecord).id}`)
      .send({ status: 'APPROVED' });

    return submitRes.body as RequestRecord;
  }

  it('should cancel an APPROVED request when HCM reversal succeeds', async () => {
    const req = await submitAndApprove();
    ctx.mockHcm.setReversalResponse(200);

    const res = await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'CANCELLED' })
      .expect(200);

    expect((res.body as RequestRecord).status).toBe('CANCELLED');

    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.deducted).toBe(0);
    expect(balance.reserved).toBe(0);
  });

  it('should mark CANCEL_FAILED when HCM reversal fails', async () => {
    const req = await submitAndApprove();
    ctx.mockHcm.setReversalResponse(500, { message: 'HCM internal error' });

    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'CANCELLED' })
      .expect(409);

    const dbReq = ctx.db.db
      .prepare('SELECT * FROM requests WHERE id = ?')
      .get(req.id) as RequestRecord;
    expect(dbReq.status).toBe('CANCEL_FAILED');

    // Deduction should remain since reversal failed
    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.deducted).toBe(3);
  });
});
