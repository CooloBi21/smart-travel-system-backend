import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';

import { GeminiChatService } from '../ai/gemini-chat.service';
import { RecommendationService } from '../recommendation/recommendation.service';
import { DeparturesRepository } from '../departures/repositories/departures.repository';
import { TravelStylesService } from '../travel-styles/travel-styles.service';

import {
  ChatbotRepository,
  ChatMessageRecord,
} from './chatbot.repository';

type ChatConstraints = {
  budgetMin: number | null;
  budgetMax: number | null;
  travelersCount: number | null;
  budgetIsGroup: boolean;
  budgetWasGroup: boolean;
  budgetNeedsClarification: boolean;
  durationMin: number | null;
  durationMax: number | null;
  destinationNames: string[];
  excludedDestinationNames: string[];
  destinationRequested: boolean;
  travelKeywords: string[];
  travelStyleLabel: string | null;
  departureFrom: Date | null;
  departureTo: Date | null;
  departurePeriodLabel: string | null;
};

type ChatbotTour = {
  tour: {
    tourId: number;
    title: string;
    slug: string;
    companySlug?: string;
    destinationName: string;
    durationDays: number;
    travelStyle: string;
    categoryCode: string;
    description: string | null;
    itineraryText: string | null;
    servicesText: string | null;
    primaryImageUrl: string | null;
    minPrice: number | null;
  };
  breakdown: {
    finalScore: number;
  };
  reason: string;
};

const MAX_HISTORY_MESSAGES = 12;
const MAX_RECOMMENDATIONS = 5;

const TRAVEL_STYLE_GROUPS = [
  {
    label: 'Biển / resort / nghỉ dưỡng',
    triggers: ['bien', 'resort', 'beach', 'nghi duong', 'dao'],
    searchableTerms: [
      'bien',
      'resort',
      'beach',
      'nghi duong',
      'dao',
      'ven bien',
    ],
  },
  {
    label: 'Núi / trekking / khám phá thiên nhiên',
    triggers: [
      'trekking',
      'leo nui',
      'cam trai',
      'camping',
      'kham pha thien nhien',
      'du lich nui',
    ],
    searchableTerms: [
      'trekking',
      'leo nui',
      'cam trai',
      'camping',
      'nui',
      'thien nhien',
      'rung',
    ],
  },
  {
    label: 'Văn hóa / lịch sử',
    triggers: ['van hoa', 'lich su', 'di tich', 'bao tang'],
    searchableTerms: [
      'van hoa',
      'lich su',
      'di tich',
      'bao tang',
      'kien truc',
    ],
  },
  {
    label: 'Ẩm thực',
    triggers: ['am thuc', 'an uong', 'food tour', 'mon ngon'],
    searchableTerms: [
      'am thuc',
      'an uong',
      'food',
      'mon ngon',
      'dac san',
    ],
  },
];

@Injectable()
export class ChatbotService {
  constructor(
    private readonly chatbotRepository: ChatbotRepository,
    private readonly recommendationService: RecommendationService,
    private readonly departuresRepository: DeparturesRepository,
    private readonly travelStylesService: TravelStylesService,
    @Optional() private readonly geminiChatService?: GeminiChatService,
  ) {}

  async generateResponse(
    userId: number,
    message: string,
    sessionId?: number,
  ) {
    const normalizedMessage = message.trim();

    if (!normalizedMessage) {
      throw new BadRequestException(
        'Vui lòng nhập nội dung cần tư vấn.',
      );
    }

    let activeSessionId: number;

    if (sessionId === undefined) {
      const session =
        await this.chatbotRepository.createSession(userId);

      activeSessionId = session.id;
    } else {
      const session =
        await this.chatbotRepository.findSessionByIdForUser(
          sessionId,
          userId,
        );

      if (!session) {
        throw new NotFoundException(
          'Không tìm thấy cuộc hội thoại.',
        );
      }

      activeSessionId = sessionId;
    }

    await this.chatbotRepository.saveMessage(
      activeSessionId,
      'CUSTOMER',
      normalizedMessage,
      null,
    );

    // Lấy lịch sử của đúng phiên hội thoại đã được xác thực theo userId.
    const allMessages =
      await this.chatbotRepository.getMessages(activeSessionId);

    const recentMessages = allMessages.slice(
      -MAX_HISTORY_MESSAGES,
    );

    const latestCustomerText = [...recentMessages].reverse().find(item => item.senderType === 'CUSTOMER')?.messageText ?? '';
    const conversationIntent = this.classifyConversationIntent(latestCustomerText);
    const shortResponse = this.buildNonSearchResponse(conversationIntent, latestCustomerText);
    if (shortResponse) {
      await this.chatbotRepository.saveMessage(activeSessionId, 'AI_ASSISTANT', shortResponse, null);
      return {
        sessionId: activeSessionId,
        message: shortResponse,
        source: 'CONVERSATION_ROUTER',
        responseMode: 'RULE_BASED',
        generationModel: null,
        intentMode: 'RULE_BASED',
        intentModel: null,
        recommendations: [],
        appliedFilters: { destinationNames: [], excludedDestinationNames: [], destinationRequested: false,
          budgetMin: null, budgetMax: null, travelersCount: null, budgetIsGroup: false,
          budgetNeedsClarification: false, durationMin: null, durationMax: null,
          travelStyle: null, departurePeriod: null },
        generatedAt: new Date().toISOString(),
      };
    }

    // Các tiêu chí mới nhất trong hội thoại sẽ cập nhật tiêu chí cũ.
    const styles = await this.travelStylesService.getAll();

    // Hàm này dùng hồ sơ sở thích, lịch sử tour, yêu thích
    // và hành vi của khách hàng; không tạo recommendation run
    // và không tính/lưu embedding trong mỗi lượt chat.
    const personalizedResults =
      await this.recommendationService
        .generateChatbotRecommendations(userId, 30);

    const activeDestinations = await this.chatbotRepository.getActiveDestinationNames?.();
    const destinationNames = [...new Set(
      (activeDestinations !== undefined ? activeDestinations : personalizedResults.map(item => item.tour.destinationName))
        .map(name => this.normalizeText(name)),
    )];
    const eligibleResults = activeDestinations === undefined
      ? personalizedResults
      : personalizedResults.filter(item => destinationNames.includes(this.normalizeText(item.tour.destinationName)));
    const constraints = this.extractConstraints(recentMessages, styles, destinationNames);
    const previousAssistantMessages = recentMessages.filter(item => item.senderType === 'AI_ASSISTANT').map(item => item.messageText);
    const previouslyShownTourIds = conversationIntent.alternativeTour
      ? this.extractPreviouslyShownTourIds(previousAssistantMessages, eligibleResults) : new Set<number>();
    const previouslyShownDepartureDates = conversationIntent.alternativeDeparture
      ? this.extractPreviouslyShownDepartureDates(previousAssistantMessages) : new Set<string>();

    // Supplement only missing criteria. Explicit deterministic filters always win.
    // Destination stays rule-based if the customer explicitly removed that filter.
    const customerMessages = recentMessages.filter(item => item.senderType === 'CUSTOMER')
      .map(item => item.messageText);
    const intent = await this.geminiChatService?.extractIntent?.({
      messages: customerMessages,
      destinationNames,
    });
    let intentApplied = false;
    if (intent) {
      if (constraints.budgetMin === null && constraints.budgetMax === null &&
          (intent.budget.min !== null || intent.budget.max !== null)) {
        constraints.budgetMin = intent.budget.min;
        constraints.budgetMax = intent.budget.max;
        intentApplied = true;
      }
      if (constraints.durationMin === null && constraints.durationMax === null &&
          (intent.duration.min !== null || intent.duration.max !== null)) {
        constraints.durationMin = intent.duration.min;
        constraints.durationMax = intent.duration.max;
        intentApplied = true;
      }
      const explicitlyClearedDestination = constraints.destinationRequested || customerMessages.some(text =>
        /\b(khong gioi han diem den|bat ky diem den nao)\b/.test(this.normalizeText(text)),
      );
      if (!explicitlyClearedDestination && constraints.destinationNames.length === 0 && intent.destinationNames.length > 0) {
        constraints.destinationNames = intent.destinationNames.map(name => this.normalizeText(name));
        intentApplied = true;
      }
    }


    const tourIds = eligibleResults.map(
      (item) => item.tour.tourId,
    );

    // Chỉ lấy lịch khởi hành thực tế còn chỗ.
    const bookableDepartures =
      tourIds.length > 0
        ? await this.departuresRepository
            .findBookableByTourIds(tourIds)
        : [];

    const departuresByTourId = new Map<
      number,
      typeof bookableDepartures
    >();

    for (const departure of bookableDepartures) {
      const current =
        departuresByTourId.get(departure.tourId) ?? [];

      current.push(departure);

      departuresByTourId.set(
        departure.tourId,
        current,
      );
    }

    const rankedEligibleResults = [...eligibleResults].sort((a, b) => {
      const aPreferred = this.matchesTravelStyle(a.tour as ChatbotTour['tour'], constraints.travelKeywords) ? 1 : 0;
      const bPreferred = this.matchesTravelStyle(b.tour as ChatbotTour['tour'], constraints.travelKeywords) ? 1 : 0;
      return bPreferred - aPreferred || b.breakdown.finalScore - a.breakdown.finalScore;
    });
    const matchedRecommendations = rankedEligibleResults
      .filter((item) => {
        const tour = item.tour as ChatbotTour['tour'];

        if (constraints.budgetIsGroup || constraints.budgetNeedsClarification) return false;

        if (constraints.destinationNames.length > 0 &&
            !constraints.destinationNames.includes(this.normalizeText(tour.destinationName))) {
          return false;
        }
        if (constraints.destinationRequested && constraints.destinationNames.length === 0) return false;
        if (constraints.excludedDestinationNames.includes(this.normalizeText(tour.destinationName))) return false;
        if (previouslyShownTourIds.has(tour.tourId)) return false;

        if (
          constraints.durationMin !== null &&
          tour.durationDays < constraints.durationMin
        ) {
          return false;
        }

        if (
          constraints.durationMax !== null &&
          tour.durationDays > constraints.durationMax
        ) {
          return false;
        }

        return true;
      })
      .map((item) => {
        const tour = item.tour as ChatbotTour['tour'];

        const tourDepartures =
          departuresByTourId.get(tour.tourId) ?? [];

        const matchingDepartures = tourDepartures.filter(
          (departure) => {
            const departureDate = this.toDate(
              departure.departureDate,
            );

            const price = Number(
              departure.pricePerPerson,
            );

            if (constraints.travelersCount !== null &&
                (typeof departure.reservedSlots !== 'number' || !Number.isFinite(Number(departure.capacity)) ||
                  Number(departure.capacity) - departure.reservedSlots < constraints.travelersCount)) return false;

            if (
              constraints.budgetMin !== null &&
              price < constraints.budgetMin
            ) {
              return false;
            }

            if (
              constraints.budgetMax !== null &&
              price > constraints.budgetMax
            ) {
              return false;
            }

            if (
              constraints.departureFrom !== null &&
              departureDate < constraints.departureFrom
            ) {
              return false;
            }

            if (
              constraints.departureTo !== null &&
              departureDate > constraints.departureTo
            ) {
              return false;
            }

            const localDate = new Intl.DateTimeFormat('en-CA', {
              timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit',
            }).format(departureDate);
            if (previouslyShownDepartureDates.has(localDate)) return false;

            return true;
          },
        );

        if (matchingDepartures.length === 0) {
          return null;
        }

        const sortedDepartures = [...matchingDepartures].sort(
          (a, b) =>
            this.toDate(a.departureDate).getTime() -
            this.toDate(b.departureDate).getTime(),
        );

        const departureOptions = sortedDepartures
          .slice(0, 3)
          .map((departure) => {
            const reservedSlots =
              typeof departure.reservedSlots === 'number'
                ? departure.reservedSlots
                : null;

            const availableSeats =
              reservedSlots === null
                ? null
                : Math.max(
                    0,
                    Number(departure.capacity) -
                      reservedSlots,
                  );

            return {
              departureId: departure.id,
              departureDate: this.toDate(
                departure.departureDate,
              ).toISOString(),
              pricePerPerson: Number(
                departure.pricePerPerson,
              ),
              availableSeats,
            };
          });

        const lowestDeparturePrice = Math.min(
          ...matchingDepartures.map((departure) =>
            Number(departure.pricePerPerson),
          ),
        );

        const additionalReasons =
          this.buildConstraintReasons(constraints);

        return {
          tourId: tour.tourId,
          title: tour.title,
          slug: tour.slug,
          companySlug: tour.companySlug ?? null,
          tourUrl: tour.companySlug ? `/tours/${encodeURIComponent(tour.companySlug)}/${encodeURIComponent(tour.slug)}` : null,
          destinationName: tour.destinationName,
          durationDays: tour.durationDays,
          travelStyle: tour.travelStyle,
          imageUrl: tour.primaryImageUrl,
          minPrice: lowestDeparturePrice,
          reason: [
            item.reason,
            ...additionalReasons,
          ]
            .filter(Boolean)
            .join(' '),
          score: item.breakdown.finalScore,
          departures: departureOptions,
          itineraryText: tour.itineraryText,
          servicesText: tour.servicesText,
        };
      })
      .filter(
        (
          item,
        ): item is NonNullable<typeof item> =>
          item !== null,
      )
      .slice(0, MAX_RECOMMENDATIONS);

    const recommendations = conversationIntent.alternativeItinerary ? [] : matchedRecommendations;

    const baseResponse = this.buildResponse(
      recommendations,
      constraints,
      conversationIntent,
    );
    const budgetScope = constraints.budgetNeedsClarification ? 'ambiguous' : constraints.budgetWasGroup ? 'group' :
      constraints.budgetMin !== null || constraints.budgetMax !== null ? 'per_person' : 'unspecified';
    const responseIntent = conversationIntent.alternativeItinerary ? 'alternative_itinerary' : conversationIntent.itineraryDetail ? 'itinerary' : conversationIntent.comparison ? 'comparison' :
      conversationIntent.alternativeDeparture ? 'alternative_departure' : conversationIntent.alternativeTour ? 'alternative_tour' : 'recommendation';
    const geminiReply = await this.geminiChatService?.generateResponse?.({
      matchedCount: recommendations.length,
      hasBudget: constraints.budgetMin !== null || constraints.budgetMax !== null,
      hasDuration: constraints.durationMin !== null || constraints.durationMax !== null,
      hasDestination: constraints.destinationRequested || constraints.destinationNames.length > 0,
      hasStyle: constraints.travelKeywords.length > 0,
      hasDeparturePeriod: constraints.departurePeriodLabel !== null,
      hasTravelers: constraints.travelersCount !== null,
      budgetScope,
      responseIntent,
      constraints: {
        destinationNames: constraints.destinationNames,
        budgetMin: constraints.budgetMin,
        budgetMax: constraints.budgetMax,
        durationMin: constraints.durationMin,
        durationMax: constraints.durationMax,
        travelersCount: constraints.travelersCount,
        travelStyle: constraints.travelStyleLabel,
        departurePeriod: constraints.departurePeriodLabel,
      },
      previouslyShownTourIds: [...previouslyShownTourIds],
      options: recommendations.slice(0, 3).map((item) => ({
        tourId: item.tourId,
        title: item.title,
        destinationName: item.destinationName,
        durationDays: item.durationDays,
        minPrice: item.minPrice,
        reason: item.reason.slice(0, 500),
        departures: item.departures.map(departure => ({
          date: departure.departureDate,
          pricePerPerson: departure.pricePerPerson,
          availableSeats: departure.availableSeats,
        })),
        itinerary: responseIntent === 'itinerary' ? item.itineraryText?.slice(0, 1200) ?? null : null,
        services: responseIntent === 'itinerary' ? item.servicesText?.slice(0, 800) ?? null : null,
      })),
    });
    const response = geminiReply
      ? [geminiReply.answer, baseResponse, geminiReply.question].filter(Boolean).join('\n\n')
      : baseResponse;

    await this.chatbotRepository.saveMessage(
      activeSessionId,
      'AI_ASSISTANT',
      response,
      null,
    );

    return {
      sessionId: activeSessionId,
      message: response,
      source: 'PERSONALIZED_RECOMMENDATION_ENGINE',
      responseMode: geminiReply ? 'GEMINI_ASSISTED' : 'RULE_BASED',
      generationModel: geminiReply?.model ?? null,
      intentMode: intentApplied ? 'GEMINI_ENRICHED' : 'RULE_BASED',
      intentModel: intentApplied ? intent?.model ?? null : null,
      recommendations,
      appliedFilters: {
        destinationNames: constraints.destinationNames,
        excludedDestinationNames: constraints.excludedDestinationNames,
        destinationRequested: constraints.destinationRequested,
        budgetMin: constraints.budgetMin,
        budgetMax: constraints.budgetMax,
        travelersCount: constraints.travelersCount,
        budgetIsGroup: constraints.budgetIsGroup,
        budgetWasGroup: constraints.budgetWasGroup,
        budgetNeedsClarification: constraints.budgetNeedsClarification,
        durationMin: constraints.durationMin,
        durationMax: constraints.durationMax,
        travelStyle: constraints.travelStyleLabel,
        departurePeriod: constraints.departurePeriodLabel,
      },
      generatedAt: new Date().toISOString(),
    };
  }

  private extractConstraints(
    messages: ChatMessageRecord[],
    styles: { code: string; name: string }[] = [],
    destinationNames: string[] = [],
  ): ChatConstraints {
    const constraints: ChatConstraints = {
      budgetMin: null,
      budgetMax: null,
      travelersCount: null,
      budgetIsGroup: false,
      budgetWasGroup: false,
      budgetNeedsClarification: false,
      durationMin: null,
      durationMax: null,
      destinationNames: [],
      excludedDestinationNames: [],
      destinationRequested: false,
      travelKeywords: [],
      travelStyleLabel: null,
      departureFrom: null,
      departureTo: null,
      departurePeriodLabel: null,
    };

    let unresolvedDestination = false;
    let clarificationPending = false;
    for (const message of messages) {
      if (message.senderType !== 'CUSTOMER') {
        if (message.senderType === 'AI_ASSISTANT' && constraints.destinationRequested &&
            /chua tim thay/.test(this.normalizeText(message.messageText))) {
          unresolvedDestination = true;
        }
        continue;
      }

      const text = this.normalizeText(
        message.messageText,
      );

      const exclusionPattern = /\b(?:khong muon di|khong muon den|loai tru|bo qua)\s+([^,.!?]+)/g;
      for (const match of text.matchAll(exclusionPattern)) {
        const namedMatches = this.matchDestinationNames(match[1], destinationNames);
        const fallbackName = this.normalizeText(match[1]).replace(/^(?:toi|den|di)\s+/, '').trim();
        const excluded = namedMatches.length ? namedMatches : fallbackName.length >= 2 && fallbackName.length <= 80 ? [fallbackName] : [];
        constraints.excludedDestinationNames = [...new Set([...constraints.excludedDestinationNames, ...excluded])];
      }
      const positiveDestinationText = text.replace(exclusionPattern, ' ');

      // Only match known destination names, not the origin after "từ".
      const destinations = this.matchDestinationNames(positiveDestinationText, destinationNames);
      if (/\b(khong gioi han diem den|bat ky diem den nao)\b/.test(text)) {
        constraints.destinationNames = [];
        constraints.destinationRequested = false;
        unresolvedDestination = false;
      } else if (destinations.length > 0) {
        constraints.destinationNames = destinations;
        constraints.destinationRequested = true;
        unresolvedDestination = false;
      } else if (this.isExplicitDestinationChange(text)) {
        constraints.destinationNames = [];
        constraints.destinationRequested = true;
        unresolvedDestination = true;
      } else if (unresolvedDestination && this.classifyConversationIntent(message.messageText).topicChange) {
        constraints.destinationNames = [];
        constraints.destinationRequested = false;
        unresolvedDestination = false;
      }

      const travelers = text.match(/\b(\d{1,2})\s*(?:nguoi|khach)\b/);
      if (travelers) {
        const count = Number(travelers[1]);
        if (count >= 1 && count <= 100) constraints.travelersCount = count;
      } else if (/\b(nguoi yeu|ban doi|vo chong|ca hai|hai dua|hai chung minh)\b/.test(text)) {
        constraints.travelersCount = 2;
      }

      const budget = this.parseBudget(text);

      if (budget) {
        constraints.budgetMin = budget.min;
        constraints.budgetMax = budget.max;
        if (/\b(tong ngan sach|ca nhom|cho ca nhom|ngan sach ca nhom|cho ca hai|tong cho hai|ca hai nguoi)\b/.test(text)) {
          constraints.budgetIsGroup = true;
          constraints.budgetWasGroup = true;
          constraints.budgetNeedsClarification = false;
          clarificationPending = false;
        } else if (/\b(moi nguoi|theo dau nguoi)\b/.test(text)) {
          constraints.budgetIsGroup = false;
          constraints.budgetWasGroup = false;
          constraints.budgetNeedsClarification = false;
          clarificationPending = false;
        } else if (travelers || constraints.travelersCount !== null) {
          constraints.budgetNeedsClarification = true;
          clarificationPending = true;
        }
      } else if (clarificationPending && !travelers && !/\b(cho ca nhom|ca nhom|cho ca hai|ca hai nguoi|moi nguoi|theo dau nguoi)\b/.test(text)) {
        constraints.budgetNeedsClarification = false;
        constraints.budgetIsGroup = false;
        clarificationPending = false;
      } else if (clarificationPending && /\b(cho ca nhom|ca nhom|cho ca hai|ca hai nguoi|moi nguoi|theo dau nguoi)\b/.test(text)) {
        constraints.budgetNeedsClarification = false;
        constraints.budgetIsGroup = /\b(cho ca nhom|ca nhom|cho ca hai|ca hai nguoi)\b/.test(text);
        constraints.budgetWasGroup = constraints.budgetIsGroup;
        clarificationPending = false;
      }

      const duration = this.parseDuration(text);

      if (duration) {
        constraints.durationMin = duration.min;
        constraints.durationMax = duration.max;
      }

      const styleGroups = TRAVEL_STYLE_GROUPS.filter(
        (group) =>
          group.triggers.some((trigger) =>
            text.includes(trigger),
          ),
      );

      if (styleGroups.length > 0) {
        constraints.travelKeywords = [
          ...new Set(
            styleGroups.flatMap(
              (group) => group.searchableTerms,
            ),
          ),
        ];

        constraints.travelStyleLabel = styleGroups
          .map((group) => group.label)
          .join(' / ');
      }

      if (/\b(thu gian|nghi ngoi|nghi duong|met|thuong mat)\b/.test(text)) {
        constraints.travelKeywords = [...new Set([...constraints.travelKeywords, 'relax', 'nghi duong', 'thu gian', 'yen tinh'])];
        constraints.travelStyleLabel = 'nghỉ ngơi / thư giãn';
      }

      const dynamicStyles = styles.filter((style) => {
        const code = this.normalizeText(style.code);
        const name = this.normalizeText(style.name);
        const words = ` ${text.replace(/[^a-z0-9_]+/g, ' ')} `;
        return [code, name].some((value) => value.length >= 2 &&
          words.includes(` ${value.replace(/[^a-z0-9_]+/g, ' ')} `));
      });
      if (dynamicStyles.length > 0) {
        constraints.travelKeywords = [...new Set([
          ...constraints.travelKeywords,
          ...dynamicStyles.flatMap((style) => [style.code, style.name]),
        ])];
        constraints.travelStyleLabel = dynamicStyles.map((style) => style.name).join(' / ');
      }

      const dateWindow = this.parseDeparturePeriod(text);

      if (dateWindow) {
        constraints.departureFrom = dateWindow.from;
        constraints.departureTo = dateWindow.to;
        constraints.departurePeriodLabel =
          dateWindow.label;
      }
    }

    if (constraints.budgetIsGroup && constraints.travelersCount) {
      if (constraints.budgetMin !== null) constraints.budgetMin = Math.ceil(constraints.budgetMin / constraints.travelersCount);
      if (constraints.budgetMax !== null) constraints.budgetMax = Math.floor(constraints.budgetMax / constraints.travelersCount);
      constraints.budgetIsGroup = false;
    }

    return constraints;
  }

  private matchDestinationNames(text: string, names: string[]): string[] {
    const words = ` ${text.replace(/[^a-z0-9]+/g, ' ').trim()} `;
    const normalized = [...new Set(names.map((name) => this.normalizeText(name)))];
    const matched: string[] = [];
    for (const name of normalized.sort((a, b) => b.length - a.length)) {
      const phrase = name.replace(/[^a-z0-9]+/g, ' ').trim();
      if (!phrase) continue;
      const needle = ` ${phrase} `;
      let position = words.indexOf(needle);
      while (position !== -1) {
        const prefix = words.slice(0, position).trim();
        // "đi từ Đà Nẵng" is an origin, not a requested destination.
        if (!/\b(tu|xuat phat o|khoi hanh o)\s*$/.test(prefix)) {
          if (!matched.some((longer) => ` ${longer} `.includes(` ${name} `))) {
            matched.push(name);
          }
          break;
        }
        position = words.indexOf(needle, position + 1);
      }
    }
    return matched;
  }

  private parseBudget(
    text: string,
  ): { min: number | null; max: number | null } | null {
    const groupedVnd = text.match(/(\d{1,3}(?:[ .]\d{3})+|\d{6,})\s*(?:vnd|dong|d)\b/);
    if (groupedVnd) {
      const amount = Number(groupedVnd[1].replace(/[ .]/g, ''));
      if (Number.isSafeInteger(amount) && amount > 0) {
        const prefix = text.slice(0, groupedVnd.index ?? 0).trim();
        if (/\b(tu|tren|it nhat|toi thieu)\s*$/.test(prefix)) return { min: amount, max: null };
        return { min: null, max: amount };
      }
    }

    const rangeMatch = text.match(
      /(\d+(?:[.,]\d+)?)\s*(?:-|–|—|den|toi)\s*(\d+(?:[.,]\d+)?)\s*(trieu|tr|m|nghin|ngan|k)\b/,
    );

    if (rangeMatch) {
      const first = this.parseNumber(rangeMatch[1]);
      const second = this.parseNumber(rangeMatch[2]);

      const multiplier = /^(nghin|ngan|k)$/.test(rangeMatch[3]) ? 1_000 : 1_000_000;
      return {
        min: Math.min(first, second) * multiplier,
        max: Math.max(first, second) * multiplier,
      };
    }

    const singleMatch = text.match(
      /(\d+(?:[.,]\d+)?)\s*(trieu|tr|m|nghin|ngan|k)\b/,
    );

    if (!singleMatch) {
      return null;
    }

    const multiplier = /^(nghin|ngan|k)$/.test(singleMatch[2]) ? 1_000 : 1_000_000;
    const amount = this.parseNumber(singleMatch[1]) * multiplier;

    // A qualifier must be immediately before the monetary amount.
    // "từ Đà Nẵng, ngân sách dưới 3 triệu" must not become a minimum.
    const prefix = text.slice(0, singleMatch.index ?? 0).trim();
    if (/\b(tu|tren|it nhat|toi thieu)\s*$/.test(prefix)) {
      return {
        min: amount,
        max: null,
      };
    }

    return {
      min: null,
      max: amount,
    };
  }

  private parseDuration(
    text: string,
  ): { min: number | null; max: number | null } | null {
    const rangeMatch = text.match(
      /(\d+)\s*(?:-|–|—|den|toi)\s*(\d+)\s*ngay\b/,
    );

    if (rangeMatch) {
      const first = Number(rangeMatch[1]);
      const second = Number(rangeMatch[2]);

      return {
        min: Math.min(first, second),
        max: Math.max(first, second),
      };
    }

    const singleMatch = text.match(
      /(\d+)\s*ngay\b/,
    );

    if (!singleMatch) {
      return null;
    }

    const days = Number(singleMatch[1]);
    const prefix = text.slice(0, singleMatch.index ?? 0).trim();
    if (/\b(toi da|khong qua|khong vuot qua|duoi|nhieu nhat)\s*$/.test(prefix)) {
      return { min: null, max: days };
    }
    if (/\b(tu|it nhat|toi thieu|tren)\s*$/.test(prefix)) {
      return { min: days, max: null };
    }

    return {
      min: days,
      max: days,
    };
  }

  private parseDeparturePeriod(
    text: string,
  ): {
    from: Date;
    to: Date;
    label: string;
  } | null {
    const isEndOfNextMonth =
      text.includes('cuoi thang sau');

    const isEndOfCurrentMonth =
      text.includes('cuoi thang') ||
      text.includes('thang nay');

    if (
      !isEndOfNextMonth &&
      !isEndOfCurrentMonth
    ) {
      return null;
    }

    const todayParts = new Intl.DateTimeFormat(
      'en-CA',
      {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      },
    ).formatToParts(new Date());

    const year = Number(
      todayParts.find((part) => part.type === 'year')?.value,
    );

    const month = Number(
      todayParts.find((part) => part.type === 'month')?.value,
    );

    const day = Number(
      todayParts.find((part) => part.type === 'day')?.value,
    );

    const targetMonthDate = new Date(
      Date.UTC(
        year,
        month - 1 + (isEndOfNextMonth ? 1 : 0),
        1,
      ),
    );

    const targetYear = targetMonthDate.getUTCFullYear();
    const targetMonth = targetMonthDate.getUTCMonth() + 1;

    const lastDay = new Date(
      Date.UTC(targetYear, targetMonth, 0),
    ).getUTCDate();

    const fromDay = isEndOfNextMonth ? 1 : day;

    const from = new Date(
      `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(fromDay).padStart(2, '0')}T00:00:00+07:00`,
    );

    const to = new Date(
      `${targetYear}-${String(targetMonth).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}T23:59:59.999+07:00`,
    );

    return {
      from,
      to,
      label: isEndOfNextMonth
        ? 'cuối tháng sau'
        : 'từ hiện tại đến cuối tháng này',
    };
  }

  private matchesTravelStyle(
    tour: ChatbotTour['tour'],
    keywords: string[],
  ): boolean {
    if (keywords.length === 0) {
      return true;
    }

    const searchableText = this.normalizeText(
      [
        tour.title,
        tour.destinationName,
        tour.travelStyle,
        tour.categoryCode,
        tour.description ?? '',
        tour.itineraryText ?? '',
        tour.servicesText ?? '',
      ].join(' '),
    );

    return keywords.some((keyword) =>
      searchableText.includes(
        this.normalizeText(keyword),
      ),
    );
  }

  private buildConstraintReasons(
    constraints: ChatConstraints,
  ): string[] {
    const reasons: string[] = [];

    if (
      constraints.budgetMin !== null ||
      constraints.budgetMax !== null
    ) {
      if (
        constraints.budgetMin !== null &&
        constraints.budgetMax !== null
      ) {
        reasons.push(
          `Có lịch khởi hành trong ngân sách ${this.formatVnd(constraints.budgetMin)}–${this.formatVnd(constraints.budgetMax)} mỗi người.`,
        );
      } else if (constraints.budgetMax !== null) {
        reasons.push(
          `Có lịch khởi hành không vượt quá ${this.formatVnd(constraints.budgetMax)} mỗi người.`,
        );
      } else if (constraints.budgetMin !== null) {
        reasons.push(
          `Có lịch khởi hành từ ${this.formatVnd(constraints.budgetMin)} mỗi người.`,
        );
      }
    }

    if (
      constraints.durationMin !== null &&
      constraints.durationMax !== null
    ) {
      reasons.push(
        `Thời lượng nằm trong khoảng ${constraints.durationMin}–${constraints.durationMax} ngày.`,
      );
    }

    return reasons;
  }

  private buildResponse(
    recommendations: Array<{
      title: string;
      destinationName: string;
      durationDays: number;
      minPrice: number;
      reason: string;
      departures: Array<{
        departureDate: string;
        pricePerPerson: number;
        availableSeats: number | null;
      }>;
      itineraryText?: string | null;
      servicesText?: string | null;
    }>,
    constraints: ChatConstraints,
    intent: { alternativeTour: boolean; alternativeDeparture: boolean; alternativeItinerary: boolean; itineraryDetail: boolean; comparison: boolean },
  ): string {
    if (intent.alternativeItinerary) {
      return 'Dữ liệu hiện chỉ lưu một lịch trình cho mỗi tour, nên mình chưa có tuyến thay thế để xác nhận. Mình có thể hiển thị lịch trình đang có hoặc tìm một tour khác.';
    }
    if (recommendations.length === 0) {
      if (constraints.budgetNeedsClarification) return 'Mức ngân sách bạn nêu là tổng cho cả nhóm hay tính cho mỗi người? Mình sẽ lọc đúng giá sau khi bạn xác nhận.';
      if (constraints.budgetIsGroup) return 'Bạn cho mình biết số người đi cùng nhé; mình cần thông tin đó để kiểm tra ngân sách tổng theo giá mỗi người.';
      if (constraints.destinationRequested && constraints.destinationNames.length === 0) {
        return 'Mình chưa tìm thấy điểm đến này trong danh mục đang hoạt động nên chưa thể gợi ý tour chính xác. Bạn thử tên điểm đến khác nhé.';
      }
      if (intent.alternativeTour) return 'Mình chưa tìm thấy tour khác đáp ứng các tiêu chí hiện tại. Bạn muốn nới ngân sách, đổi thời lượng hay mở rộng điểm đến?';
      if (intent.alternativeDeparture) return 'Mình chưa tìm thấy ngày khởi hành khác còn chỗ phù hợp với các tiêu chí hiện tại. Bạn muốn mở rộng khoảng ngày hoặc xem điểm đến khác?';
      const filters: string[] = [];
      if (constraints.destinationNames.length > 0) {
        filters.push('điểm đến');
      }

      if (
        constraints.budgetMin !== null ||
        constraints.budgetMax !== null
      ) {
        filters.push('ngân sách');
      }

      if (
        constraints.durationMin !== null ||
        constraints.durationMax !== null
      ) {
        filters.push('thời lượng');
      }

      if (constraints.travelStyleLabel) {
        filters.push('loại hình du lịch');
      }

      if (constraints.departurePeriodLabel) {
        filters.push('thời gian khởi hành');
      }

      if (filters.length === 0) {
        return [
          'Hiện tại mình chưa tìm thấy tour có lịch khởi hành còn chỗ để giới thiệu.',
          'Bạn có thể cho mình biết thêm điểm đến, ngân sách hoặc thời gian dự kiến nhé.',
        ].join(' ');
      }

      return [
        `Hiện tại mình chưa tìm thấy tour có lịch khởi hành còn chỗ đáp ứng đồng thời các tiêu chí: ${filters.join(', ')}.`,
        'Bạn có thể nới lỏng một tiêu chí, chẳng hạn tăng ngân sách hoặc thay đổi thời gian khởi hành, để mình tìm thêm lựa chọn nhé.',
      ].join(' ');
    }

    const opening = constraints.travelStyleLabel === 'nghỉ ngơi / thư giãn' ? 'Nghe như bạn đang cần một chuyến đi nhẹ nhàng để nghỉ ngơi. Mình đã lọc các lựa chọn còn lịch và còn chỗ:' :
      intent.alternativeTour ? 'Mình đã loại các tour vừa giới thiệu và tìm phương án khác:' :
      intent.alternativeDeparture ? 'Mình đã bỏ các ngày khởi hành vừa nêu và kiểm tra lịch khác còn chỗ:' :
        intent.comparison ? 'Đây là các lựa chọn để bạn đối chiếu giá, thời lượng và lịch khởi hành:' :
          intent.itineraryDetail ? 'Dưới đây là lịch trình và dịch vụ có trong dữ liệu tour:' :
            constraints.destinationRequested ? 'Mình đã lọc theo điểm đến bạn vừa chọn và kiểm tra lịch còn chỗ:' :
              'Mình đã đối chiếu tiêu chí với tour công khai và lịch còn chỗ:';
    const lines = [opening, `Có ${recommendations.length} lựa chọn phù hợp:`, ''];

    recommendations.forEach((tour, index) => {
      const departureText = tour.departures
        .map((departure) => {
          const date = new Intl.DateTimeFormat(
            'vi-VN',
            {
              timeZone: 'Asia/Ho_Chi_Minh',
              day: '2-digit',
              month: '2-digit',
              year: 'numeric',
            },
          ).format(new Date(departure.departureDate));

          const seats = departure.availableSeats === null ? '' : `, còn ${departure.availableSeats} chỗ`;
          return `${date} (${this.formatVnd(departure.pricePerPerson)}/người${seats})`;
        })
        .join('; ');

      lines.push(
        `${index + 1}. ${tour.title}`,
        `   Điểm đến: ${tour.destinationName}`,
        `   Thời lượng: ${tour.durationDays} ngày`,
        `   Giá theo lịch đang có: từ ${this.formatVnd(tour.minPrice)}/người`,
        `   Lịch khởi hành: ${departureText}`,
        `   Lý do gợi ý: ${tour.reason}`,
      );
      if (intent.itineraryDetail) {
        lines.push(`   Lịch trình: ${tour.itineraryText?.trim() || 'Chưa có lịch trình trong dữ liệu tour.'}`);
        lines.push(`   Dịch vụ: ${tour.servicesText?.trim() || 'Chưa có thông tin dịch vụ trong dữ liệu tour.'}`);
      }
      lines.push('');
    });

    lines.push(
      'Bạn có thể mở chi tiết tour để xem thông tin đầy đủ trước khi đặt chỗ.',
    );

    return lines.join('\n');
  }

  private normalizeText(value: string): string {
    return value
      .toLocaleLowerCase('vi-VN')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/\s+/g, ' ')
      .trim();
  }

  private classifyConversationIntent(text: string) {
    const normalized = this.normalizeText(text);
    const greeting = /\b(xin chao|chao ban|hello|hi ban|ban co the giup toi nhung gi|giup toi nhung gi)\b/.test(normalized);
    const gratitude = /\b(cam on|xin cam on|hen gap lai|tam biet|toi suy nghi them)\b/.test(normalized);
    const consultation = /\b(met|thu gian|nghi ngoi|muon di dau do|tu van|phu hop voi gia dinh)\b/.test(normalized);
    return {
      greeting,
      gratitude,
      consultation,
      topicChange: greeting || gratitude || consultation || /\b(gia dinh|so sanh|tour dau tien|lich trinh|dich vu|re hon|gia re|ngay khac|lich khac|goi y)\b/.test(normalized),
      alternativeTour: /\b(tour khac|lua chon khac|goi y khac|phuong an khac)\b/.test(normalized),
      alternativeDeparture: /\b(ngay khac|lich khac|lich khoi hanh khac|ngay khoi hanh khac)\b/.test(normalized),
      alternativeItinerary: /\b(lich trinh khac|lich trinh nao khac)\b/.test(normalized),
      itineraryDetail: /\b(lich trinh|chi tiet hanh trinh|di qua dau|tham quan gi|dich vu gom gi)\b/.test(normalized) && !/\b(lich trinh khac|lich trinh nao khac)\b/.test(normalized),
      comparison: /\b(so sanh|khac nhau the nao|nen chon tour nao)\b/.test(normalized),
    };
  }

  private buildNonSearchResponse(intent: { greeting: boolean; gratitude: boolean }, text: string): string | null {
    const normalized = this.normalizeText(text);
    const hasSearchRequest = /\b(tim|goi y|so sanh|tour|ngan sach|di den|khoi hanh)\b/.test(normalized);
    if (intent.greeting && !hasSearchRequest) return 'Chào bạn, mình có thể giúp tìm tour theo điểm đến, ngân sách, thời lượng, ngày khởi hành hoặc sở thích. Bạn đang muốn tìm chuyến đi như thế nào?';
    if (intent.gratitude && !hasSearchRequest) return 'Không có gì, bạn cứ quay lại khi sẵn sàng. Mình có thể tiếp tục tìm hoặc so sánh tour dựa trên các tiêu chí bạn chọn.';
    return null;
  }

  private isExplicitDestinationChange(text: string): boolean {
    const normalized = this.normalizeText(text);
    const patterns = [
      /\btour\s+(.{2,80}?)\s+thi sao\b/,
      /\bthe co tour\s+(.{2,80}?)\s+(?:khong|nao)\b/,
      /\bdoi diem den\s+(.{2,80}?)(?:\s+(?:nhe|giup minh))?$/,
      /\btoi muon di\s+(.{2,80}?)(?:\s+(?:nhe|giup minh))?$/,
    ];
    const match = patterns.map(pattern => normalized.match(pattern)).find(Boolean);
    if (match?.[1] && !/\d|\b(ngay|trieu|nghin|ngan sach|moi nguoi|khach|nguoi)\b/.test(match[1])) {
      return true;
    }

    const requestMatch = normalized.match(/\b(?:cho toi|tim|goi y)\s+tour\s+(.{2,80})/);
    if (!requestMatch) return false;

    const destinationCandidate = requestMatch[1]
      .replace(/\b(?:voi ngan sach|ngan sach|duoi|tren|trong|toi da|khong qua|ngay)\b.*$/, '')
      .replace(/\s+\d.*$/, '')
      .trim();

    return destinationCandidate.length >= 2 &&
      !/\d|\b(nghi duong|thu gian|bien|van hoa|am thuc|gia dinh|phieu luu|tour khac|lua chon khac)\b/.test(destinationCandidate);
  }

  private extractPreviouslyShownTourIds(
    messages: string[],
    candidates: Array<{ tour: { tourId: number; title: string } }>,
  ): Set<number> {
    const titles = new Set<string>();
    for (const message of messages) {
      for (const match of message.matchAll(/^\s*\d+\.\s+(.+?)\s*$/gm)) titles.add(match[1].trim());
    }
    return new Set(candidates.filter(item => titles.has(item.tour.title)).map(item => item.tour.tourId));
  }

  private extractPreviouslyShownDepartureDates(messages: string[]): Set<string> {
    const dates = new Set<string>();
    for (const message of messages) {
      for (const line of message.split('\n').filter(value => /Lịch khởi hành:/i.test(value))) {
        for (const match of line.matchAll(/(\d{2})\/(\d{2})\/(\d{4})/g)) {
          dates.add(`${match[3]}-${match[2]}-${match[1]}`);
        }
      }
    }
    return dates;
  }

  private parseNumber(value: string): number {
    return Number(value.replace(',', '.'));
  }

  private formatVnd(value: number): string {
    return `${new Intl.NumberFormat('vi-VN').format(value)}đ`;
  }

  private toDate(value: Date | string): Date {
    return value instanceof Date
      ? value
      : new Date(value);
  }
}
