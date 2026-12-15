const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const dist = ['dist', 'dist/src'].find((directory) =>
  require('node:fs').existsSync(path.join(directory, 'ai/providers/rule-based-ai.provider.js')),
);
assert.ok(dist, 'Build backend first');
const { RuleBasedAiProvider } = require(path.resolve(dist, 'ai/providers/rule-based-ai.provider.js'));
const classifier = new RuleBasedAiProvider();

const cases = [
  ['Chuyến đi rất tuyệt vời, hướng dẫn viên nhiệt tình và dịch vụ rất tốt.', 'POSITIVE'],
  ['Cảnh đẹp, đồ ăn ngon và lịch trình hợp lý.', 'POSITIVE'],
  ['Tôi rất hài lòng với chuyến đi.', 'POSITIVE'],
  ['Dịch vụ chuyên nghiệp, rất đáng trải nghiệm.', 'POSITIVE'],
  ['Dịch vụ rất tệ, hướng dẫn viên thiếu nhiệt tình và chuyến đi gây thất vọng.', 'NEGATIVE'],
  ['Chất lượng phục vụ kém, xe chật và phải chờ quá lâu.', 'NEGATIVE'],
  ['Chất lượng phục vụ tồi.', 'NEGATIVE'],
  ['Tôi không hài lòng với chuyến đi.', 'NEGATIVE'],
  ['Lịch trình thiếu rõ ràng, dịch vụ không tốt.', 'NEGATIVE'],
  ['Chuyến đi diễn ra theo lịch trình đã thông báo.', 'NEUTRAL'],
  ['Tour khởi hành vào buổi sáng.', 'NEUTRAL'],
  ['Chuyến đi kéo dài một ngày.', 'NEUTRAL'],
  ['Đoàn tham quan ba địa điểm.', 'NEUTRAL'],
  ['Tôi không thất vọng về chuyến đi.', 'POSITIVE'],
  ['Dịch vụ không tốt.', 'NEGATIVE'],
  ['Cảnh đẹp nhưng chất lượng phục vụ chưa tốt.', 'NEUTRAL'],
  ['Hướng dẫn viên nhiệt tình nhưng thời gian chờ quá lâu.', 'NEUTRAL'],
  ['Chuyen di tuyet voi va dich vu tot.', 'POSITIVE'],
  ['Dich vu te va that vong.', 'NEGATIVE'],
  ['Lich trinh bat dau luc buoi sang.', 'NEUTRAL'],
  ['Thay đổi lịch trình được thông báo trước.', 'NEUTRAL'],
];

test('rule-based-v2 classifies Vietnamese sentiment, normalization, negation and mixed text', async () => {
  const results = [];
  for (const [text, expected] of cases) {
    const result = await classifier.analyzeSentiment({ text });
    assert.equal(result.label, expected, text);
    assert.equal(result.modelVersion, 'rule-based-v2');
    results.push({ expected, predicted: result.label });
  }
  assert.deepEqual(
    ['POSITIVE', 'NEUTRAL', 'NEGATIVE'].map((label) =>
      results.filter((row) => row.expected === label && row.predicted === label).length,
    ),
    [6, 8, 7],
  );
});
