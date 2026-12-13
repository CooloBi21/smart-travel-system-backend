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
  durationMin: number | null;
  durationMax: number | null;
  destinationNames: string[];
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

    // Các tiêu chí mới nhất trong hội thoại sẽ cập nhật tiêu chí cũ.
    const styles = await this.travelStylesService.getAll();

    // Hàm này dùng hồ sơ sở thích, lịch sử tour, yêu thích
    // và hành vi của khách hàng; không tạo recommendation run
    // và không tính/lưu embedding trong mỗi lượt chat.
    const personalizedResults =
      await this.recommendationService
        .generateChatbotRecommendations(userId, 30);

    const destinationNames = [...new Set(
      personalizedResults.map((item) => item.tour.destinationName),
    )];
    const constraints = this.extractConstraints(recentMessages, styles, destinationNames);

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
      const explicitlyClearedDestination = customerMessages.some(text =>
        /\b(khong gioi han diem den|bat ky diem den nao)\b/.test(this.normalizeText(text)),
      );
      if (!explicitlyClearedDestination && constraints.destinationNames.length === 0 && intent.destinationNames.length > 0) {
        constraints.destinationNames = intent.destinationNames.map(name => this.normalizeText(name));
        intentApplied = true;
      }
    }


    const tourIds = personalizedResults.map(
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

    const recommendations = personalizedResults
      .filter((item) => {
        const tour = item.tour as ChatbotTour['tour'];

        if (constraints.destinationNames.length > 0 &&
            !constraints.destinationNames.includes(this.normalizeText(tour.destinationName))) {
          return false;
        }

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

        if (
          !this.matchesTravelStyle(
            tour,
            constraints.travelKeywords,
          )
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
        };
      })
      .filter(
        (
          item,
        ): item is NonNullable<typeof item> =>
          item !== null,
      )
      .slice(0, MAX_RECOMMENDATIONS);

    const baseResponse = this.buildResponse(
      recommendations,
      constraints,
    );
    const geminiReply = await this.geminiChatService?.generateFollowUp({
      matchedCount: recommendations.length,
      hasBudget: constraints.budgetMin !== null || constraints.budgetMax !== null,
      hasDuration: constraints.durationMin !== null || constraints.durationMax !== null,
      hasDestination: constraints.destinationNames.length > 0,
      hasStyle: constraints.travelKeywords.length > 0,
      hasDeparturePeriod: constraints.departurePeriodLabel !== null,
      options: recommendations.map((item) => ({
        destinationName: item.destinationName,
        durationDays: item.durationDays,
        minPrice: item.minPrice,
      })),
    });
    const response = geminiReply
      ? `${baseResponse}\n\n${geminiReply.question}`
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
        budgetMin: constraints.budgetMin,
        budgetMax: constraints.budgetMax,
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
      durationMin: null,
      durationMax: null,
      destinationNames: [],
      travelKeywords: [],
      travelStyleLabel: null,
      departureFrom: null,
      departureTo: null,
      departurePeriodLabel: null,
    };

    for (const message of messages) {
      if (message.senderType !== 'CUSTOMER') {
        continue;
      }

      const text = this.normalizeText(
        message.messageText,
      );

      // Only match known destination names, not the origin after "từ".
      const destinations = this.matchDestinationNames(text, destinationNames);
      if (/\b(khong gioi han diem den|bat ky diem den nao)\b/.test(text)) {
        constraints.destinationNames = [];
      } else if (destinations.length > 0) {
        constraints.destinationNames = destinations;
      }

      const budget = this.parseBudget(text);

      if (budget) {
        constraints.budgetMin = budget.min;
        constraints.budgetMax = budget.max;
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
      }>;
    }>,
    constraints: ChatConstraints,
  ): string {
    if (recommendations.length === 0) {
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

    const lines = [
      'Mình đã đối chiếu yêu cầu hiện tại với hồ sơ sở thích và lịch sử du lịch của bạn, đồng thời kiểm tra lịch khởi hành còn chỗ.',
      `Mình tìm được ${recommendations.length} lựa chọn phù hợp:`,
      '',
    ];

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

          return `${date} (${this.formatVnd(departure.pricePerPerson)}/người)`;
        })
        .join('; ');

      lines.push(
        `${index + 1}. ${tour.title}`,
        `   Điểm đến: ${tour.destinationName}`,
        `   Thời lượng: ${tour.durationDays} ngày`,
        `   Giá theo lịch đang có: từ ${this.formatVnd(tour.minPrice)}/người`,
        `   Lịch khởi hành: ${departureText}`,
        `   Lý do gợi ý: ${tour.reason}`,
        '',
      );
    });

    lines.push(
      'Bạn có thể chọn một tour để xem chi tiết trước khi quyết định đặt chỗ.',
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
