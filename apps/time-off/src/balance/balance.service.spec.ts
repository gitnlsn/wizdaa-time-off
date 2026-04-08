import { BalanceService } from './balance.service.js';
import { BalanceRepository, BalanceRecord } from './balance.repository.js';
import { DatabaseService } from '../database/database.service.js';

describe('BalanceService', () => {
  let service: BalanceService;
  let repo: jest.Mocked<BalanceRepository>;

  const mockBalance: BalanceRecord = {
    emp_id: 'emp-1',
    location_id: 'loc-us',
    total: 15,
    reserved: 3,
    deducted: 2,
    synced_at: '2026-01-01T00:00:00.000Z',
  };

  beforeEach(() => {
    repo = {
      getBalance: jest.fn(),
      getAllByEmployee: jest.fn(),
      getAll: jest.fn(),
      upsert: jest.fn(),
      updateTotal: jest.fn(),
      updateSyncedAt: jest.fn(),
      reserve: jest.fn(),
      releaseReservation: jest.fn(),
      confirmDeduction: jest.fn(),
      restoreDeduction: jest.fn(),
    } as unknown as jest.Mocked<BalanceRepository>;

    const mockDb = {} as DatabaseService;
    service = new BalanceService(repo, mockDb);
  });

  describe('getAvailable', () => {
    it('returns total - reserved - deducted', () => {
      repo.getBalance.mockReturnValue(mockBalance);
      expect(service.getAvailable('emp-1', 'loc-us')).toBe(10); // 15 - 3 - 2
    });

    it('returns 0 when no balance record exists', () => {
      repo.getBalance.mockReturnValue(undefined);
      expect(service.getAvailable('emp-x', 'loc-us')).toBe(0);
    });

    it('returns 0 when fully reserved and deducted', () => {
      repo.getBalance.mockReturnValue({
        ...mockBalance,
        total: 10,
        reserved: 5,
        deducted: 5,
      });
      expect(service.getAvailable('emp-1', 'loc-us')).toBe(0);
    });

    it('returns negative when overcommitted', () => {
      repo.getBalance.mockReturnValue({
        ...mockBalance,
        total: 5,
        reserved: 3,
        deducted: 4,
      });
      expect(service.getAvailable('emp-1', 'loc-us')).toBe(-2);
    });
  });

  describe('validateSufficientBalance', () => {
    it('returns true when available >= requested days', () => {
      repo.getBalance.mockReturnValue(mockBalance); // available = 10
      expect(service.validateSufficientBalance('emp-1', 'loc-us', 10)).toBe(true);
    });

    it('returns true when available > requested days', () => {
      repo.getBalance.mockReturnValue(mockBalance); // available = 10
      expect(service.validateSufficientBalance('emp-1', 'loc-us', 5)).toBe(true);
    });

    it('returns false when available < requested days', () => {
      repo.getBalance.mockReturnValue(mockBalance); // available = 10
      expect(service.validateSufficientBalance('emp-1', 'loc-us', 11)).toBe(false);
    });

    it('returns false when no balance exists', () => {
      repo.getBalance.mockReturnValue(undefined);
      expect(service.validateSufficientBalance('emp-x', 'loc-us', 1)).toBe(false);
    });

    it('returns true when requesting 0 days', () => {
      repo.getBalance.mockReturnValue(mockBalance);
      expect(service.validateSufficientBalance('emp-1', 'loc-us', 0)).toBe(true);
    });
  });

  describe('delegation to repository', () => {
    it('getBalance delegates to repo', () => {
      repo.getBalance.mockReturnValue(mockBalance);
      expect(service.getBalance('emp-1', 'loc-us')).toBe(mockBalance);
      expect(repo.getBalance).toHaveBeenCalledWith('emp-1', 'loc-us');
    });

    it('getBalancesByEmployee delegates to repo', () => {
      repo.getAllByEmployee.mockReturnValue([mockBalance]);
      expect(service.getBalancesByEmployee('emp-1')).toEqual([mockBalance]);
      expect(repo.getAllByEmployee).toHaveBeenCalledWith('emp-1');
    });

    it('reserveBalance delegates to repo', () => {
      service.reserveBalance('emp-1', 'loc-us', 3);
      expect(repo.reserve).toHaveBeenCalledWith('emp-1', 'loc-us', 3);
    });

    it('releaseReservation delegates to repo', () => {
      service.releaseReservation('emp-1', 'loc-us', 3);
      expect(repo.releaseReservation).toHaveBeenCalledWith('emp-1', 'loc-us', 3);
    });

    it('confirmDeduction delegates to repo', () => {
      service.confirmDeduction('emp-1', 'loc-us', 3);
      expect(repo.confirmDeduction).toHaveBeenCalledWith('emp-1', 'loc-us', 3);
    });

    it('restoreDeduction delegates to repo', () => {
      service.restoreDeduction('emp-1', 'loc-us', 3);
      expect(repo.restoreDeduction).toHaveBeenCalledWith('emp-1', 'loc-us', 3);
    });
  });
});
