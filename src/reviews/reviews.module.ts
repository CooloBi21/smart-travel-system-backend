import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AuthModule } from '../auth/auth.module';
import { BookingsModule } from '../bookings/bookings.module';
import { CompaniesModule } from '../companies/companies.module';
import { ReviewsController } from './reviews.controller';
import { PublicReviewsController } from './public-reviews.controller';
import { ReviewsRepository } from './repositories/reviews.repository';
import { ReviewsService } from './reviews.service';

@Module({
  imports: [
    AuthModule,
    BookingsModule,
    CompaniesModule,
    AiModule,
  ],
  controllers: [ReviewsController, PublicReviewsController],
  providers: [
    ReviewsRepository,
    ReviewsService,
  ],
  exports: [ReviewsService],
})
export class ReviewsModule {}
