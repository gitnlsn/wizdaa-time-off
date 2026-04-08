import { SyncService } from './sync.service.js';
import { SyncRepository } from './sync.repository.js';
import { BalanceRepository, BalanceRecord } from '../balance/balance.repository.js';
import { RequestRepository, RequestRecord } from '../request/request.repository.js';
import { HcmService } from '../hcm/hcm.service.js';
import { DatabaseService } from '../database/database.service.js';
import { RequestStatus } from '../request/request-status.enum.js';

describe('SyncService', () => {
  let service: SyncService;
  let syncRepo: jest.Mocked<SyncRepository>;
  let balanceRepo: jest.Mocked<BalanceRepository>;
  let requestRepo: jest.Mocked<RequestRepository>;
  let hcmService: jest.Mocked<HcmService>;

  const makeBalance = (overrides?: Partial<BalanceRecord>): BalanceRecord => ({
    emp_id: 'emp-1',
    location_id: 'loc-us',
    total: 15,
    reserved: 3,
    deducted: 2,
    synced_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  });

  const makePendingRequest = (
    overrides?: Partial<RequestRecord>,
  ): RequestRecord => ({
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

  beforeEach(() => {
    syncRepo = {
      insertSyncLog: jest.fn(),
      setLastBatchSync: jest.fn(),
      getLastBatchSync: jest.fn(),
      getSyncLogs: jest.fn(),
    } as unknown as jest.Mocked<SyncRepository>;

    balanceRepo = {
      getBalance: jest.fn(),
      upsert: jest.fn(),
      updateTotal: jest.fn(),
      updateSyncedAt: jest.fn(),
    } as unknown as jest.Mocked<BalanceRepository>;

    requestRepo = {
      findPendingByEmpAndLocation: jest.fn(),
      updateStatus: jest.fn(),
    } as unknown as jest.Mocked<RequestRepository>;

    hcmService = {
      getBalance: jest.fn(),
      getBatchBalances: jest.fn(),
    } as unknown as jest.Mocked<HcmService>;

    const mockDb = {
      db: {
        transaction: jest.fn((fn: (...args: unknown[]) => unknown) => {
          return (...args: unknown[]) => fn(...args);
        }),
      },
    };

    service = new SyncService(
      syncRepo,
      balanceRepo,
      requestRepo,
      hcmService,
      mockDb as unknown as DatabaseService,
    );
  });

  // ─── runBatchSync ─────────────────────────────────────────────────

  describe('runBatchSync', () => {
    it('inserts new employee/location records', async () => {
      hcmService.getBatchBalances.mockResolvedValue([
        { empId: 'emp-new', locationId: 'loc-us', balance: 20 },
      ]);
      balanceRepo.getBalance.mockReturnValue(undefined);

      const result = await service.runBatchSync();

      expect(result).toEqual({ synced: 1, drifts: 0, flagged: 0 });
      expect(balanceRepo.upsert).toHaveBeenCalledWith(
        'emp-new',
        'loc-us',
        20,
        expect.any(String),
      );
    });

    it('updates synced_at when no drift', async () => {
      hcmService.getBatchBalances.mockResolvedValue([
        { empId: 'emp-1', locationId: 'loc-us', balance: 15 },
      ]);
      balanceRepo.getBalance.mockReturnValue(makeBalance({ total: 15 }));

      const result = await service.runBatchSync();

      expect(result).toEqual({ synced: 1, drifts: 0, flagged: 0 });
      expect(balanceRepo.updateSyncedAt).toHaveBeenCalled();
      expect(balanceRepo.updateTotal).not.toHaveBeenCalled();
    });

    it('detects drift and updates total', async () => {
      hcmService.getBatchBalances.mockResolvedValue([
        { empId: 'emp-1', locationId: 'loc-us', balance: 20 },
      ]);
      balanceRepo.getBalance.mockReturnValue(makeBalance({ total: 15 }));
      requestRepo.findPendingByEmpAndLocation.mockReturnValue([]);

      const result = await service.runBatchSync();

      expect(result.drifts).toBe(1);
      expect(balanceRepo.updateTotal).toHaveBeenCalledWith(
        'emp-1',
        'loc-us',
        20,
        expect.any(String),
      );
      expect(syncRepo.insertSyncLog).toHaveBeenCalledWith(
        'emp-1',
        'loc-us',
        15,
        20,
        5, // drift = 20 - 15
        0,
      );
    });

    it('flags pending requests when drift makes balance insufficient', async () => {
      hcmService.getBatchBalances.mockResolvedValue([
        { empId: 'emp-1', locationId: 'loc-us', balance: 3 },
      ]);
      balanceRepo.getBalance.mockReturnValue(
        makeBalance({ total: 15, deducted: 2 }),
      );
      requestRepo.findPendingByEmpAndLocation.mockReturnValue([
        makePendingRequest({ id: 'req-1', days: 3 }),
        makePendingRequest({ id: 'req-2', days: 2 }),
      ]);

      const result = await service.runBatchSync();

      // newAvailable = 3 (hcm balance) - 2 (deducted) = 1
      // totalReserved = 3 + 2 = 5, which is > 1
      expect(result.flagged).toBe(2);
      expect(requestRepo.updateStatus).toHaveBeenCalledWith(
        'req-1',
        RequestStatus.NEEDS_REVALIDATION,
      );
      expect(requestRepo.updateStatus).toHaveBeenCalledWith(
        'req-2',
        RequestStatus.NEEDS_REVALIDATION,
      );
    });

    it('does not flag requests when drift increases balance', async () => {
      hcmService.getBatchBalances.mockResolvedValue([
        { empId: 'emp-1', locationId: 'loc-us', balance: 25 },
      ]);
      balanceRepo.getBalance.mockReturnValue(
        makeBalance({ total: 15, reserved: 3, deducted: 2 }),
      );
      requestRepo.findPendingByEmpAndLocation.mockReturnValue([
        makePendingRequest({ days: 3 }),
      ]);

      const result = await service.runBatchSync();

      // newAvailable = 25 - 2 = 23, totalReserved = 3, 3 < 23 → no flag
      expect(result.flagged).toBe(0);
      expect(requestRepo.updateStatus).not.toHaveBeenCalled();
    });

    it('handles multiple records in batch', async () => {
      hcmService.getBatchBalances.mockResolvedValue([
        { empId: 'emp-1', locationId: 'loc-us', balance: 15 },
        { empId: 'emp-2', locationId: 'loc-uk', balance: 10 },
        { empId: 'emp-3', locationId: 'loc-us', balance: 5 },
      ]);

      balanceRepo.getBalance
        .mockReturnValueOnce(makeBalance({ total: 15 })) // no drift
        .mockReturnValueOnce(undefined) // new record
        .mockReturnValueOnce(makeBalance({ emp_id: 'emp-3', total: 8 })); // drift

      requestRepo.findPendingByEmpAndLocation.mockReturnValue([]);

      const result = await service.runBatchSync();

      expect(result.synced).toBe(3);
      expect(result.drifts).toBe(1);
      expect(syncRepo.setLastBatchSync).toHaveBeenCalled();
    });
  });

  // ─── refreshBalance ───────────────────────────────────────────────

  describe('refreshBalance', () => {
    it('creates new balance record for unknown employee', async () => {
      hcmService.getBalance.mockResolvedValue({
        empId: 'emp-new',
        locationId: 'loc-us',
        balance: 20,
        asOf: '2026-04-08T00:00:00Z',
      });
      balanceRepo.getBalance.mockReturnValue(undefined);

      await service.refreshBalance('emp-new', 'loc-us');

      expect(balanceRepo.upsert).toHaveBeenCalledWith(
        'emp-new',
        'loc-us',
        20,
        expect.any(String),
      );
    });

    it('updates synced_at when no drift', async () => {
      hcmService.getBalance.mockResolvedValue({
        empId: 'emp-1',
        locationId: 'loc-us',
        balance: 15,
        asOf: '2026-04-08T00:00:00Z',
      });
      balanceRepo.getBalance.mockReturnValue(makeBalance({ total: 15 }));

      await service.refreshBalance('emp-1', 'loc-us');

      expect(balanceRepo.updateSyncedAt).toHaveBeenCalled();
      expect(balanceRepo.updateTotal).not.toHaveBeenCalled();
    });

    it('updates total when drift detected', async () => {
      hcmService.getBalance.mockResolvedValue({
        empId: 'emp-1',
        locationId: 'loc-us',
        balance: 20,
        asOf: '2026-04-08T00:00:00Z',
      });
      balanceRepo.getBalance.mockReturnValue(makeBalance({ total: 15 }));

      await service.refreshBalance('emp-1', 'loc-us');

      expect(balanceRepo.updateTotal).toHaveBeenCalledWith(
        'emp-1',
        'loc-us',
        20,
        expect.any(String),
      );
    });

    it('does not flag requests during realtime refresh', async () => {
      hcmService.getBalance.mockResolvedValue({
        empId: 'emp-1',
        locationId: 'loc-us',
        balance: 5,
        asOf: '2026-04-08T00:00:00Z',
      });
      balanceRepo.getBalance.mockReturnValue(makeBalance({ total: 15 }));

      await service.refreshBalance('emp-1', 'loc-us');

      expect(requestRepo.findPendingByEmpAndLocation).not.toHaveBeenCalled();
      expect(requestRepo.updateStatus).not.toHaveBeenCalled();
    });
  });
});
