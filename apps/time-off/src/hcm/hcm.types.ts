export interface HcmBalanceResponse {
  empId: string;
  locationId: string;
  balance: number;
  asOf: string;
}

export interface HcmDeductionRequest {
  empId: string;
  locationId: string;
  days: number;
}

export interface HcmDeductionResponse {
  ok: boolean;
  message?: string;
}

export interface HcmReversalRequest {
  empId: string;
  locationId: string;
  days: number;
}

export interface HcmReversalResponse {
  ok: boolean;
  message?: string;
}

export interface HcmBatchBalanceRecord {
  empId: string;
  locationId: string;
  balance: number;
}
