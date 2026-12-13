'use strict';
// STS-SENTIMENT-02. Evaluate the existing compiled provider on DATA-04 seed text.
// No database connections, no API keys, no network, no project file writes.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const LABELS = ['POSITIVE', 'NEUTRAL', 'NEGATIVE'];
const round = x => Number(x.toFixed(6));
const divide = (a,b) => b ? a/b : 0;
function metrics(rows) {
  assert.ok(rows.length);
  const matrix = Object.fromEntries(LABELS.map(a => [a,Object.fromEntries(LABELS.map(b=>[b,0]))]));
  for (const {expected,predicted} of rows) {
    assert.ok(LABELS.includes(expected) && LABELS.includes(predicted));
    matrix[expected][predicted]++;
  }
  const perClass = {};
  let correct=0, macroF1=0, balancedAccuracy=0;
  for (const l of LABELS) {
    const tp=matrix[l][l], support=LABELS.reduce((s,k)=>s+matrix[l][k],0);
    const predicted=LABELS.reduce((s,k)=>s+matrix[k][l],0);
    const precision=divide(tp,predicted), recall=divide(tp,support);
    const f1=divide(2*precision*recall,precision+recall);
    correct+=tp; macroF1+=f1/3; balancedAccuracy+=recall/3;
    perClass[l]={support,predicted,precision:round(precision),recall:round(recall),f1:round(f1)};
  }
  return {total:rows.length,correct,accuracy:round(correct/rows.length),macroF1:round(macroF1),balancedAccuracy:round(balancedAccuracy),perClass,confusionMatrix:matrix};
}
function selfTest() {
  const ideal=LABELS.map(expected=>({expected,predicted:expected}));
  assert.equal(metrics(ideal).macroF1,1);
  const majority=metrics(ideal.map(x=>({...x,predicted:'POSITIVE'})));
  assert.equal(majority.accuracy,.333333);
  assert.equal(majority.macroF1,.166667);
  assert.equal(majority.confusionMatrix.NEGATIVE.POSITIVE,1);
  console.log('PASS: metric self-tests');
}
async function main(){
  assert.ok(process.argv.length===2 || (process.argv.length===3 && process.argv[2]==='--self-test'),'Usage: node script.cjs [--self-test]');
  selfTest();
  if(process.argv[2]==='--self-test')return;
  const root=process.cwd();
  const seed=path.join(root,'database/seeds/data04-reviews.js');
  const provider=['dist/ai/providers/rule-based-ai.provider.js','dist/src/ai/providers/rule-based-ai.provider.js'].map(p=>path.join(root,p)).find(p=>fs.existsSync(p));
  assert.ok(fs.existsSync(seed) && provider,'Run from sts-backend after npm run build');
  const {reviewFor}=require(seed);
  const {RuleBasedAiProvider}=require(provider);
  const classifier=new RuleBasedAiProvider();
  const rows=Array.from({length:110},(_,i)=>{
    const r=reviewFor(i+1);
    assert.ok(Number.isInteger(r.rating)&&r.rating>=1&&r.rating<=5);
    assert.ok(typeof r.comment==='string'&&r.comment.startsWith('[Mô phỏng DATA-04] '));
    const text=r.comment.slice('[Mô phỏng DATA-04] '.length);
    const firstPeriod=text.indexOf('.');
    assert.ok(firstPeriod>0,'Expected DATA-04 base sentence');
    return {text,base:text.slice(0,firstPeriod+1),expected:r.rating>=4?'POSITIVE':r.rating===3?'NEUTRAL':'NEGATIVE'};
  });
  assert.equal(new Set(rows.map(r=>r.text)).size,110);
  assert.deepEqual(LABELS.map(l=>rows.filter(r=>r.expected===l).length),[66,22,22]);
  const groups=new Map();
  for(const r of rows){
    if(groups.has(r.base))assert.equal(groups.get(r.base).expected,r.expected);
    else groups.set(r.base,{text:r.base,expected:r.expected});
  }
  assert.equal(groups.size,33);
  assert.deepEqual(LABELS.map(l=>[...groups.values()].filter(r=>r.expected===l).length),[11,11,11]);
  async function predict(text){
    // Never pass rating, target label, user ID or other fixture metadata.
    const result=await classifier.analyzeSentiment({text});
    assert.ok(LABELS.includes(result.label),'Invalid label');
    assert.ok(Number.isFinite(result.confidence)&&result.confidence>=0&&result.confidence<=1,'Invalid confidence');
    assert.equal(result.modelVersion,'rule-based-v1','Unexpected provider version; review baseline first');
    return result;
  }
  for(const [text,expected] of [['Tuyệt vời','POSITIVE'],['TỆ','NEGATIVE'],['Lịch trình đã kết thúc.','NEUTRAL']]){
    assert.equal((await predict(text)).label,expected);
  }
  console.log('PASS: provider output contract and basic sanity checks');
  async function evaluate(items){
    const scored=[];
    for(const r of items)scored.push({expected:r.expected,predicted:(await predict(r.text)).label});
    return metrics(scored);
  }
  const challenge=[
    ['Tôi không hài lòng.','NEGATIVE'],
    ['Tôi không thích chuyến đi này.','NEGATIVE'],
    ['Khách sạn không tốt.','NEGATIVE'],
    ['Tôi không hề thất vọng về chuyến đi này.','POSITIVE'],
    ['Hướng dẫn viên nhiệt tình và xe đến đúng giờ.','POSITIVE'],
    ['Xe đến muộn, phòng bẩn và bữa ăn nguội.','NEGATIVE'],
    ['Chuyến đi diễn ra theo lịch trình đã thông báo.','NEUTRAL'],
    ['Lịch trình ổn nhưng thời gian nghỉ hơi ngắn.','NEUTRAL'],
  ];
  const challengeResults=[];
  for(const [text,expected] of challenge)challengeResults.push({text,expected,predicted:(await predict(text)).label});
  const results={
    evaluation:'DATA04_SEED_TEXT_BASELINE',modelVersion:'rule-based-v1',
    reference:'Rating-derived proxy labels, not human-annotated ground truth',
    fullComments:await evaluate(rows),
    baseSentencesDiagnostic:await evaluate([...groups.values()]),
    alwaysPositiveBaseline:metrics(rows.map(r=>({expected:r.expected,predicted:'POSITIVE'}))),
    challenge:{metrics:metrics(challengeResults),items:challengeResults},
    limitations:['110 generated comments share 33 base sentences and label-correlated endings','Base-sentence diagnostic is not an independent test split','No model training or tuning in this evaluation','Confidence is heuristic, not calibrated probability'],
    databaseReads:0,databaseWrites:0,externalApiRequests:0
  };
  console.log(JSON.stringify(results,null,2));
  console.log('PASS_SENTIMENT_BASELINE_EVALUATION (execution only; not an accuracy threshold)');
}
main().catch(e=>{console.error('STOP:',e.message);process.exitCode=1;});
