import {
  Controller,
  Get,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { PaymentsService } from './payments.service';

@Controller('payments/vnpay')
export class VnpayController {
  constructor(
    private readonly paymentsService: PaymentsService,
  ) {}

  @Get('ipn')
  handleIpn(@Query() query: Record<string, string>) {
    return this.paymentsService.handleVnpayIpn(query);
  }

  @Get('return')
  async handleReturn(
    @Query() query: Record<string, string>,
    @Res() response: Response,
  ) {
    const redirectUrl =
      await this.paymentsService.getVnpayReturnRedirect(query);
    return response.redirect(302, redirectUrl);
  }
}
