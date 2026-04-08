import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';

export class MockHcmServer {
  private app = express();
  private server: Server | null = null;
  private port = 0;

  private balances = new Map<string, number>();
  private batchBalances: Array<{
    empId: string;
    locationId: string;
    balance: number;
  }> = [];
  private deductionResponse: { status: number; body: Record<string, unknown> } =
    {
      status: 200,
      body: { ok: true },
    };
  private reversalResponse: { status: number; body: Record<string, unknown> } =
    {
      status: 200,
      body: { ok: true },
    };

  constructor() {
    this.app.use(express.json());

    this.app.get('/employees/:empId/balances', (req, res) => {
      const empId = req.params.empId;
      const locationId = req.query.locationId as string;
      const key = `${empId}:${locationId}`;
      const balance = this.balances.get(key) ?? 0;
      res.json({ empId, locationId, balance, asOf: new Date().toISOString() });
    });

    this.app.get('/batch/balances', (_req, res) => {
      res.json(this.batchBalances);
    });

    this.app.post('/deductions', (_req, res) => {
      res
        .status(this.deductionResponse.status)
        .json(this.deductionResponse.body);
    });

    this.app.post('/reversals', (_req, res) => {
      res.status(this.reversalResponse.status).json(this.reversalResponse.body);
    });
  }

  async start(): Promise<number> {
    return new Promise((resolve) => {
      this.server = this.app.listen(0, () => {
        this.port = (this.server!.address() as AddressInfo).port;
        resolve(this.port);
      });
    });
  }

  async stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      if (!this.server) return resolve();
      this.server.close((err) => (err ? reject(err) : resolve()));
    });
  }

  getPort(): number {
    return this.port;
  }

  setBalance(empId: string, locationId: string, balance: number): void {
    this.balances.set(`${empId}:${locationId}`, balance);
  }

  setBatchBalances(
    records: Array<{ empId: string; locationId: string; balance: number }>,
  ): void {
    this.batchBalances = records;
  }

  setDeductionResponse(
    status: number,
    body: Record<string, unknown> = { ok: status === 200 },
  ): void {
    this.deductionResponse = { status, body };
  }

  setReversalResponse(
    status: number,
    body: Record<string, unknown> = { ok: status === 200 },
  ): void {
    this.reversalResponse = { status, body };
  }

  reset(): void {
    this.balances.clear();
    this.batchBalances = [];
    this.deductionResponse = { status: 200, body: { ok: true } };
    this.reversalResponse = { status: 200, body: { ok: true } };
  }
}
