import { Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { EmailManagementService } from './email-management.service';

@Controller('platform/email-notifications')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('PLATFORM_ADMIN')
export class EmailManagementController {
  constructor(private readonly service: EmailManagementService) {}

  @Get('summary') summary() { return this.service.summary(); }

  @Get() list(@Query() query: { page?: string; pageSize?: string; status?: string; type?: string; search?: string }) {
    return this.service.list(query);
  }

  @Get(':id') details(@Param('id', ParseIntPipe) id: number) {
    return this.service.details(id);
  }

  @Post(':id/retry') retry(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthenticatedUser) {
    return this.service.retry(id, user.id);
  }
}
