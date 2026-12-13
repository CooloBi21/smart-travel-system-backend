'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
function load(name) {
  for (const prefix of ['../dist', '../dist/src']) {
    const file = path.join(__dirname, prefix, name);
    if (fs.existsSync(file)) return require(file);
  }
  throw new Error('Build backend first: npm run build');
}
const { GeminiChatService } = load('ai/gemini-chat.service.js');
const { ChatbotService } = load('chatbot/chatbot.service.js');
const values = { GEMINI_CHAT_ENABLED: 'true', GEMINI_API_KEY: 'mock-only', GEMINI_CHAT_MODEL: 'gemini-test' };
const provider = (overrides = {}) => new GeminiChatService({ get: key => ({ ...values, ...overrides })[key] });
const context = { matchedCount: 1, hasBudget: true, hasDuration: false, hasDestination: false, hasStyle: false, hasDeparturePeriod: false, options: [{ destinationName: 'Đà Lạt', durationDays: 3, minPrice: 2000000 }] };
const question = 'Bạn muốn ưu tiên thời lượng ngắn hơn không?';
function reply(question, finishReason = 'STOP') {
  return { ok: true, json: async () => ({ candidates: [{ finishReason, content: { parts: [{ text: JSON.stringify({ question }) }] } }] }) };
}
function withFetch(t, fn) { t.mock.method(globalThis, 'fetch', fn); }
test('LLM-01: disabled by default, no provider call', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => { throw Error('unexpected'); });
  assert.equal(await provider({ GEMINI_CHAT_ENABLED: undefined }).generateFollowUp(context), null);
  assert.equal(mock.mock.callCount(), 0);
});
test('LLM-02: successful generation uses header auth and bounded JSON', async t => {
  withFetch(t, async (url, options) => {
    assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    assert.equal(options.headers['x-goog-api-key'], 'mock-only');
    assert.equal(options.redirect, 'error');
    const body = JSON.parse(options.body);
    assert.deepEqual(JSON.parse(body.contents[0].parts[0].text), context);
    assert.equal(body.generationConfig.responseMimeType, 'application/json');
    return reply(question);
  });
  assert.deepEqual(await provider().generateFollowUp(context), { question, model: 'gemini-test' });
});
test('LLM-03: HTTP 429 uses fallback without retry', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => ({ ok: false, status: 429 }));
  assert.equal(await provider().generateFollowUp(context), null);
  assert.equal(mock.mock.callCount(), 1);
});
test('LLM-04: network/abort error uses fallback', async t => {
  withFetch(t, async () => { throw new Error('mock abort'); });
  assert.equal(await provider().generateFollowUp(context), null);
});
test('LLM-05: invalid output, truncation and numeric claim rejected', async t => {
  const responses = [reply('Bạn có muốn tour 999đ?'), reply(question, 'MAX_TOKENS'), { ok: true, json: async () => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'not json' }] } }] }) }];
  withFetch(t, async () => responses.shift());
  for (let i=0;i<3;i++) assert.equal(await provider().generateFollowUp(context), null);
});
function setup(ai) {
  const history = [];
  const repo = { createSession: async () => ({ id: 1 }), saveMessage: async (sessionId,senderType,messageText) => { const x = { sessionId,senderType,messageText }; history.push(x); return x; }, getMessages: async () => [...history] };
  const recommendation = { generateChatbotRecommendations: async () => [{ tour: { tourId: 1, title:'Tour Đà Lạt',slug:'da-lat',destinationName:'Đà Lạt', durationDays:3, travelStyle:'EXPLORE',categoryCode:'DOMESTIC',description:null,itineraryText:null,servicesText:null,primaryImageUrl:null,minPrice:2000000 }, breakdown:{finalScore:0.8},reason:'Tour còn lịch.' }] };
  const departures = { findBookableByTourIds: async () => [{ id: 12, tourId:1, departureDate: new Date('2099-06-15T03:00:00Z'),pricePerPerson:2000000,capacity:12,reservedSlots:2 }] };
  const styles = { getAll: async () => [] };
  return { service:new ChatbotService(repo,recommendation,departures,styles,ai),history };
}
test('LLM-06: real service integration preserves database facts and does not send raw customer text', async t => {
  withFetch(t, async (_url, opts) => {
    assert.ok(!opts.body.includes('private@example.invalid'));
    return reply(question);
  });
  const {service,history}=setup(provider());
  const result=await service.generateResponse(7,'Tour dưới 3 triệu private@example.invalid');
  assert.equal(result.responseMode,'GEMINI_ASSISTED');
  assert.equal(result.generationModel,'gemini-test');
  assert.equal(result.recommendations[0].minPrice,2000000);
  assert.equal(result.recommendations[0].departures[0].availableSeats,10);
  assert.ok(result.message.endsWith(question));
  assert.equal(history[1].messageText,result.message);
});
test('LLM-07: missing key/model leaves deterministic response and source unchanged', async t => {
  const mock=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected');});
  const {service}=setup(provider({GEMINI_CHAT_MODEL:undefined}));
  const result=await service.generateResponse(7,'Tour dưới 3 triệu');
  assert.equal(result.responseMode,'RULE_BASED');
  assert.equal(result.generationModel,null);
  assert.equal(result.source,'PERSONALIZED_RECOMMENDATION_ENGINE');
  assert.equal(result.recommendations.length,1);
  assert.equal(mock.mock.callCount(),0);
});
