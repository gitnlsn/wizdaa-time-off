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

describe('Flow 4a: Cancel PENDING Request', () => {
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

  it('should cancel a PENDING request and release reservation', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    const req = await submitRequest();

    const res = await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'CANCELLED' })
      .expect(200);

    expect((res.body as RequestRecord).status).toBe('CANCELLED');

    const balance = ctx.db.db
      .prepare('SELECT * FROM balances WHERE emp_id = ? AND location_id = ?')
      .get('emp1', 'loc1') as BalanceRecord;
    expect(balance.reserved).toBe(0);
  });

  it('should not call HCM when cancelling a PENDING request', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    ctx.mockHcm.setReversalResponse(500); // Would fail if called
    const req = await submitRequest();

    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'CANCELLED' })
      .expect(200);
  });

  it('should return 409 when trying to cancel an already cancelled request', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    const req = await submitRequest();

    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'CANCELLED' })
      .expect(200);

    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'CANCELLED' })
      .expect(409);
  });

  it('should return 409 when trying to cancel a REJECTED request', async () => {
    seedBalance(ctx.db, 'emp1', 'loc1', 10);
    const req = await submitRequest();

    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'REJECTED' })
      .expect(200);

    await request(ctx.app.getHttpServer() as App)
      .patch(`/requests/${req.id}`)
      .send({ status: 'CANCELLED' })
      .expect(409);
  });
});
