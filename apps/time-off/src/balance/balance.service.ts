import { Injectable } from '@nestjs/common';
import { BalanceRecord, BalanceRepository } from './balance.repository.js';
import { DatabaseService } from '../database/database.service.js';

@Injectable()
export class BalanceService {
  constructor(
    private readonly balanceRepo: BalanceRepository,
    private readonly database: DatabaseService,
  ) {}

  getBalance(empId: string, locationId: string): BalanceRecord | undefined {
    return this.balanceRepo.getBalance(empId, locationId);
  }

  getBalancesByEmployee(empId: string): BalanceRecord[] {
    return this.balanceRepo.getAllByEmployee(empId);
  }

  getAvailable(empId: string, locationId: string): number {
    const balance = this.balanceRepo.getBalance(empId, locationId);
    if (!balance) return 0;
    return balance.total - balance.reserved - balance.deducted;
  }

  validateSufficientBalance(
    empId: string,
    locationId: string,
    days: number,
  ): boolean {
    return this.getAvailable(empId, locationId) >= days;
  }

  reserveBalance(empId: string, locationId: string, days: number): void {
    this.balanceRepo.reserve(empId, locationId, days);
  }

  releaseReservation(empId: string, locationId: string, days: number): void {
    this.balanceRepo.releaseReservation(empId, locationId, days);
  }

  confirmDeduction(empId: string, locationId: string, days: number): void {
    this.balanceRepo.confirmDeduction(empId, locationId, days);
  }

  restoreDeduction(empId: string, locationId: string, days: number): void {
    this.balanceRepo.restoreDeduction(empId, locationId, days);
  }
}
