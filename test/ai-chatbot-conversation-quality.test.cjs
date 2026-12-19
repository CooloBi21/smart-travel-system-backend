'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const compiled = ['../dist/chatbot/chatbot.service.js', '../dist/src/chatbot/chatbot.service.js']
  .map(file => path.resolve(__dirname, file)).find(file => fs.existsSync(file));
if (!compiled) throw new Error('Build backend first: npm run build');
const { ChatbotService } = require(compiled);

function makeTour(id, destination, days, companySlug = 'demo-company') {
  return { tour: {
    tourId: id, title: `Tour ${destination} ${id}`, slug: `tour-${id}`, companySlug,
    destinationName: destination, durationDays: days, travelStyle: 'EXPLORE', categoryCode: 'DOMESTIC',
    description: 'Mô tả từ catalog', itineraryText: 'Ngày 1: tham quan theo lịch trình đã lưu.',
    servicesText: 'Xe du lịch, hướng dẫn viên theo dữ liệu tour.', primaryImageUrl: null, minPrice: null,
  }, breakdown: { finalScore: 0.9 }, reason: 'Khớp tiêu chí và có lịch còn chỗ.' };
}
function setup({ candidates, departures, destinations = ['Đà Lạt', 'Đà Nẵng', 'Vũng Tàu'] } = {}) {
  const history = [];
  let recommendationCalls = 0;
  const repo = {
    createSession: async userId => ({ id: 11, userId }),
    findSessionByIdForUser: async (id, userId) => id === 11 && userId === 9 ? { id, userId } : null,
    getActiveDestinationNames: async () => destinations,
    saveMessage: async (sessionId, senderType, messageText) => {
      const row = { id: history.length + 1, sessionId, senderType, messageText };
      history.push(row); return row;
    },
    getMessages: async () => [...history],
  };
  const tours = candidates ?? [makeTour(1, 'Đà Lạt', 1), makeTour(2, 'Đà Nẵng', 2)];
  const rec = { generateChatbotRecommendations: async () => { recommendationCalls++; return tours; } };
  const defaultDepartures = tours.flatMap((item, i) => [{
    id: 100 + item.tour.tourId, tourId: item.tour.tourId,
    departureDate: new Date(`2099-06-${String(15 + i).padStart(2, '0')}T03:00:00Z`),
    pricePerPerson: item.tour.minPrice ?? 1_200_000, capacity: 20, reservedSlots: 0,
  }]);
  const dep = { findBookableByTourIds: async ids => (departures ?? defaultDepartures).filter(row => ids.includes(row.tourId)) };
  const styles = { getAll: async () => [] };
  return { service: new ChatbotService(repo, rec, dep, styles), history, get recommendationCalls() { return recommendationCalls; } };
}
const ids = result => result.recommendations.map(item => item.tourId);

test('CONV-01: explicit destination changes replace prior destination; unknown active result never falls back to old tours', async () => {
  const { service } = setup();
  const first = await service.generateResponse(9, 'Tìm tour Đà Lạt trong 1 ngày dưới 1.500.000đ');
  assert.deepEqual(ids(first), [1]);
  const second = await service.generateResponse(9, 'Thế có tour Đà Nẵng không?', first.sessionId);
  assert.deepEqual(second.appliedFilters.destinationNames, ['da nang']);
  assert.deepEqual(ids(second), []);
  const third = await service.generateResponse(9, 'Tour Vũng Tàu thì sao?', first.sessionId);
  assert.deepEqual(third.appliedFilters.destinationNames, ['vung tau']);
  assert.deepEqual(ids(third), []);
});

test('CONV-02: grouped VND budget is parsed and is enforced per displayed departure', async () => {
  const tour = makeTour(3, 'Đà Lạt', 1);
  const { service } = setup({ candidates: [tour], departures: [
    { id: 31, tourId: 3, departureDate: new Date('2099-06-15T03:00:00Z'), pricePerPerson: 1_250_000, capacity: 8, reservedSlots: 0 },
    { id: 32, tourId: 3, departureDate: new Date('2099-07-15T03:00:00Z'), pricePerPerson: 2_550_000, capacity: 8, reservedSlots: 0 },
  ] });
  const result = await service.generateResponse(9, 'Tour Đà Lạt dưới 1.500.000đ');
  assert.equal(result.appliedFilters.budgetMax, 1_500_000);
  assert.deepEqual(result.recommendations[0].departures.map(row => row.pricePerPerson), [1_250_000]);
  assert.doesNotMatch(result.message, /2\.550\.000/);
});

test('CONV-03: asks for headcount when total group budget cannot be normalized safely', async () => {
  const { service } = setup();
  const result = await service.generateResponse(9, 'Tổng ngân sách dưới 3.000.000đ');
  assert.equal(result.appliedFilters.budgetIsGroup, true);
  assert.deepEqual(ids(result), []);
  assert.match(result.message, /số người/);
});

test('CONV-04: total group budget uses headcount and capacity when both are explicit', async () => {
  const tour = makeTour(4, 'Đà Lạt', 1);
  const { service } = setup({ candidates: [tour], departures: [
    { id: 41, tourId: 4, departureDate: new Date('2099-06-15T03:00:00Z'), pricePerPerson: 1_400_000, capacity: 5, reservedSlots: 3 },
  ] });
  const result = await service.generateResponse(9, 'Đi 2 người, tổng ngân sách dưới 3.000.000đ');
  assert.equal(result.appliedFilters.budgetMax, 1_500_000);
  assert.equal(result.appliedFilters.travelersCount, 2);
  assert.deepEqual(ids(result), [4]);
  const full = await setup({ candidates: [tour], departures: [
    { id: 42, tourId: 4, departureDate: new Date('2099-06-15T03:00:00Z'), pricePerPerson: 1_400_000, capacity: 4, reservedSlots: 3 },
  ] }).service.generateResponse(9, 'Đi 2 khách');
  assert.deepEqual(ids(full), []);
});

test('CONV-05: another-tour request excludes previously listed tour and explains the change', async () => {
  const { service } = setup();
  const first = await service.generateResponse(9, 'Gợi ý tour');
  assert.deepEqual(ids(first), [1, 2]);
  const next = await service.generateResponse(9, 'Có tour khác không?', first.sessionId);
  assert.ok(!ids(next).includes(1));
  assert.deepEqual(ids(next), []);
  assert.match(next.message, /tour/);
});

test('CONV-06: another departure excludes previously displayed date', async () => {
  const tour = makeTour(6, 'Đà Lạt', 1);
  const { service } = setup({ candidates: [tour], departures: [
    { id: 61, tourId: 6, departureDate: new Date('2099-06-15T03:00:00Z'), pricePerPerson: 900_000, capacity: 8, reservedSlots: 0 },
    { id: 62, tourId: 6, departureDate: new Date('2099-07-15T03:00:00Z'), pricePerPerson: 950_000, capacity: 8, reservedSlots: 0 },
    { id: 63, tourId: 6, departureDate: new Date('2099-08-15T03:00:00Z'), pricePerPerson: 960_000, capacity: 8, reservedSlots: 0 },
    { id: 64, tourId: 6, departureDate: new Date('2099-09-15T03:00:00Z'), pricePerPerson: 970_000, capacity: 8, reservedSlots: 0 },
  ] });
  const first = await service.generateResponse(9, 'Tìm tour Đà Lạt');
  const next = await service.generateResponse(9, 'Có ngày khởi hành khác không?', first.sessionId);
  assert.deepEqual(next.recommendations[0].departures.map(row => row.departureId), [64]);
  assert.match(next.message, /bỏ các ngày khởi hành vừa nêu/);
});

test('CONV-07: itinerary answer uses retrieved catalog facts and tour link follows public route', async () => {
  const { service } = setup({ candidates: [makeTour(7, 'Đà Lạt', 1, 'company-demo')] });
  const result = await service.generateResponse(9, 'Cho xem lịch trình chi tiết');
  assert.match(result.message, /Ngày 1: tham quan theo lịch trình đã lưu/);
  assert.match(result.message, /Xe du lịch, hướng dẫn viên theo dữ liệu tour/);
  assert.equal(result.recommendations[0].tourUrl, '/tours/company-demo/tour-7');
});

test('CONV-08: understands unaccented destination, budget and duration', async () => {
  const { service } = setup();
  const result = await service.generateResponse(9, 'Tim tour Da Lat 1 ngay duoi 1.500.000d');
  assert.deepEqual(ids(result), [1]);
  assert.equal(result.appliedFilters.budgetMax, 1_500_000);
});

test('CONV-09: known failing four-turn conversation never revives stale destination results', async () => {
  const { service } = setup();
  const first = await service.generateResponse(9, 'Tôi muốn đi Đà Lạt trong 1 ngày, ngân sách dưới 1.500.000đ.');
  assert.deepEqual(ids(first), [1]);
  const second = await service.generateResponse(9, 'Có lịch trình khác không?', first.sessionId);
  assert.deepEqual(ids(second), []);
  assert.match(second.message, /một lịch trình/);
  const third = await service.generateResponse(9, 'Thế có tour Đà Nẵng không?', first.sessionId);
  assert.deepEqual(third.appliedFilters.destinationNames, ['da nang']);
  assert.deepEqual(ids(third), []);
  const fourth = await service.generateResponse(9, 'Tour Vũng Tàu thì sao?', first.sessionId);
  assert.deepEqual(fourth.appliedFilters.destinationNames, ['vung tau']);
  assert.deepEqual(ids(fourth), []);
});

test('CONV-10: budget scope stays unresolved when the traveler count makes per-person vs group ambiguous', async () => {
  const { service } = setup();
  const first = await service.generateResponse(9, 'Đi 2 người nhé');
  const result = await service.generateResponse(9, 'Ngân sách dưới 3 triệu', first.sessionId);
  assert.equal(result.appliedFilters.budgetNeedsClarification, true);
  assert.deepEqual(ids(result), []);
  assert.match(result.message, /tổng cho cả nhóm hay tính cho mỗi người/);
});

test('CONV-11: greeting is conversational and skips catalog retrieval', async () => {
  const context = setup();
  const result = await context.service.generateResponse(9, 'Xin chào, bạn có thể giúp tôi những gì?');
  assert.equal(context.recommendationCalls, 0);
  assert.deepEqual(result.recommendations, []);
  assert.match(result.message, /điểm đến, ngân sách, thời lượng/);
});

test('CONV-12: partner and total-for-two budget normalize to per-person ceiling', async () => {
  const tour = makeTour(12, 'Đà Lạt', 1);
  const context = setup({ candidates: [tour], departures: [
    { id: 121, tourId: 12, departureDate: new Date('2099-06-15T03:00:00Z'), pricePerPerson: 1_450_000, capacity: 8, reservedSlots: 0 },
    { id: 122, tourId: 12, departureDate: new Date('2099-07-15T03:00:00Z'), pricePerPerson: 1_550_000, capacity: 8, reservedSlots: 0 },
  ] });
  const result = await context.service.generateResponse(9, 'Tôi đi cùng người yêu, ngân sách khoảng 3 triệu cho cả hai.');
  assert.equal(result.appliedFilters.travelersCount, 2);
  assert.equal(result.appliedFilters.budgetWasGroup, true);
  assert.equal(result.appliedFilters.budgetMax, 1_500_000);
  assert.deepEqual(result.recommendations[0].departures.map(row => row.pricePerPerson), [1_450_000]);
});

test('CONV-13: excluded destination does not become required or appear in results', async () => {
  const context = setup({ candidates: [makeTour(13, 'Vũng Tàu', 2), makeTour(14, 'Đà Lạt', 1)] });
  const result = await context.service.generateResponse(9, 'Tôi thích đi biển hơn, nhưng không muốn đi Vũng Tàu.');
  assert.equal(result.appliedFilters.destinationRequested, false);
  assert.deepEqual(result.appliedFilters.excludedDestinationNames, ['vung tau']);
  assert.ok(result.recommendations.every(item => item.destinationName !== 'Vũng Tàu'));
});

test('CONV-14: a new family request clears a prior unknown destination', async () => {
  const context = setup();
  const first = await context.service.generateResponse(9, 'Tôi muốn đi Vũng Tàu.');
  assert.equal(first.appliedFilters.destinationRequested, true);
  const next = await context.service.generateResponse(9, 'Gợi ý hai tour phù hợp với gia đình.', first.sessionId);
  assert.equal(next.appliedFilters.destinationRequested, false);
  assert.deepEqual(next.appliedFilters.destinationNames, []);
});

test('CONV-15: thanks can dismiss a pending budget clarification', async () => {
  const context = setup();
  const first = await context.service.generateResponse(9, 'Đi 2 người nhé');
  const clarification = await context.service.generateResponse(9, 'Ngân sách dưới 3 triệu.', first.sessionId);
  assert.equal(clarification.appliedFilters.budgetNeedsClarification, true);
  const next = await context.service.generateResponse(9, 'Cảm ơn bạn, để tôi suy nghĩ thêm nhé.', first.sessionId);
  assert.doesNotMatch(next.message, /tổng cho cả nhóm hay tính cho mỗi người/);
});

test('CONV-16: a negated destination is retained as an exclusion even when not active', async () => {
  const context = setup({ destinations: ['Đà Lạt', 'Đà Nẵng'] });
  const result = await context.service.generateResponse(9, 'Tôi không muốn đi Vũng Tàu.');
  assert.deepEqual(result.appliedFilters.destinationNames, []);
  assert.equal(result.appliedFilters.destinationRequested, false);
  assert.deepEqual(result.appliedFilters.excludedDestinationNames, ['vung tau']);
});

test('CONV-17: travel style is a ranking preference, not an implicit hard filter', async () => {
  const beach = makeTour(17, 'Đà Nẵng', 2);
  beach.tour.travelStyle = 'BEACH';
  const culture = makeTour(18, 'Đà Lạt', 1);
  culture.tour.travelStyle = 'CULTURE';
  const context = setup({ candidates: [culture, beach] });
  const result = await context.service.generateResponse(9, 'Tôi thích đi biển hơn.');
  assert.equal(result.recommendations.length, 2);
  assert.equal(result.recommendations[0].travelStyle, 'BEACH');
});

test('CONV-18: latest explicit destination and duration remain eligible after a relaxation preference', async () => {
  const context = setup();
  const first = await context.service.generateResponse(9, 'Tôi muốn một chuyến đi thư giãn.');
  const result = await context.service.generateResponse(9, 'Tôi muốn đi Đà Lạt trong 1 ngày dưới 1.500.000đ.', first.sessionId);
  assert.deepEqual(result.appliedFilters.destinationNames, ['da lat']);
  assert.equal(result.appliedFilters.durationMax, 1);
  assert.ok(result.recommendations.some(item => item.destinationName === 'Đà Lạt' && item.durationDays === 1));
});

test('CONV-19: an unknown destination in a direct tour request blocks stale destination results', async () => {
  const context = setup({
    candidates: [makeTour(19, 'Đà Nẵng', 2)],
    destinations: ['Đà Nẵng', 'Đà Lạt', 'Vũng Tàu'],
  });
  const first = await context.service.generateResponse(9, 'Tìm tour Đà Nẵng 2 ngày dưới 3 triệu');
  assert.deepEqual(ids(first), [19]);

  const next = await context.service.generateResponse(9, 'Cho tôi tour Hồ Chí Minh', first.sessionId);
  assert.equal(next.appliedFilters.destinationRequested, true);
  assert.deepEqual(next.appliedFilters.destinationNames, []);
  assert.deepEqual(ids(next), []);
  assert.match(next.message, /chưa tìm thấy/i);
});

test('CONV-20: latest budget and duration replace earlier constraints', async () => {
  const oneDay = makeTour(20, 'Đà Lạt', 1);
  const twoDays = makeTour(21, 'Đà Lạt', 2);
  const context = setup({
    candidates: [oneDay, twoDays],
    departures: [
      { id: 201, tourId: 20, departureDate: new Date('2099-06-15T03:00:00Z'), pricePerPerson: 900_000, capacity: 10, reservedSlots: 0 },
      { id: 211, tourId: 21, departureDate: new Date('2099-06-16T03:00:00Z'), pricePerPerson: 1_200_000, capacity: 10, reservedSlots: 0 },
    ],
  });
  const first = await context.service.generateResponse(9, 'Tìm tour Đà Lạt 2 ngày dưới 2 triệu');
  assert.deepEqual(ids(first), [21]);

  const shorter = await context.service.generateResponse(9, 'Tôi muốn tour 1 ngày', first.sessionId);
  assert.equal(shorter.appliedFilters.durationMin, 1);
  assert.equal(shorter.appliedFilters.durationMax, 1);
  assert.deepEqual(ids(shorter), [20]);

  const cheaper = await context.service.generateResponse(9, 'Đổi ngân sách dưới 800 nghìn', first.sessionId);
  assert.equal(cheaper.appliedFilters.budgetMax, 800_000);
  assert.deepEqual(ids(cheaper), []);
});
