import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { AiService } from '../ai/ai.service';
import { GeminiSentimentService } from '../ai/gemini-sentiment.service';
import { BookingsRepository } from '../bookings/repositories/bookings.repository';
import {
  ReviewRecord,
  ReviewsRepository,
} from './repositories/reviews.repository';
import { CreateReviewDto } from './dto/create-review.dto';
import { UpdateReviewDto } from './dto/update-review.dto';

@Injectable()
export class ReviewsService {
  private readonly logger = new Logger(ReviewsService.name);
  private readonly sentimentTimeoutMs = 5000;

  constructor(
    private readonly reviewsRepository: ReviewsRepository,
    private readonly bookingsRepository: BookingsRepository,
    private readonly aiService: AiService,
    @Optional() private readonly geminiSentiment?: GeminiSentimentService,
  ) {}

  async getPublicReviews(companySlug: string, tourSlug: string) {
    const result = await this.reviewsRepository.findPublicByTour(companySlug, tourSlug);
    if (!result) throw new NotFoundException('Tour not found.');
    return result;
  }

  async createReview(
    userId: number,
    dto: CreateReviewDto,
  ): Promise<ReviewRecord> {
    this.validateUserId(userId);

    const booking =
      await this.bookingsRepository.findById(
        dto.bookingId,
      );

    if (!booking) {
      throw new NotFoundException(
        'Booking not found.',
      );
    }

    if (booking.userId !== userId) {
      throw new NotFoundException(
        'Booking not found.',
      );
    }

    if (booking.status !== 'COMPLETED') {
      throw new ConflictException(
        'Only completed bookings can be reviewed.',
      );
    }

    const existingReview =
      await this.reviewsRepository.findByBookingId(
        dto.bookingId,
      );

    if (existingReview) {
      throw new ConflictException(
        'This booking has already been reviewed.',
      );
    }

    let review: ReviewRecord;

    try {
      review = await this.reviewsRepository.create(
        dto.bookingId,
        userId,
        dto.rating,
        dto.comment,
      );
    } catch (error) {
      if (this.isUniqueViolation(error)) {
        throw new ConflictException(
          'This booking has already been reviewed.',
        );
      }

      throw error;
    }

    return this.analyzePersistedReview(review);
  }

  async getMyReviews(
    userId: number,
  ) {
    this.validateUserId(userId);

    return this.reviewsRepository.findByUserId(
      userId,
    );
  }

  async getCompanyReviews(companyId: number) {
    if (
      !Number.isInteger(companyId) ||
      companyId <= 0
    ) {
      throw new BadRequestException(
        'Authenticated company is invalid.',
      );
    }

    const reviews =
      await this.reviewsRepository.findByCompanyId(
        companyId,
      );

    const ratingDistribution: Record<number, number> = {
      1: 0,
      2: 0,
      3: 0,
      4: 0,
      5: 0,
    };

    let totalRating = 0;

    for (const review of reviews) {
      totalRating += review.rating;
      ratingDistribution[review.rating] += 1;
    }

    return {
      items: reviews,
      summary: {
        totalReviews: reviews.length,
        averageRating:
          reviews.length > 0
            ? Number(
                (totalRating / reviews.length).toFixed(1),
              )
            : 0,
        ratingDistribution,
      },
    };
  }

  async getMyReviewById(
    userId: number,
    reviewId: number,
  ) {
    this.validateUserId(userId);
    this.validateId(reviewId, 'review ID');

    const review =
      await this.reviewsRepository.findByIdAndUserId(
        reviewId,
        userId,
      );

    if (!review) {
      throw new NotFoundException(
        'Review not found.',
      );
    }

    return review;
  }

  async updateReview(
    userId: number,
    reviewId: number,
    dto: UpdateReviewDto,
  ): Promise<ReviewRecord> {
    this.validateUserId(userId);
    this.validateId(reviewId, 'review ID');

    const review =
      await this.reviewsRepository.findByIdAndUserId(
        reviewId,
        userId,
      );

    if (!review) {
      throw new NotFoundException(
        'Review not found.',
      );
    }

    const updatedReview =
      await this.reviewsRepository.update(
        reviewId,
        userId,
        dto.rating,
        dto.comment,
      );

    if (!updatedReview) {
      throw new NotFoundException(
        'Review not found.',
      );
    }

    return this.analyzePersistedReview(updatedReview);
  }

  private async analyzePersistedReview(
    review: ReviewRecord,
  ): Promise<ReviewRecord> {
    try {
      const sentiment = await this.withSentimentTimeout(
        (async () => (await this.geminiSentiment?.classify(review.comment)) ??
          this.aiService.analyzeSentiment({ text: review.comment }))(),
      );

      return (
        (await this.reviewsRepository.updateSentiment(
          review.id,
          sentiment.label,
          sentiment.confidence,
          sentiment.modelVersion,
          review.comment,
        )) ?? review
      );
    } catch (error) {
      const reason =
        error instanceof Error
          ? error.name
          : 'UnknownError';

      this.logger.warn(
        `Sentiment analysis skipped for review ${review.id}: ${reason}`,
      );

      return review;
    }
  }

  private async withSentimentTimeout<T>(
    operation: Promise<T>,
  ): Promise<T> {
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    try {
      const timeout = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => {
            const error = new Error('Sentiment analysis timed out.');
            error.name = 'SentimentTimeoutError';
            reject(error);
          },
          this.sentimentTimeoutMs,
        );
      });

      return await Promise.race([operation, timeout]);
    } finally {
      if (timeoutId !== undefined) {
        clearTimeout(timeoutId);
      }
    }
  }

  private validateUserId(userId: number): void {
    if (
      !Number.isInteger(userId) ||
      userId <= 0
    ) {
      throw new BadRequestException(
        'Authenticated user is invalid.',
      );
    }
  }

  private validateId(
    id: number,
    fieldName: string,
  ): void {
    if (
      !Number.isInteger(id) ||
      id <= 0
    ) {
      throw new BadRequestException(
        `Invalid ${fieldName}.`,
      );
    }
  }

  private isUniqueViolation(error: unknown): boolean {
    return (
      typeof error === 'object' &&
      error !== null &&
      (error as { code?: unknown }).code === '23505'
    );
  }
}
