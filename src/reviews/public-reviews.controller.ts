import { Controller, Get, Param } from '@nestjs/common';
import { ReviewsService } from './reviews.service';

@Controller('tours/public/:companySlug/:tourSlug/reviews')
export class PublicReviewsController {
  constructor(private readonly reviewsService: ReviewsService) {}

  @Get()
  getReviews(@Param('companySlug') companySlug: string, @Param('tourSlug') tourSlug: string) {
    return this.reviewsService.getPublicReviews(companySlug, tourSlug);
  }
}
