import { Body, Controller, Get, Param, ParseIntPipe, Post, Query, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { AuthenticatedUser } from '../auth/interfaces/auth-user.interface';
import { PartnerAccountActivationDto, PartnerActivationDto, PartnerApplicationDto, PartnerContactDto, PartnerDecisionDto } from './partners.dto';
import { PartnersService } from './partners.service';

@Controller('partners')
export class PartnersController {
  constructor(private readonly service: PartnersService) {}
  @Post('applications') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('CUSTOMER')
  submit(@CurrentUser() user:AuthenticatedUser,@Body() dto:PartnerApplicationDto){return this.service.submit(user.id,dto);}
  @Get('my-application') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('CUSTOMER','COMPANY_ADMIN')
  myApplication(@CurrentUser() user:AuthenticatedUser){return this.service.myApplication(user.id);}
  @Post('activate-my-application') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('CUSTOMER')
  activateMyApplication(@CurrentUser() user:AuthenticatedUser,@Body() dto:PartnerAccountActivationDto){return this.service.activateMyApplication(user.id,dto);}
  @Post('activate') activate(@Body() dto:PartnerActivationDto){return this.service.activate(dto);}
  @Get('applications') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('PLATFORM_ADMIN')
  list(@Query('status') status?:string,@Query('before') before?:string){return this.service.list(status,before===undefined?undefined:Number(before));}
  @Get('applications/:id/events') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('PLATFORM_ADMIN')
  events(@Param('id',ParseIntPipe) id:number){return this.service.events(id);}
  @Post('applications/:id/decision') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('PLATFORM_ADMIN')
  decide(@Param('id',ParseIntPipe) id:number,@CurrentUser() user:AuthenticatedUser,@Body() dto:PartnerDecisionDto){return this.service.decide(id,user.id,dto);}
  @Post('applications/:id/resend') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('PLATFORM_ADMIN')
  resend(@Param('id',ParseIntPipe) id:number,@CurrentUser() user:AuthenticatedUser){return this.service.resend(id,user.id);}
  @Post('companies/:id/contact') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('PLATFORM_ADMIN')
  contact(@Param('id',ParseIntPipe) id:number,@CurrentUser() user:AuthenticatedUser,@Body() dto:PartnerContactDto){return this.service.contact(id,user.id,dto);}
  @Get('companies/:id/contact') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('PLATFORM_ADMIN')
  contacts(@Param('id',ParseIntPipe) id:number){return this.service.contacts(id);}
  @Get('my-contact') @UseGuards(JwtAuthGuard,RolesGuard) @Roles('COMPANY_ADMIN')
  myContacts(@CurrentUser() user:AuthenticatedUser){return this.service.myContacts(user.id);}
}
