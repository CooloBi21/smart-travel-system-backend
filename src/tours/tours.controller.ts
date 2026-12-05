import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CurrentCompany } from '../companies/decorators/current-company.decorator';
import { ActiveCompanyGuard } from '../companies/guards/active-company.guard';
import { CompanyRecord } from '../companies/repositories/companies.repository';
import { CreateTourDto } from './dto/create-tour.dto';
import { UpdateTourDto } from './dto/update-tour.dto';
import { ReplaceTourItineraryDto } from './dto/replace-tour-itinerary.dto';
import { ReplaceTourServicesDto } from './dto/replace-tour-services.dto';
import { ReplaceTourImagesDto } from './dto/replace-tour-images.dto';
import { ToursService } from './tours.service';

@Controller('tours')
export class ToursController {
  constructor(
    private readonly toursService: ToursService,
  ) {}

  @Get('public')
  getPublishedTours() {
    return this.toursService.getPublishedTours();
  }

  @Get('public/:companySlug/:tourSlug')
  getPublishedTour(
    @Param('companySlug') companySlug: string,
    @Param('tourSlug') tourSlug: string,
  ) {
    return this.toursService.getPublishedTour(
      companySlug,
      tourSlug,
    );
  }

  @Get('public/:companySlug/:tourSlug/itinerary')
  getPublishedTourItinerary(
    @Param('companySlug') companySlug: string,
    @Param('tourSlug') tourSlug: string,
  ) {
    return this.toursService.getPublishedTourItinerary(
      companySlug,
      tourSlug,
    );
  }

  @Get('public/:companySlug/:tourSlug/services')
  getPublishedTourServices(
    @Param('companySlug') companySlug: string,
    @Param('tourSlug') tourSlug: string,
  ) {
    return this.toursService.getPublishedTourServices(
      companySlug,
      tourSlug,
    );
  }

  @Get('public/:companySlug/:tourSlug/images')
  getPublishedTourImages(
    @Param('companySlug') companySlug: string,
    @Param('tourSlug') tourSlug: string,
  ) {
    return this.toursService.getPublishedTourImages(companySlug, tourSlug);
  }

  @Post()
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  createTour(
    @CurrentCompany() company: CompanyRecord,
    @Body() dto: CreateTourDto,
  ) {
    return this.toursService.createTour(
      company,
      dto,
    );
  }

  @Get('mine')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  getMyTours(
    @CurrentCompany() company: CompanyRecord,
  ) {
    return this.toursService.getMyTours(company);
  }

  @Get('mine/:id')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  getMyTourById(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
  ) {
    return this.toursService.getMyTourById(
      company,
      tourId,
    );
  }

  @Get('mine/:id/itinerary')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  getMyTourItinerary(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
  ) {
    return this.toursService.getMyTourItinerary(company, tourId);
  }

  @Put('mine/:id/itinerary')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  replaceMyTourItinerary(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
    @Body() dto: ReplaceTourItineraryDto,
  ) {
    return this.toursService.replaceMyTourItinerary(
      company,
      tourId,
      dto,
    );
  }

  @Get('mine/:id/services')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  getMyTourServices(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
  ) {
    return this.toursService.getMyTourServices(company, tourId);
  }

  @Put('mine/:id/services')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  replaceMyTourServices(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
    @Body() dto: ReplaceTourServicesDto,
  ) {
    return this.toursService.replaceMyTourServices(
      company,
      tourId,
      dto,
    );
  }

  @Get('mine/:id/images')
  @UseGuards(JwtAuthGuard, RolesGuard, ActiveCompanyGuard)
  @Roles('COMPANY_ADMIN')
  getMyTourImages(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
  ) {
    return this.toursService.getMyTourImages(company, tourId);
  }

  @Put('mine/:id/images')
  @UseGuards(JwtAuthGuard, RolesGuard, ActiveCompanyGuard)
  @Roles('COMPANY_ADMIN')
  replaceMyTourImages(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
    @Body() dto: ReplaceTourImagesDto,
  ) {
    return this.toursService.replaceMyTourImages(company, tourId, dto);
  }

  @Patch('mine/:id')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  updateMyTour(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
    @Body() dto: UpdateTourDto,
  ) {
    return this.toursService.updateMyTour(
      company,
      tourId,
      dto,
    );
  }

  @Patch('mine/:id/publish')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  publishMyTour(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
  ) {
    return this.toursService.publishMyTour(
      company,
      tourId,
    );
  }

  @Patch('mine/:id/pause')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  pauseMyTour(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
  ) {
    return this.toursService.pauseMyTour(
      company,
      tourId,
    );
  }

  @Patch('mine/:id/archive')
  @UseGuards(
    JwtAuthGuard,
    RolesGuard,
    ActiveCompanyGuard,
  )
  @Roles('COMPANY_ADMIN')
  archiveMyTour(
    @CurrentCompany() company: CompanyRecord,
    @Param('id', ParseIntPipe) tourId: number,
  ) {
    return this.toursService.archiveMyTour(
      company,
      tourId,
    );
  }
}
