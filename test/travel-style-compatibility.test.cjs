const { test } = require('node:test');
const assert = require('node:assert/strict');
const { requireActiveTravelStyle } = require('../database/scripts/validate-travel-style');
const { ChatbotService } = require('../dist/chatbot/chatbot.service');
const { RecommendationScoring } = require('../dist/recommendation/recommendation.scoring');

test('import validation rejects missing and inactive styles and locks active styles on apply', async () => {
  let statement;
  const client = { query: async (sql) => { statement = sql; return { rows: [] }; } };
  await assert.rejects(requireActiveTravelStyle(client, 'GONE', true), /inactive/);
  client.query = async (sql) => { statement = sql; return { rows: [{ code: 'NEW' }] }; };
  await requireActiveTravelStyle(client, 'NEW', true);
  assert.match(statement, /FOR SHARE/);
  await requireActiveTravelStyle(client, 'NEW', false);
  assert.doesNotMatch(statement, /FOR SHARE/);
});

test('chatbot recognizes dynamic active and inactive names while retaining default keyword behavior', () => {
  const service = new ChatbotService({}, {}, {}, {});
  const styles = [{ code: 'STARGAZING', name: 'Ngắm sao', isActive: true }, { code: 'OLD_STYLE', name: 'Du lịch xưa', isActive: false }];
  for (const [message, expected] of [['Tour ngắm sao?', 'STARGAZING'], ['Tour du lịch xưa', 'OLD_STYLE'], ['Tour biển', 'bien']]) {
    const constraints = service.extractConstraints([{ senderType: 'CUSTOMER', messageText: message }], styles);
    assert.ok(constraints.travelKeywords.includes(expected));
  }
});

test('recommendation scoring compares dynamic style codes without a fixed enum', () => {
  const candidate = { tourId: 1, categoryId: 2, destinationId: 3, durationDays: 2, travelStyle: 'STARGAZING', minPrice: 100 };
  const profile = { budgetMin: 0, budgetMax: 200, preferredCategoryId: null, preferredDestinationId: null, preferredDurationDays: null, completedTourIds: [], historyDestinationIds: [], historyCategoryIds: [], historyTravelStyles: [], favoriteTourIds: [], behaviorTourScores: new Map() };
  const match = RecommendationScoring.calculate(candidate, { ...profile, travelStyle: 'STARGAZING' }, []);
  const other = RecommendationScoring.calculate(candidate, { ...profile, travelStyle: 'OLD_STYLE' }, []);
  assert.ok(match.finalScore > other.finalScore);
  const inactiveCandidate = { ...candidate, travelStyle: 'OLD_STYLE' };
  const inactiveMatch = RecommendationScoring.calculate(inactiveCandidate, { ...profile, travelStyle: 'OLD_STYLE' }, []);
  const inactiveOther = RecommendationScoring.calculate(inactiveCandidate, { ...profile, travelStyle: 'STARGAZING' }, []);
  assert.ok(inactiveMatch.finalScore > inactiveOther.finalScore);
});
