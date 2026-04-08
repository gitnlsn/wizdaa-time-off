import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { RequestService } from './request.service.js';
import { RequestRepository, RequestRecord } from './request.repository.js';
import { BalanceService } from '../balance/balance.service.js';
import { HcmRejectError, HcmService } from '../hcm/hcm.service.js';
import { DatabaseService } from '../database/database.service.js';
import { RequestStatus } from './request-status.enum.js';
import { CreateRequestDto } from './dto/create-request.dto.js';

describe('RequestService', () => {
  let service: RequestService;
  let requestRepo: jest.Mocked<RequestRepository>;
  let balanceService: jest.Mocked<BalanceService>;
  let hcmService: jest.Mocked<HcmService>;
  let mockDb: { db: { transaction: jest.Mock } };

  const makeRequest = (overrides?: Partial<RequestRecord>): RequestRecord => ({
    id: 'req-1',
    emp_id: 'emp-1',
    location_id: 'loc-us',
    type: 'VACATION',
    days: 3,
    start_date: '2026-05-01',
    end_date: '2026-05-03',
    status: RequestStatus.PENDING,
    created_at: '2026-04-01T00:00:00.000Z',
    updated_at: '2026-04-01T00:00:00.000Z',
    ...overrides,
  });

  const dto: CreateRequestDto = {
    empId: 'emp-1',
    locationId: 'loc-us',
    type: 'VACATION',
    days: 3,
    startDate: '2026-05-01',
    endDate: '2026-05-03',
  };

  beforeEach(() => {
    requestRepo = {
      create: jest.fn(),
      findById: jest.fn(),
      updateStatus: jest.fn(),
      findPendingByEmpAndLocation: jest.fn(),
    } as unknown as jest.Mocked<RequestRepository>;

    balanceService = {
      validateSufficientBalance: jest.fn(),
      reserveBalance: jest.fn(),
      releaseReservation: jest.fn(),
      confirmDeduction: jest.fn(),
      restoreDeduction: jest.fn(),
      getAvailable: jest.fn(),
      getBalance: jest.fn(),
      getBalancesByEmployee: jest.fn(),
    } as unknown as jest.Mocked<BalanceService>;

    hcmService = {
      postDeduction: jest.fn(),
      postReversal: jest.fn(),
      getBalance: jest.fn(),
      getBatchBalances: jest.fn(),
    } as unknown as jest.Mocked<HcmService>;

    // Simulate SQLite transaction: execute the callback immediately
    mockDb = {
      db: {
        transaction: jest.fn((fn: (...args: unknown[]) => unknown) => {
          return (...args: unknown[]) => fn(...args);
        }),
      },
    };

    service = new RequestService(
      requestRepo,
      balanceService,
      hcmService,
      mockDb as unknown as DatabaseService,
    );
  });

  // ─── submitRequest ────────────────────────────────────────────────

  describe('submitRequest', () => {
    it('creates PENDING request and reserves balance on sufficient balance', () => {
      balanceService.validateSufficientBalance.mockReturnValue(true);
      requestRepo.findById.mockReturnValue(makeRequest());

      const result = service.submitRequest(dto);

      expect(result.status).toBe(RequestStatus.PENDING);
      expect(requestRepo.create).toHaveBeenCalled();
      expect(balanceService.reserveBalance).toHaveBeenCalledWith(
        'emp-1',
        'loc-us',
        3,
      );
    });

    it('throws UnprocessableEntityException on insufficient balance', () => {
      balanceService.validateSufficientBalance.mockReturnValue(false);

      expect(() => service.submitRequest(dto)).toThrow(
        UnprocessableEntityException,
      );
      expect(requestRepo.create).not.toHaveBeenCalled();
      expect(balanceService.reserveBalance).not.toHaveBeenCalled();
    });
  });

  // ─── approveRequest ───────────────────────────────────────────────

  describe('approveRequest', () => {
    it('throws NotFoundException for unknown request', async () => {
      requestRepo.findById.mockReturnValue(undefined);
      await expect(service.approveRequest('unknown')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws ConflictException for non-PENDING request', async () => {
      requestRepo.findById.mockReturnValue(
        makeRequest({ status: RequestStatus.APPROVED }),
      );
      await expect(service.approveRequest('req-1')).rejects.toThrow(
        ConflictException,
      );
    });

    it('marks INVALID and releases reservation when balance insufficient', async () => {
      requestRepo.findById.mockReturnValue(makeRequest());
      balanceService.validateSufficientBalance.mockReturnValue(false);

      await expect(service.approveRequest('req-1')).rejects.toThrow(
        ConflictException,
      );
      expect(requestRepo.updateStatus).toHaveBeenCalledWith(
        'req-1',
        RequestStatus.INVALID,
      );
      expect(balanceService.releaseReservation).toHaveBeenCalledWith(
        'emp-1',
        'loc-us',
        3,
      );
    });

    it('marks FAILED when HCM rejects deduction', async () => {
      requestRepo.findById.mockReturnValue(makeRequest());
      balanceService.validateSufficientBalance.mockReturnValue(true);
      hcmService.postDeduction.mockRejectedValue(
        new HcmRejectError(409, 'Insufficient funds'),
      );

      await expect(service.approveRequest('req-1')).rejects.toThrow(
        ConflictException,
      );
      expect(requestRepo.updateStatus).toHaveBeenCalledWith(
        'req-1',
        RequestStatus.FAILED,
      );
      expect(balanceService.releaseReservation).toHaveBeenCalled();
    });

    it('rethrows non-HcmRejectError errors from HCM', async () => {
      requestRepo.findById.mockReturnValue(makeRequest());
      balanceService.validateSufficientBalance.mockReturnValue(true);
      const networkError = new Error('ECONNREFUSED');
      hcmService.postDeduction.mockRejectedValue(networkError);

      await expect(service.approveRequest('req-1')).rejects.toThrow(
        'ECONNREFUSED',
      );
      expect(requestRepo.updateStatus).toHaveBeenCalledWith(
        'req-1',
        RequestStatus.FAILED,
      );
    });

    it('approves and confirms deduction when HCM succeeds', async () => {
      const pendingReq = makeRequest();
      const approvedReq = makeRequest({ status: RequestStatus.APPROVED });

      requestRepo.findById
        .mockReturnValueOnce(pendingReq) // initial lookup
        .mockReturnValueOnce(approvedReq); // after commit
      balanceService.validateSufficientBalance.mockReturnValue(true);
      hcmService.postDeduction.mockResolvedValue({ ok: true });

      const result = await service.approveRequest('req-1');

      expect(result.status).toBe(RequestStatus.APPROVED);
      expect(requestRepo.updateStatus).toHaveBeenCalledWith(
        'req-1',
        RequestStatus.APPROVED,
      );
      expect(balanceService.confirmDeduction).toHaveBeenCalledWith(
        'emp-1',
        'loc-us',
        3,
      );
    });

    it('marks FAILED if balance changes between HCM call and commit', async () => {
      requestRepo.findById.mockReturnValue(makeRequest());
      // First call (pre-check): sufficient. Second call (under lock): insufficient.
      balanceService.validateSufficientBalance
        .mockReturnValueOnce(true)
        .mockReturnValueOnce(false);
      hcmService.postDeduction.mockResolvedValue({ ok: true });

      await expect(service.approveRequest('req-1')).rejects.toThrow(
        ConflictException,
      );
      expect(requestRepo.updateStatus).toHaveBeenCalledWith(
        'req-1',
        RequestStatus.FAILED,
      );
    });
  });

  // ─── rejectRequest ────────────────────────────────────────────────

  describe('rejectRequest', () => {
    it('throws NotFoundException for unknown request', () => {
      requestRepo.findById.mockReturnValue(undefined);
      expect(() => service.rejectRequest('unknown')).toThrow(
        NotFoundException,
      );
    });

    it('throws ConflictException for non-PENDING request', () => {
      requestRepo.findById.mockReturnValue(
        makeRequest({ status: RequestStatus.APPROVED }),
      );
      expect(() => service.rejectRequest('req-1')).toThrow(ConflictException);
    });

    it('rejects and releases reservation', () => {
      requestRepo.findById
        .mockReturnValueOnce(makeRequest())
        .mockReturnValueOnce(makeRequest({ status: RequestStatus.REJECTED }));

      const result = service.rejectRequest('req-1');

      expect(result.status).toBe(RequestStatus.REJECTED);
      expect(requestRepo.updateStatus).toHaveBeenCalledWith(
        'req-1',
        RequestStatus.REJECTED,
      );
      expect(balanceService.releaseReservation).toHaveBeenCalledWith(
        'emp-1',
        'loc-us',
        3,
      );
    });
  });

  // ─── cancelRequest ────────────────────────────────────────────────

  describe('cancelRequest', () => {
    it('throws NotFoundException for unknown request', async () => {
      requestRepo.findById.mockReturnValue(undefined);
      await expect(service.cancelRequest('unknown')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('throws ConflictException for non-PENDING/APPROVED request', async () => {
      requestRepo.findById.mockReturnValue(
        makeRequest({ status: RequestStatus.REJECTED }),
      );
      await expect(service.cancelRequest('req-1')).rejects.toThrow(
        ConflictException,
      );
    });

    it('cancels PENDING request without HCM call', async () => {
      requestRepo.findById
        .mockReturnValueOnce(makeRequest())
        .mockReturnValueOnce(makeRequest({ status: RequestStatus.CANCELLED }));

      const result = await service.cancelRequest('req-1');

      expect(result.status).toBe(RequestStatus.CANCELLED);
      expect(hcmService.postReversal).not.toHaveBeenCalled();
      expect(balanceService.releaseReservation).toHaveBeenCalled();
    });

    it('cancels APPROVED request with HCM reversal', async () => {
      requestRepo.findById
        .mockReturnValueOnce(makeRequest({ status: RequestStatus.APPROVED }))
        .mockReturnValueOnce(makeRequest({ status: RequestStatus.CANCELLED }));
      hcmService.postReversal.mockResolvedValue({ ok: true });

      const result = await service.cancelRequest('req-1');

      expect(result.status).toBe(RequestStatus.CANCELLED);
      expect(hcmService.postReversal).toHaveBeenCalledWith('emp-1', 'loc-us', 3);
      expect(balanceService.restoreDeduction).toHaveBeenCalledWith(
        'emp-1',
        'loc-us',
        3,
      );
    });

    it('marks CANCEL_FAILED when HCM reversal fails', async () => {
      requestRepo.findById.mockReturnValue(
        makeRequest({ status: RequestStatus.APPROVED }),
      );
      hcmService.postReversal.mockRejectedValue(new Error('HCM down'));

      await expect(service.cancelRequest('req-1')).rejects.toThrow(
        ConflictException,
      );
      expect(requestRepo.updateStatus).toHaveBeenCalledWith(
        'req-1',
        RequestStatus.CANCEL_FAILED,
      );
    });
  });
});
