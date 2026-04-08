import { Controller, Get, Param, Query } from '@nestjs/common';
import { BalanceService } from './balance.service.js';

@Controller('balances')
export class BalanceController {
  constructor(private readonly balanceService: BalanceService) {}

  @Get(':empId')
  getBalances(
    @Param('empId') empId: string,
    @Query('locationId') locationId?: string,
  ) {
    if (locationId) {
      const balance = this.balanceService.getBalance(empId, locationId);
      if (!balance) {
        return {
          empId,
          locationId,
          total: 0,
          reserved: 0,
          deducted: 0,
          available: 0,
        };
      }
      return {
        ...balance,
        available: balance.total - balance.reserved - balance.deducted,
      };
    }

    const balances = this.balanceService.getBalancesByEmployee(empId);
    return balances.map((b) => ({
      ...b,
      available: b.total - b.reserved - b.deducted,
    }));
  }
}
