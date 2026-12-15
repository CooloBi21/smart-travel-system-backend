import {
  AiProvider,
  AiRecommendationInput,
  AiRecommendationResult,
  AiSentimentInput,
  AiSentimentResult,
} from './ai-provider.interface';

export class RuleBasedAiProvider
  implements AiProvider
{
  async recommend(
    input: AiRecommendationInput,
  ): Promise<AiRecommendationResult> {
    let score = 50;

    const reasons: string[] = [];

    if (input.travelStyle) {
      score += 10;

      reasons.push(
        `Phù hợp với phong cách du lịch ${input.travelStyle}.`,
      );
    }

    if (
      input.durationDays &&
      input.durationDays >= 3
    ) {
      score += 10;

      reasons.push(
        'Phù hợp với chuyến đi từ 3 ngày trở lên.',
      );
    }

    if (
      input.interests &&
      input.interests.length > 0
    ) {
      score += 10;

      reasons.push(
        `Có ${input.interests.length} nhóm sở thích phù hợp.`,
      );
    }

    return {
      score: Math.min(score, 100),
      reasons,
    };
  }

  async analyzeSentiment(
    input: AiSentimentInput,
  ): Promise<AiSentimentResult> {
    const normalize = (text: string): string =>
      text
        .toLocaleLowerCase('vi')
        .replace(/tồi/g, ' poor ')
        .replace(/đ/g, 'd')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();

    const tokens = normalize(input.text).split(/\s+/).filter(Boolean);
    const positiveTerms = [
      'tuyet voi', 'tuyet', 'thich', 'hai long', 'nhiet tinh', 'tot',
      'hay', 'dep', 'xuat sac', 'an tuong', 'vui', 'ngon', 'hop ly',
      'chuyen nghiep', 'dang trai nghiem', 'dung gio', 'great', 'excellent', 'good', 'amazing',
      'recommend',
    ];
    const negativeTerms = [
      'khong hai long', 'khong thich', 'that vong', 'te', 'kem', 'xau',
      'chan', 'kho chiu', 'chua tot', 'khong tot', 'khong ro rang', 'thieu ro rang',
      'qua lau', 'cho lau', 'den muon', 'phong ban', 'bua an nguoi', 'xe chat',
      'bad', 'terrible',
      'poor', 'disappointed',
    ];
    const lexicon = [
      ...positiveTerms.map((term) => ({ term, polarity: 1 })),
      ...negativeTerms.map((term) => ({ term, polarity: -1 })),
    ].map((entry) => ({ ...entry, tokens: entry.term.split(' ') }))
      .sort((a, b) => b.tokens.length - a.tokens.length);
    const negators = new Set(['khong', 'chang', 'chua', 'thieu']);
    let positiveMatches = 0;
    let negativeMatches = 0;

    for (let index = 0; index < tokens.length;) {
      const match = lexicon.find(({ tokens: phrase }) =>
        phrase.every((token, offset) => tokens[index + offset] === token),
      );
      if (!match) {
        index += 1;
        continue;
      }

      const preceding = tokens.slice(Math.max(0, index - 3), index);
      const negated = preceding.some((token) => negators.has(token));
      const polarity = negated ? -match.polarity : match.polarity;
      if (polarity > 0) positiveMatches += 1;
      else negativeMatches += 1;
      index += match.tokens.length;
    }

    if (
      positiveMatches > negativeMatches &&
      positiveMatches > 0
    ) {
      return {
        label: 'POSITIVE',
        confidence: 0.85,
        modelVersion: 'rule-based-v2',
      };
    }

    if (
      negativeMatches > positiveMatches &&
      negativeMatches > 0
    ) {
      return {
        label: 'NEGATIVE',
        confidence: 0.85,
        modelVersion: 'rule-based-v2',
      };
    }

    return {
      label: 'NEUTRAL',
      confidence: 0.6,
      modelVersion: 'rule-based-v2',
    };
  }
}
