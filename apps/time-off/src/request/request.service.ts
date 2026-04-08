import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DatabaseService } from '../database/database.service.js';
import { BalanceService } from '../balance/balance.service.js';
import { HcmRejectError, HcmService } from '../hcm/hcm.service.js';
import { RequestRepository, RequestRecord } from './request.repository.js';
import { RequestStatus } from './request-status.enum.js';
import { CreateRequestDto } from './dto/create-request.dto.js';

@Injectable()
export class RequestService {
  constructor(
    private readonly requestRepo: RequestRepository,
    private readonly balanceService: BalanceService,
    private readonly hcmService: HcmService,
    private readonly database: DatabaseService,
  ) {}

  submitRequest(dto: CreateRequestDto): RequestRecord {
    const id = randomUUID();

    const result = this.database.db.transaction(() => {
      if (
        !this.balanceService.validateSufficientBalance(
          dto.empId,
          dto.locationId,
          dto.days,
        )
      ) {
        return null;
      }

      this.requestRepo.create({
        id,
        emp_id: dto.empId,
        location_id: dto.locationId,
        type: dto.type,
        days: dto.days,
        start_date: dto.startDate,
        end_date: dto.endDate,
        status: RequestStatus.PENDING,
      });

      this.balanceService.reserveBalance(dto.empId, dto.locationId, dto.days);

      return this.requestRepo.findById(id)!;
    })();

    if (!result) {
      throw new UnprocessableEntityException('Insufficient balance');
    }

    return result;
  }

  async approveRequest(requestId: string): Promise<RequestRecord> {
    const request = this.requestRepo.findById(requestId);
    if (!request) throw new NotFoundException('Request not found');
    if (request.status !== RequestStatus.PENDING) {
      throw new ConflictException(
        `Cannot approve request in ${request.status} state`,
      );
    }

    // Pre-check balance before calling HCM
    if (
      !this.balanceService.validateSufficientBalance(
        request.emp_id,
        request.location_id,
        request.days,
      )
    ) {
      // Balance changed since submission — mark INVALID and release reservation
      this.database.db.transaction(() => {
        this.requestRepo.updateStatus(requestId, RequestStatus.INVALID);
        this.balanceService.releaseReservation(
          request.emp_id,
          request.location_id,
          request.days,
        );
      })();
      throw new ConflictException('Balance no longer sufficient');
    }

    // Call HCM (outside transaction — async HTTP)
    try {
      await this.hcmService.postDeduction(
        request.emp_id,
        request.location_id,
        request.days,
      );
    } catch (err) {
      // HCM rejected — mark FAILED and release reservation
      this.database.db.transaction(() => {
        this.requestRepo.updateStatus(requestId, RequestStatus.FAILED);
        this.balanceService.releaseReservation(
          request.emp_id,
          request.location_id,
          request.days,
        );
      })();

      if (err instanceof HcmRejectError) {
        throw new ConflictException(`HCM rejected deduction: ${err.message}`);
      }
      throw err;
    }

    // HCM confirmed — commit approval with double-check under lock
    const approved = this.database.db.transaction(() => {
      // Re-validate under transaction lock
      if (
        !this.balanceService.validateSufficientBalance(
          request.emp_id,
          request.location_id,
          request.days,
        )
      ) {
        this.requestRepo.updateStatus(requestId, RequestStatus.FAILED);
        this.balanceService.releaseReservation(
          request.emp_id,
          request.location_id,
          request.days,
        );
        return null;
      }

      this.requestRepo.updateStatus(requestId, RequestStatus.APPROVED);
      this.balanceService.confirmDeduction(
        request.emp_id,
        request.location_id,
        request.days,
      );
      return this.requestRepo.findById(requestId)!;
    })();

    if (!approved) {
      throw new ConflictException('Balance changed during HCM call');
    }

    return approved;
  }

  rejectRequest(requestId: string): RequestRecord {
    const request = this.requestRepo.findById(requestId);
    if (!request) throw new NotFoundException('Request not found');
    if (request.status !== RequestStatus.PENDING) {
      throw new ConflictException(
        `Cannot reject request in ${request.status} state`,
      );
    }

    this.database.db.transaction(() => {
      this.requestRepo.updateStatus(requestId, RequestStatus.REJECTED);
      this.balanceService.releaseReservation(
        request.emp_id,
        request.location_id,
        request.days,
      );
    })();

    return this.requestRepo.findById(requestId)!;
  }

  async cancelRequest(requestId: string): Promise<RequestRecord> {
    const request = this.requestRepo.findById(requestId);
    if (!request) throw new NotFoundException('Request not found');

    if (request.status === RequestStatus.PENDING) {
      return this.cancelPendingRequest(request);
    }

    if (request.status === RequestStatus.APPROVED) {
      return this.cancelApprovedRequest(request);
    }

    throw new ConflictException(
      `Cannot cancel request in ${request.status} state`,
    );
  }

  private cancelPendingRequest(request: RequestRecord): RequestRecord {
    this.database.db.transaction(() => {
      this.requestRepo.updateStatus(request.id, RequestStatus.CANCELLED);
      this.balanceService.releaseReservation(
        request.emp_id,
        request.location_id,
        request.days,
      );
    })();

    return this.requestRepo.findById(request.id)!;
  }

  private async cancelApprovedRequest(
    request: RequestRecord,
  ): Promise<RequestRecord> {
    try {
      await this.hcmService.postReversal(
        request.emp_id,
        request.location_id,
        request.days,
      );
    } catch {
      // HCM reversal failed
      this.requestRepo.updateStatus(request.id, RequestStatus.CANCEL_FAILED);
      throw new ConflictException('HCM reversal failed');
    }

    // HCM reversal succeeded
    this.database.db.transaction(() => {
      this.requestRepo.updateStatus(request.id, RequestStatus.CANCELLED);
      this.balanceService.restoreDeduction(
        request.emp_id,
        request.location_id,
        request.days,
      );
    })();

    return this.requestRepo.findById(request.id)!;
  }
}
