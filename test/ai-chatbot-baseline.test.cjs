'use strict';

// Unit-only regression/acceptance cases for the ChatbotService at the DATA-FINAL baseline.
// No DB connection, HTTP request, embedding call or LLM call is created by this test.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const locations = [
  path.join(__dirname, '../dist/chatbot/chatbot.service.js'),
  path.join(__dirname, '../dist/src/chatbot/chatbot.service.js'),
];
const compiled = locations.find(p => fs.existsSync(p));
if (!compiled) throw new Error('Build backend first: npm run build');
const { ChatbotService } = require(compiled);

function candidate(id, destination, days, price, score = 0.8) {
  return {
    tour: {
      tourId: id, title: `Tour ${destination} ${id}`, slug: `tour-${id}`,
      destinationName: destination, durationDays: days,
      travelStyle: 'EXPLORE', categoryCode: 'DOMESTIC',
      description: null, itineraryText: null, servicesText: null,
      primaryImageUrl: null, minPrice: price,
    },
    breakdown: { finalScore: score }, reason: 'Tour có lịch khởi hành.',
  };
}
function departure(item) {
  return {
    id: 1000 + item.tour.tourId, tourId: item.tour.tourId,
    departureDate: new Date('2099-06-15T03:00:00Z'),
    pricePerPerson: item.tour.minPrice, capacity: 12, reservedSlots: 2,
  };
}
function setup({ candidates, departures, existingMessages = [], owner = 7 } = {}) {
  const ranked = candidates ?? [
    candidate(1, 'Đà Nẵng', 2, 2_000_000),
    candidate(2, 'Đà Lạt', 3, 4_000_000),
  ];
  const history = [...existingMessages];
  const saved = [];
  const repo = {
    createSession: async userId => ({ id: 91, userId }),
    findSessionByIdForUser: async (sessionId, userId) =>
      sessionId === 91 && userId === owner ? { id: 91, userId } : null,
    saveMessage: async (sessionId, senderType, messageText, intentDetected) => {
      const message = { id: history.length + 1, sessionId, senderType, messageText, intentDetected };
      history.push(message); saved.push(message); return message;
    },
    getMessages: async () => [...history],
  };
  const recommendation = { generateChatbotRecommendations: async () => ranked };
  const departureRepo = { findBookableByTourIds: async ids =>
    (departures ?? ranked.map(departure)).filter(d => ids.includes(d.tourId)) };
  const styles = { getAll: async () => [
    { code: 'BEACH', name: 'Biển' }, { code: 'EXPLORE', name: 'Khám phá' },
    { code: 'ADVENTURE', name: 'Mạo hiểm' }, { code: 'RELAX', name: 'Nghỉ dưỡng' },
    { code: 'CULTURE', name: 'Văn hóa' },
  ] };
  return { service: new ChatbotService(repo, recommendation, departureRepo, styles), saved };
}
const ids = result => result.recommendations.map(x => x.tourId);

test('BASE-01: a customer cannot write to another customer session', async () => {
  const { service, saved } = setup();
  await assert.rejects(service.generateResponse(8, 'Xin chào', 91), err =>
    typeof err.getStatus === 'function' && err.getStatus() === 404);
  assert.equal(saved.length, 0);
});

test('BASE-02: price filter and availability come from matching departures', async () => {
  const { service } = setup();
  const result = await service.generateResponse(7, 'Tour dưới 3 triệu');
  assert.deepEqual(ids(result), [1]);
  assert.equal(result.appliedFilters.budgetMax, 3_000_000);
  assert.equal(result.recommendations[0].minPrice, 2_000_000);
  assert.equal(result.recommendations[0].departures[0].availableSeats, 10);
});

test('BASE-03: do not recommend a tour without bookable departures', async () => {
  const { service } = setup({ departures: [] });
  const result = await service.generateResponse(7, 'Gợi ý tour');
  assert.deepEqual(ids(result), []);
  assert.match(result.message, /chưa tìm thấy/);
});

test('BASE-04: latest customer budget replaces older budget; assistant text is ignored', async () => {
  const { service, saved } = setup({ existingMessages: [
    { senderType: 'CUSTOMER', messageText: 'Dưới 1 triệu' },
    { senderType: 'AI_ASSISTANT', messageText: 'Tour 10 triệu' },
  ] });
  const result = await service.generateResponse(7, 'Đổi thành dưới 5 triệu', 91);
  assert.equal(result.sessionId, 91);
  assert.deepEqual(ids(result), [1, 2]);
  assert.equal(result.appliedFilters.budgetMax, 5_000_000);
  assert.deepEqual(saved.map(m => m.senderType), ['CUSTOMER', 'AI_ASSISTANT']);
});

test('BASE-05: apply constraints before final top 5', async () => {
  const candidates = Array.from({ length: 31 }, (_, i) =>
    candidate(i + 1, 'Đà Nẵng', 2, i === 30 ? 1_000_000 : 9_000_000));
  const { service } = setup({ candidates });
  const result = await service.generateResponse(7, 'Tour dưới 2 triệu');
  assert.deepEqual(ids(result), [31]);
});

// Desired acceptance behaviors, not assertions that the current implementation supports them.
// These cases intentionally expose known limitations at the old baseline.
test('GAP-01: an explicit destination constrains the proposed tours', async () => {
  const { service } = setup();
  const result = await service.generateResponse(7, 'Tìm tour Đà Lạt');
  assert.deepEqual(ids(result), [2]);
});

test('GAP-02: a departure origin must not reverse a maximum budget', async () => {
  const { service } = setup();
  const result = await service.generateResponse(7, 'Đi từ Đà Nẵng, ngân sách dưới 3 triệu');
  assert.equal(result.appliedFilters.budgetMax, 3_000_000);
  assert.equal(result.appliedFilters.budgetMin, null);
  assert.deepEqual(ids(result), [1]);
});

test('GAP-03: at most 3 days includes 2-day and 3-day tours', async () => {
  const { service } = setup();
  const result = await service.generateResponse(7, 'Tour tối đa 3 ngày');
  assert.deepEqual(ids(result), [1, 2]);
});
