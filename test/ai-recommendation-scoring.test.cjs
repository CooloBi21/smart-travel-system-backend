'use strict';
// STS Phase 3: pure scoring validation; no DB, network or API calls.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const root = process.cwd();
const source = ['dist/recommendation/recommendation.scoring.js', 'dist/src/recommendation/recommendation.scoring.js']
  .map(p => path.join(root, p)).find(p => fs.existsSync(p));
assert.ok(source, 'Run npm run build from sts-backend first.');
const { RecommendationScoring: S, RECOMMENDATION_WEIGHTS: W } = require(source);
const tour = (overrides = {}) => ({tourId: 1, categoryId: 2, destinationId: 3, travelStyle: 'RELAX', durationDays: 3, minPrice: 2000000, ...overrides});
const profile = (overrides = {}) => ({preferredCategoryId: 2, preferredDestinationId: 3, budgetMin: 1000000, budgetMax: 3000000, preferredDurationDays: 3, travelStyle: 'RELAX', completedTourIds: [], historyDestinationIds: [], historyCategoryIds: [], historyTravelStyles: [], favoriteTourIds: [], behaviorTourScores: new Map(), ...overrides});
const history = (rating) => [{tourId: 99, destinationId: 3, categoryId: 2, travelStyle: 'RELAX', reviewRating: rating, bookingStatus: 'COMPLETED'}];
const calc = (t = tour(), p = profile(), h = []) => S.calculate(t, p, h);
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) <= 0.000001, `expected ${expected}, got ${actual}`);

test('REC-01: weights match reviewed source and sum to one', () => {
  assert.deepEqual(W, {preference:.2,budget:.3,duration:.2,destination:.15,tourHistory:.1,behavior:.05});
  close(Object.values(W).reduce((a,b)=>a+b,0), 1);
});
test('REC-02: exact preference matches and fully matched profile scores one', () => {
  const result = calc(tour(), profile({favoriteTourIds:[1]}), history(5));
  for (const key of Object.keys(W)) assert.equal(result[key], 1);
  assert.equal(result.finalScore, 1);
});
test('REC-03: partial category/style match and explicit destination mismatch', () => {
  const result = calc(tour({travelStyle:'BEACH',destinationId:9}));
  assert.equal(result.preference, .5);
  assert.equal(result.destination, 0);
});
test('REC-04: budget boundaries, below minimum, above maximum, missing price', () => {
  for (const price of [1000000,2000000,3000000]) assert.equal(calc(tour({minPrice:price})).budget,1);
  close(calc(tour({minPrice:500000})).budget,.5);
  close(calc(tour({minPrice:3750000})).budget,.5);
  assert.equal(calc(tour({minPrice:4500000})).budget,0);
  assert.equal(calc(tour({minPrice:null})).budget,.5);
});
test('REC-05: duration penalty and lower bound', () => {
  close(calc(tour({durationDays:2})).duration,2/3);
  close(calc(tour({durationDays:4})).duration,2/3);
  assert.equal(calc(tour({durationDays:6})).duration,0);
});
test('REC-06: historical similarity respects review rating', () => {
  for (const [rating, expected] of [[5,1],[3,.6],[1,.25],[null,1]]) close(calc(tour(),profile(),history(rating)).tourHistory,expected);
  close(calc(tour({categoryId:9,travelStyle:'BEACH'}),profile(),history(5)).tourHistory,.4);
});
test('REC-07: favorites and relative behavioral normalization', () => {
  assert.equal(calc(tour(),profile({favoriteTourIds:[1]})).behavior,1);
  const p = profile({behaviorTourScores:new Map([[1,2],[2,4],[3,-2]])});
  assert.equal(calc(tour(),p).behavior,.5);
  assert.equal(calc(tour({tourId:2}),p).behavior,1);
  assert.equal(calc(tour({tourId:3}),p).behavior,0);
  assert.equal(calc(tour({tourId:4}),p).behavior,0);
});
test('REC-08: cold-start profile has finite neutral defaults', () => {
  const p=profile({preferredCategoryId:null,preferredDestinationId:null,budgetMin:0,budgetMax:null,preferredDurationDays:null,travelStyle:null});
  const result=calc(tour(),p);
  assert.deepEqual(result,{preference:.5,budget:1,duration:.5,destination:.5,tourHistory:.5,behavior:0,finalScore:.625});
});
test('REC-09: weighted score matches independently computed example', () => {
  // Preference=.5, budget=.5, duration=2/3, destination=1, history=.42, behavior=.5
  const result=calc(tour({travelStyle:'BEACH',minPrice:3750000,durationDays:2}),profile({behaviorTourScores:new Map([[1,1],[2,2]])}),history(3));
  // History style differs, so history = (.4+.3)*.6 = .42.
  close(result.tourHistory,.42);
  close(result.finalScore,.2*.5+.3*.5+.2*(2/3)+.15+.1*.42+.05*.5);
});
test('REC-10: hybrid uses 80/20 formula and retains component scores', () => {
  const rule=calc(tour(),profile());
  const result=S.applySemanticScore(rule,.8);
  close(result.finalScore,.8*rule.finalScore+.2*.8);
  assert.equal(result.ruleBasedScore,rule.finalScore);
  assert.equal(result.semantic,.8);
  for(const key of Object.keys(W)) assert.equal(result[key],rule[key]);
  assert.equal(rule.semantic,undefined);
});
test('REC-11: semantic influence is reduced for budget/duration mismatch and clamped', () => {
  const rule=calc(tour({minPrice:6000000,durationDays:6}));
  assert.equal(rule.budget,0); assert.equal(rule.duration,0);
  const high=S.applySemanticScore(rule,2);
  assert.equal(high.semantic,1);
  close(high.finalScore,.8*rule.finalScore+.1);
  const low=S.applySemanticScore(rule,-.5);
  assert.equal(low.semantic,0);
  close(low.finalScore,.8*rule.finalScore);
});
test('REC-12: matching tour outranks mismatched tour and finite scores stay in range', () => {
  const best=calc(tour(),profile({favoriteTourIds:[1]}),history(5));
  const poor=calc(tour({tourId:2,categoryId:9,destinationId:9,travelStyle:'BEACH',durationDays:9,minPrice:9000000}),profile(),history(5));
  assert.ok(best.finalScore>poor.finalScore);
  for(const r of [best,poor,S.applySemanticScore(best,.8),S.applySemanticScore(poor,1)]) {
    for(const n of Object.values(r)) assert.ok(Number.isFinite(n)&&n>=0&&n<=1);
  }
});
