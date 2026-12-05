
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash } from 'node:crypto';
import { EmbeddingProviderService } from '../ai/embedding-provider.service';
import {
  BehaviorSignalRecord,
  CandidateTourRecord,
  CompletedTourHistoryRecord,
  RecommendationRepository,
} from './repositories/recommendation.repository';
import {
  RecommendationScoring,
  RecommendationScoreBreakdown,
} from './recommendation.scoring';
import { UpdatePreferencesDto } from './dto/update-preferences.dto';

export interface RecommendationResult {
  tour: CandidateTourRecord;
  breakdown: RecommendationScoreBreakdown;
  reason: string;
}

interface RecommendationProfile {
  preferredCategoryId: number | null;
  preferredDestinationId: number | null;

  budgetMin: number;
  budgetMax: number | null;

  preferredDurationDays: number | null;
  travelStyle: string | null;
  travelWith: string | null;

  completedTourIds: number[];

  historyDestinationIds: number[];
  historyCategoryIds: number[];
  historyTravelStyles: string[];

  completedHistory: CompletedTourHistoryRecord[];

  favoriteTourIds: number[];

  behaviorTourScores: Map<number, number>;
}

const RECOMMENDATION_TOP_K = 10;
const HYBRID_ALGORITHM = 'AI_EMBEDDING_HYBRID';
const FALLBACK_ALGORITHM = 'RULE_BASED_HYBRID_FALLBACK';

const BEHAVIOR_WEIGHTS: Record<string, number> = {
  VIEW: 1,
  SEARCH: 1,
  FAVORITE: 3,
  BOOKING_INTENT: 4,
  BOOKING: 5,
  UNFAVORITE: -2,
};

@Injectable()
export class RecommendationService {
  private readonly logger = new Logger(RecommendationService.name);
  private readonly memoryEmbeddingCache = new Map<string, number[]>();

  constructor(
    private readonly recommendationRepository: RecommendationRepository,
    @Optional()
    private readonly embeddingsService?: EmbeddingProviderService,
  ) {}

  async generateRecommendations(
    userId: number,
    limit = RECOMMENDATION_TOP_K,
  ) {
    const profile =
      await this.buildRecommendationProfile(userId);

    const candidates =
      await this.recommendationRepository.getCandidateTours();

    const completedTourIds =
      new Set(profile.completedTourIds);

    const eligibleCandidates = candidates
      .filter(
        (candidate) =>
          !completedTourIds.has(
            candidate.tourId,
          ),
      );

    const semanticScores = await this.calculateSemanticScores(
      profile,
      eligibleCandidates,
    );
    const aiHybrid = semanticScores !== null;

    const rankedRecommendations = eligibleCandidates
      .map((candidate) => {
        const breakdown =
          RecommendationScoring.calculate(
            candidate,
            profile,
            profile.completedHistory,
          );
        const semanticScore = semanticScores?.get(candidate.tourId);
        const hybridBreakdown = semanticScore === undefined
          ? breakdown
          : RecommendationScoring.applySemanticScore(breakdown, semanticScore);

        return {
          tour: candidate,
          breakdown: hybridBreakdown,
          reason:
            this.buildRecommendationReason(
              candidate,
              hybridBreakdown,
              profile,
            ),
        };
      })
      .sort(
        (a, b) =>
          b.breakdown.finalScore - a.breakdown.finalScore ||
          b.tour.popularityCount - a.tour.popularityCount ||
          a.tour.tourId - b.tour.tourId,
      );

    const topRecommendations =
      rankedRecommendations.slice(0, limit);

    const personalized = this.hasPersonalizationSignals(profile);

    await this.recommendationRepository.createRecommendationRunWithItems(
      {
        userId,
        algorithmCode: aiHybrid ? HYBRID_ALGORITHM : FALLBACK_ALGORITHM,
        algorithmVersion: aiHybrid ? '3.0' : '2.0',
        context: {
          personalized,
          embeddingModel: aiHybrid ? this.embeddingsService?.getModel() : null,
          semanticWeight: aiHybrid ? 0.2 : 0,
          weights: {
            preference: 0.2,
            budget: 0.3,
            duration: 0.2,
            destination: 0.15,
            tourHistory: 0.1,
            behavior: 0.05,
          },
        },
      },
      topRecommendations.map(
        (recommendation, index) => ({
          tourId: recommendation.tour.tourId,
          rankPosition: index + 1,
          score: recommendation.breakdown.finalScore,
          reason: recommendation.reason,
        }),
      ),
    );

    return {
      items: topRecommendations,
      meta: {
        limit,
        candidateCount: candidates.length,
        algorithm: aiHybrid ? HYBRID_ALGORITHM : FALLBACK_ALGORITHM,
        embeddingModel: aiHybrid ? this.embeddingsService?.getModel() : null,
        scoreType: 'COMPATIBILITY_SCORE',
        personalized,
      },
    };
  }

  /**
   * Generate read-only recommendations for chatbot.
   *
   * Unlike generateRecommendations(), this method:
   * - Does not create recommendation runs.
   * - Does not create recommendation items.
   * - Does not calculate or persist embeddings.
   * - Reuses the customer's existing preferences and behavior.
   *
   * Important:
   * Return the complete ranked candidate list here.
   * The chatbot must apply the customer's current conversation
   * filters (budget, duration, travel style and departure date)
   * before limiting the final number of recommendations.
   *
   * The optional _limit parameter is retained temporarily
   * for compatibility with existing chatbot callers.
   */
  async generateChatbotRecommendations(
    userId: number,
    _limit?: number,
  ): Promise<RecommendationResult[]> {
    // Load the customer's existing personalization profile.
    const profile =
      await this.buildRecommendationProfile(userId);

    // Retrieve all currently eligible tours.
    const candidates =
      await this.recommendationRepository.getCandidateTours();

    // Exclude tours the customer has already completed.
    const completedTourIds =
      new Set(profile.completedTourIds);

    const recommendations = candidates
      .filter(
        (candidate) =>
          !completedTourIds.has(candidate.tourId),
      )
      .map((candidate) => {
        const breakdown =
          RecommendationScoring.calculate(
            candidate,
            profile,
            profile.completedHistory,
          );

        return {
          tour: candidate,
          breakdown,
          reason: this.buildRecommendationReason(
            candidate,
            breakdown,
            profile,
          ),
        };
      });

    // Sort all eligible candidates by personalization score.
    // Do not slice the list here: chatbot filters by the
    // customer's current message after this method returns.
    return recommendations.sort(
      (a, b) =>
        b.breakdown.finalScore -
          a.breakdown.finalScore ||
        b.tour.popularityCount -
          a.tour.popularityCount ||
        a.tour.tourId - b.tour.tourId,
    );
  }

  async getPreferences(userId: number) {
    return (await this.recommendationRepository.getUserPreferences(userId)) ?? {
      userId,
      preferredCategoryId: null,
      preferredDestinationId: null,
      budgetMin: 0,
      budgetMax: null,
      preferredDurationDays: null,
      travelStyle: null,
      travelWith: null,
    };
  }

  async updatePreferences(userId: number, dto: UpdatePreferencesDto) {
    const budgetMin = Number(dto.budgetMin);
    const budgetMax = dto.budgetMax === null || dto.budgetMax === undefined
      ? null
      : Number(dto.budgetMax);

    if (budgetMax !== null && budgetMax < budgetMin) {
      throw new BadRequestException(
        'Maximum budget must be greater than or equal to minimum budget.',
      );
    }

    const preferredCategoryId = dto.preferredCategoryId ?? null;
    const preferredDestinationId = dto.preferredDestinationId ?? null;
    const referencesValid = await this.recommendationRepository.areActiveReferences(
      preferredCategoryId,
      preferredDestinationId,
    );
    if (!referencesValid) {
      throw new BadRequestException('Selected category or destination is not active.');
    }

    const saved = await this.recommendationRepository.upsertUserPreferences({
      userId,
      preferredCategoryId,
      preferredDestinationId,
      budgetMin,
      budgetMax,
      preferredDurationDays: dto.preferredDurationDays ?? null,
      travelStyle: dto.travelStyle ?? null,
      travelWith: dto.travelWith ?? null,
    });
    if (!saved) throw new NotFoundException('Customer account not found.');
    return saved;
  }

  async buildRecommendationProfile(
    userId: number,
  ): Promise<RecommendationProfile> {
    const [
      preferences,
      history,
      favorites,
      behaviorSignals,
    ] = await Promise.all([
      this.recommendationRepository.getUserPreferences(userId),
      this.recommendationRepository.getCompletedTourHistory(userId),
      this.recommendationRepository.getFavoriteTours(userId),
      this.recommendationRepository.getBehaviorSignals(userId),
    ]);

    const completedTourIds = [
      ...new Set(
        history
          .filter((item) => item.bookingStatus === 'COMPLETED')
          .map((item) => item.tourId),
      ),
    ];

    const historyDestinationIds = [
      ...new Set(
        history.map((item) => item.destinationId),
      ),
    ];

    const historyCategoryIds = [
      ...new Set(
        history.map((item) => item.categoryId),
      ),
    ];

    const historyTravelStyles = [
      ...new Set(
        history.map((item) => item.travelStyle),
      ),
    ];

    const favoriteTourIds = [
      ...new Set(
        favorites.map((item) => item.tourId),
      ),
    ];

    const behaviorTourScores =
      this.buildBehaviorTourScores(
        behaviorSignals,
      );

    return {
      preferredCategoryId:
        preferences?.preferredCategoryId ?? null,

      preferredDestinationId:
        preferences?.preferredDestinationId ?? null,

      budgetMin:
        preferences?.budgetMin ?? 0,

      budgetMax:
        preferences?.budgetMax ?? null,

      preferredDurationDays:
        preferences?.preferredDurationDays ?? null,

      travelStyle:
        preferences?.travelStyle ?? null,

      travelWith:
        preferences?.travelWith ?? null,

      completedTourIds,

      historyDestinationIds,
      historyCategoryIds,
      historyTravelStyles,

      completedHistory: history,

      favoriteTourIds,

      behaviorTourScores,
    };
  }

  private buildBehaviorTourScores(
    signals: BehaviorSignalRecord[],
  ): Map<number, number> {
    const scores = new Map<number, number>();

    for (const signal of signals) {
      if (signal.tourId === null) {
        continue;
      }

      const weight =
        BEHAVIOR_WEIGHTS[signal.actionType] ?? 0;

      if (weight === 0) {
        continue;
      }

      const currentScore =
        scores.get(signal.tourId) ?? 0;

      scores.set(
        signal.tourId,
        currentScore + weight,
      );
    }

    return scores;
  }

  private hasPersonalizationSignals(profile: RecommendationProfile): boolean {
    return Boolean(
      profile.preferredCategoryId ||
      profile.preferredDestinationId ||
      profile.budgetMax !== null ||
      profile.preferredDurationDays ||
      profile.travelStyle ||
      profile.completedHistory.length ||
      profile.favoriteTourIds.length ||
      profile.behaviorTourScores.size,
    );
  }

  private buildRecommendationReason(
    candidate: CandidateTourRecord,
    breakdown: RecommendationScoreBreakdown,
    profile: RecommendationProfile,
  ): string {
    const reasons: string[] = [];

    if (
      profile.preferredCategoryId !== null &&
      candidate.categoryId === profile.preferredCategoryId
    ) {
      reasons.push('đúng danh mục tour bạn đã chọn');
    }

    if (
      profile.travelStyle !== null &&
      candidate.travelStyle === profile.travelStyle
    ) {
      reasons.push('đúng phong cách du lịch bạn yêu thích');
    }

    const price = candidate.minPrice === null ? null : Number(candidate.minPrice);
    const budgetMin = Number(profile.budgetMin);
    const budgetMax = profile.budgetMax === null ? null : Number(profile.budgetMax);
    if (price !== null && budgetMax !== null && price > budgetMax) {
      reasons.push(
        `vượt ngân sách mong muốn (${this.formatVnd(price)} so với tối đa ${this.formatVnd(budgetMax)})`,
      );
    } else if (
      price !== null &&
      price >= budgetMin &&
      (budgetMax === null || price <= budgetMax)
    ) {
      reasons.push('nằm trong khoảng ngân sách mong muốn');
    } else if (price !== null && budgetMin > 0 && price < budgetMin) {
      reasons.push('thấp hơn mức ngân sách tối thiểu bạn đã chọn');
    }

    if (
      profile.preferredDurationDays !== null &&
      candidate.durationDays === profile.preferredDurationDays
    ) {
      reasons.push(`đúng thời lượng ${profile.preferredDurationDays} ngày mong muốn`);
    } else if (profile.preferredDurationDays !== null) {
      reasons.push(
        `thời lượng ${candidate.durationDays} ngày khác mức ${profile.preferredDurationDays} ngày mong muốn`,
      );
    }

    if (
      profile.preferredDestinationId !== null &&
      candidate.destinationId === profile.preferredDestinationId
    ) {
      reasons.push('đúng điểm đến bạn quan tâm');
    }

    if (breakdown.tourHistory >= 0.8) {
      reasons.push('tương đồng với booking và đánh giá trước đây');
    }

    if (breakdown.behavior >= 0.8) {
      reasons.push(
        'được ưu tiên từ tour yêu thích hoặc tương tác của bạn',
      );
    }

    if ((breakdown.semantic ?? 0) >= 0.72) {
      reasons.push('nội dung tour tương đồng về ngữ nghĩa với sở thích của bạn');
    }

    if (reasons.length === 0) {
      return candidate.popularityCount > 0
        ? 'Đề xuất phổ biến do hồ sơ cá nhân hóa hiện chưa có đủ tín hiệu.'
        : 'Tour đang còn lịch khởi hành và chỗ trống.';
    }

    if (reasons.length === 1) {
      return `${this.capitalize(reasons[0])}.`;
    }

    return `${this.capitalize(
      reasons.slice(0, -1).join(', '),
    )} và ${reasons[reasons.length - 1]}.`;
  }

  private capitalize(value: string): string {
    return value.charAt(0).toUpperCase() + value.slice(1);
  }

  private formatVnd(value: number): string {
    return `${new Intl.NumberFormat('vi-VN').format(value)}đ`;
  }

  private async calculateSemanticScores(
    profile: RecommendationProfile,
    candidates: CandidateTourRecord[],
  ): Promise<Map<number, number> | null> {
    if (!this.embeddingsService?.isConfigured() || candidates.length === 0) {
      return null;
    }

    try {
      const model = this.embeddingsService.getModel();
      const candidateDocuments = candidates.map((candidate) => ({
        candidate,
        text: this.buildTourSemanticDocument(candidate),
      }));
      const embeddings = new Map<number, number[]>();
      const uncached: typeof candidateDocuments = [];

      for (const document of candidateDocuments) {
        const hash = this.hashContent(document.text);
        const memoryKey = `${document.candidate.tourId}:${model}:${hash}`;
        const memoryValue = this.memoryEmbeddingCache.get(memoryKey);
        const cached = memoryValue ?? await this.recommendationRepository
          .getTourEmbeddingCache(document.candidate.tourId, model, hash);

        if (cached) {
          embeddings.set(document.candidate.tourId, cached);
          this.memoryEmbeddingCache.set(memoryKey, cached);
        } else {
          uncached.push(document);
        }
      }

      if (uncached.length > 0) {
        const generated = await this.embeddingsService.embed(
          uncached.map((item) => item.text),
          'RETRIEVAL_DOCUMENT',
        );
        await Promise.all(uncached.map(async (item, index) => {
          const embedding = generated.embeddings[index];
          if (!embedding) return;
          const hash = this.hashContent(item.text);
          const memoryKey = `${item.candidate.tourId}:${model}:${hash}`;
          embeddings.set(item.candidate.tourId, embedding);
          this.memoryEmbeddingCache.set(memoryKey, embedding);
          await this.recommendationRepository.upsertTourEmbeddingCache(
            item.candidate.tourId,
            model,
            hash,
            embedding,
          );
        }));
      }

      const profileDocument = this.buildProfileSemanticDocument(profile, candidates);
      const profileResult = await this.embeddingsService.embed(
        [profileDocument],
        'RETRIEVAL_QUERY',
      );
      const profileEmbedding = profileResult.embeddings[0];
      if (!profileEmbedding) return null;

      return new Map(candidates.map((candidate) => [
        candidate.tourId,
        this.cosineSimilarity(profileEmbedding, embeddings.get(candidate.tourId) ?? []),
      ]));
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown semantic ranking error.';
      this.logger.warn(`Semantic recommendation unavailable; using rule-based fallback: ${message}`);
      return null;
    }
  }

  private buildTourSemanticDocument(candidate: CandidateTourRecord): string {
    return [
      `Tour: ${candidate.title}`,
      `Description: ${candidate.description ?? ''}`,
      `Destination: ${candidate.destinationName}`,
      `Category: ${candidate.categoryCode}`,
      `Travel style: ${candidate.travelStyle}`,
      `Duration: ${candidate.durationDays} days`,
      `Itinerary: ${candidate.itineraryText ?? ''}`,
      `Services: ${candidate.servicesText ?? ''}`,
    ].join('\n').slice(0, 3000);
  }

  private buildProfileSemanticDocument(
    profile: RecommendationProfile,
    candidates: CandidateTourRecord[],
  ): string {
    const preferredCategory = candidates.find(
      (item) => item.categoryId === profile.preferredCategoryId,
    )?.categoryCode;
    const preferredDestination = candidates.find(
      (item) => item.destinationId === profile.preferredDestinationId,
    )?.destinationName;
    const historyCandidates = candidates.filter((item) =>
      profile.historyCategoryIds.includes(item.categoryId)
      || profile.historyDestinationIds.includes(item.destinationId)
      || profile.historyTravelStyles.includes(item.travelStyle));

    return [
      `Preferred destination: ${preferredDestination ?? 'not specified'}`,
      `Preferred category: ${preferredCategory ?? 'not specified'}`,
      `Preferred travel style: ${profile.travelStyle ?? 'not specified'}`,
      `Preferred travel group: ${profile.travelWith ?? 'not specified'}`,
      `Preferred duration: ${profile.preferredDurationDays ?? 'not specified'} days`,
      `Budget range: ${profile.budgetMin} to ${profile.budgetMax ?? 'not specified'} VND`,
      `Past interests: ${historyCandidates.map((item) =>
        `${item.destinationName}, ${item.categoryCode}, ${item.travelStyle}`).join('; ') || 'none'}`,
    ].join('\n');
  }

  private hashContent(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private cosineSimilarity(left: number[], right: number[]): number {
    if (left.length === 0 || left.length !== right.length) return 0;
    let dot = 0;
    let leftMagnitude = 0;
    let rightMagnitude = 0;
    for (let index = 0; index < left.length; index += 1) {
      const leftValue = left[index] ?? 0;
      const rightValue = right[index] ?? 0;
      dot += leftValue * rightValue;
      leftMagnitude += leftValue * leftValue;
      rightMagnitude += rightValue * rightValue;
    }
    if (leftMagnitude === 0 || rightMagnitude === 0) return 0;
    const cosine = dot / (Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude));
    return Math.max(0, Math.min(1, cosine));
  }
}

