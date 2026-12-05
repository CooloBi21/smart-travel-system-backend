import {
  Body,
  Controller,
  Param,
  ParseIntPipe,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { CreatePaymentDto } from './dto/create-payment.dto';
import { SimulatePaymentDto } from './dto/simulate-payment.dto';
import { PaymentsService } from './payments.service';
import type { Request } from 'express';

@Controller('payments')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('CUSTOMER')
export class PaymentsController {
  constructor(
    private readonly paymentsService: PaymentsService,
  ) {}

  @Post()
  async createPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePaymentDto,
  ) {
    return this.paymentsService.createPayment(
      user.id,
      dto.bookingId,
    );
  }

  @Post(':paymentId/simulate')
  async simulatePayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseIntPipe) paymentId: number,
    @Body() dto: SimulatePaymentDto,
  ) {
    return this.paymentsService.simulatePayment(
      user.id,
      paymentId,
      dto,
    );
  }

  @Post('vnpay/create')
  async createVnpayPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePaymentDto,
    @Req() request: Request,
  ) {
    const forwardedFor = request.headers['x-forwarded-for'];
    const clientIp = Array.isArray(forwardedFor)
      ? forwardedFor[0]
      : forwardedFor?.split(',')[0]?.trim() || request.ip;

    return this.paymentsService.createVnpayPayment(
      user.id,
      dto.bookingId,
      clientIp || '127.0.0.1',
    );
  }

  @Post(':paymentId/vnpay/reconcile')
  reconcileVnpayPayment(
    @CurrentUser() user: AuthenticatedUser,
    @Param('paymentId', ParseIntPipe) paymentId: number,
    @Req() request: Request,
  ) {
    return this.paymentsService.reconcileVnpayPayment(
      user.id,
      paymentId,
      request.ip || '127.0.0.1',
    );
  }
}
