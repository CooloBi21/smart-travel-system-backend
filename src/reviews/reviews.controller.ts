import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Roles } from '../auth/decorators/roles.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentCompany } from '../companies/decorators/current-company.decorator';
import { ActiveCompanyGuard } from '../companies/guards/active-company.guard';
import { ReviewsService } from './reviews.service';
import { CreateReviewDto } from './dto/create-review.dto';
import { UpdateReviewDto } from './dto/update-review.dto';

@Controller('reviews')
@UseGuards(JwtAuthGuard)
export class ReviewsController {
  constructor(
    private readonly reviewsService: ReviewsService,
  ) {}

  @Post()
  @UseGuards(RolesGuard)
  @Roles('CUSTOMER')
  async createReview(
    @Req() request: { user: { id: number } },
    @Body() dto: CreateReviewDto,
  ) {
    return this.reviewsService.createReview(
      request.user.id,
      dto,
    );
  }

  @Get('mine')
  @UseGuards(RolesGuard)
  @Roles('CUSTOMER')
  async getMyReviews(
    @Req() request: { user: { id: number } },
  ) {
    return this.reviewsService.getMyReviews(
      request.user.id,
    );
  }

  @Get('company')
  @UseGuards(RolesGuard, ActiveCompanyGuard)
  @Roles('COMPANY_ADMIN')
  async getCompanyReviews(
    @CurrentCompany() company: { id: number },
  ) {
    return this.reviewsService.getCompanyReviews(
      company.id,
    );
  }

  @Get('mine/:reviewId')
  @UseGuards(RolesGuard)
  @Roles('CUSTOMER')
  async getMyReviewById(
    @Req() request: { user: { id: number } },
    @Param('reviewId', ParseIntPipe) reviewId: number,
  ) {
    return this.reviewsService.getMyReviewById(
      request.user.id,
      reviewId,
    );
  }

  @Patch('mine/:reviewId')
  @UseGuards(RolesGuard)
  @Roles('CUSTOMER')
  async updateReview(
    @Req() request: { user: { id: number } },
    @Param('reviewId', ParseIntPipe) reviewId: number,
    @Body() dto: UpdateReviewDto,
  ) {
    return this.reviewsService.updateReview(
      request.user.id,
      reviewId,
      dto,
    );
  }
}
