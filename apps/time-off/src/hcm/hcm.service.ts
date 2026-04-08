import { Injectable } from '@nestjs/common';
import {
  HcmBalanceResponse,
  HcmBatchBalanceRecord,
  HcmDeductionResponse,
  HcmReversalResponse,
} from './hcm.types.js';

@Injectable()
export class HcmService {
  private readonly baseUrl: string;

  constructor() {
    this.baseUrl = process.env.HCM_BASE_URL || 'http://localhost:3001';
  }

  async getBalance(
    empId: string,
    locationId: string,
  ): Promise<HcmBalanceResponse> {
    const res = await fetch(
      `${this.baseUrl}/employees/${empId}/balances?locationId=${locationId}`,
    );
    if (!res.ok) {
      throw new Error(`HCM getBalance failed: ${res.status} ${res.statusText}`);
    }
    return res.json() as Promise<HcmBalanceResponse>;
  }

  async getBatchBalances(): Promise<HcmBatchBalanceRecord[]> {
    const res = await fetch(`${this.baseUrl}/batch/balances`);
    if (!res.ok) {
      throw new Error(
        `HCM getBatchBalances failed: ${res.status} ${res.statusText}`,
      );
    }
    return res.json() as Promise<HcmBatchBalanceRecord[]>;
  }

  async postDeduction(
    empId: string,
    locationId: string,
    days: number,
  ): Promise<HcmDeductionResponse> {
    const res = await fetch(`${this.baseUrl}/deductions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ empId, locationId, days }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new HcmRejectError(
        res.status,
        body.message || 'HCM rejected deduction',
      );
    }
    return res.json() as Promise<HcmDeductionResponse>;
  }

  async postReversal(
    empId: string,
    locationId: string,
    days: number,
  ): Promise<HcmReversalResponse> {
    const res = await fetch(`${this.baseUrl}/reversals`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ empId, locationId, days }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new HcmRejectError(
        res.status,
        body.message || 'HCM reversal failed',
      );
    }
    return res.json() as Promise<HcmReversalResponse>;
  }
}

export class HcmRejectError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'HcmRejectError';
  }
}
