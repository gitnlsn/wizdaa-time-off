import { IsEnum } from 'class-validator';
import { RequestStatus } from '../request-status.enum.js';

export class UpdateRequestDto {
  @IsEnum(RequestStatus)
  status: RequestStatus;
}
