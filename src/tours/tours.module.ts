import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CompaniesModule } from '../companies/companies.module';
import { ToursController } from './tours.controller';
import { ToursRepository } from './repositories/tours.repository';
import { TourItinerariesRepository } from './repositories/tour-itineraries.repository';
import { TourServicesRepository } from './repositories/tour-services.repository';
import { TourImagesRepository } from './repositories/tour-images.repository';
import { ToursService } from './tours.service';

@Module({
  imports: [
    AuthModule,
    CompaniesModule,
  ],
  controllers: [
    ToursController,
  ],
  providers: [
    ToursService,
    ToursRepository,
    TourItinerariesRepository,
    TourServicesRepository,
    TourImagesRepository,
  ],
  exports: [
    ToursService,
    ToursRepository,
    TourItinerariesRepository,
    TourServicesRepository,
    TourImagesRepository,
  ],
})
export class ToursModule {}
