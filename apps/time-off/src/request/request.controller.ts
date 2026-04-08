import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { RequestService } from './request.service.js';
import { CreateRequestDto } from './dto/create-request.dto.js';
import { UpdateRequestDto } from './dto/update-request.dto.js';
import { RequestStatus } from './request-status.enum.js';

@Controller('requests')
export class RequestController {
  constructor(private readonly requestService: RequestService) {}

  @Post()
  create(@Body() dto: CreateRequestDto) {
    return this.requestService.submitRequest(dto);
  }

  @Patch(':id')
  @HttpCode(200)
  async update(@Param('id') id: string, @Body() dto: UpdateRequestDto) {
    switch (dto.status) {
      case RequestStatus.APPROVED:
        return this.requestService.approveRequest(id);
      case RequestStatus.REJECTED:
        return this.requestService.rejectRequest(id);
      case RequestStatus.CANCELLED:
        return this.requestService.cancelRequest(id);
      default:
        return this.requestService.approveRequest(id); // will throw appropriate error
    }
  }
}
