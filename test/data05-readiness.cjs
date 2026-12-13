require('dotenv').config({quiet:true});
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {reviewFor}=require('../database/seeds/data04-reviews');
const {RecommendationRepository}=require('../dist/recommendation/repositories/recommendation.repository');
const {RecommendationService}=require('../dist/recommendation/recommendation.service');
const {ToursRepository}=require('../dist/tours/repositories/tours.repository');
const {DeparturesRepository}=require('../dist/departures/repositories/departures.repository');
const {AnalyticsRepository}=require('../dist/analytics/repositories/analytics.repository');
const {AnalyticsService}=require('../dist/analytics/analytics.service');
const {AnalyticsController}=require('../dist/analytics/analytics.controller');
const {ChatbotService}=require('../dist/chatbot/chatbot.service');

async function main(){
  const c=new Client({host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:'smart_travel_system_v2_data03_test'});
  await c.connect();
  try{
    await c.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const identity=(await c.query("SELECT current_database() db,coalesce(inet_server_addr() <<= inet '127.0.0.0/8',false) server_local,coalesce(inet_client_addr() <<= inet '127.0.0.0/8',false) client_local,current_setting('TimeZone') timezone")).rows[0];
    assert.equal(identity.db,'smart_travel_system_v2_data03_test');assert.ok(identity.server_local&&identity.client_local);
    let queryQueue=Promise.resolve();
    const db={query:(sql,args)=>{const result=queryQueue.then(()=>c.query(sql,args));queryQueue=result.then(()=>{},()=>{});return result;}};
    const rec=new RecommendationRepository(db), service=new RecommendationService(rec);
    const tours=new ToursRepository(db), departures=new DeparturesRepository(db), analytics=new AnalyticsRepository(db);
    const publicTours=await tours.findAllPublished();
    assert.ok(publicTours.every(t=>!String(t.slug).startsWith('sts-data03-demo-')));
    const candidates=await rec.getCandidateTours();
    assert.ok(candidates.every(t=>t.status==='PUBLISHED'&&!String(t.slug).startsWith('sts-data03-demo-')));
    const routes=await departures.findBookableByTourIds(candidates.map(t=>t.tourId));
    const sample=(await c.query("SELECT id FROM users WHERE email LIKE 'sts-data04-synthetic-%@example.invalid' ORDER BY id LIMIT 1")).rows[0]; assert.ok(sample);
    const prefs=await rec.getUserPreferences(sample.id),favorites=await rec.getFavoriteTours(sample.id),behavior=await rec.getBehaviorSignals(sample.id),history=await rec.getCompletedTourHistory(sample.id);
    const ranked=await service.generateChatbotRecommendations(sample.id,30);
    const messages=[];
    const chatMemory={createSession:async()=>({id:1}),saveMessage:async(_id,senderType,messageText)=>messages.push({senderType,messageText}),getMessages:async()=>messages};
    const styleRows=(await c.query('SELECT code,name FROM travel_styles ORDER BY code')).rows;
    const chatbot=new ChatbotService(chatMemory,service,departures,{getAll:async()=>styleRows});
    const response=await chatbot.generateResponse(sample.id,'Gợi ý tour du lịch');
    assert.ok(Array.isArray(response.recommendations));
    const allowed=new Set(candidates.map(t=>t.tourId));
    assert.ok(response.recommendations.every(t=>allowed.has(t.tourId)&&t.departures.length>0));
    const cold=(await c.query(`SELECT u.id FROM users u JOIN roles r ON r.id=u.role_id WHERE r.code='CUSTOMER'
      AND NOT EXISTS(SELECT 1 FROM user_preferences p WHERE p.user_id=u.id) AND NOT EXISTS(SELECT 1 FROM favorites f WHERE f.user_id=u.id)
      AND NOT EXISTS(SELECT 1 FROM behavior_logs l WHERE l.user_id=u.id) AND NOT EXISTS(SELECT 1 FROM bookings b WHERE b.user_id=u.id) LIMIT 1`)).rows[0];
    const coldRanked=await service.generateChatbotRecommendations(cold?.id ?? -2147483000,10);
    const stats=(await c.query(`SELECT
      (SELECT count(*) FROM destinations) destinations,(SELECT count(*) FROM tours) tours,
      (SELECT count(*) FROM tours WHERE status='DRAFT' AND slug LIKE 'sts-data03-demo-%') fixture_drafts,
      (SELECT count(*) FROM tours t JOIN companies c ON c.id=t.company_id WHERE t.status='PUBLISHED' AND c.status='ACTIVE' AND (t.description IS NULL OR btrim(t.description)='')) no_description,
      (SELECT count(*) FROM tours t JOIN companies c ON c.id=t.company_id WHERE t.status='PUBLISHED' AND c.status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM tour_itineraries i WHERE i.tour_id=t.id)) no_itinerary,
      (SELECT count(*) FROM tours t JOIN companies c ON c.id=t.company_id WHERE t.status='PUBLISHED' AND c.status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM tour_services s WHERE s.tour_id=t.id)) no_services,
      (SELECT count(*) FROM tours t JOIN companies c ON c.id=t.company_id WHERE t.status='PUBLISHED' AND c.status='ACTIVE' AND (t.cancellation_policy IS NULL OR btrim(t.cancellation_policy)='')) no_policy,
      (SELECT count(*) FROM tours t JOIN companies c ON c.id=t.company_id WHERE t.status='PUBLISHED' AND c.status='ACTIVE' AND NOT EXISTS(SELECT 1 FROM tour_images i WHERE i.tour_id=t.id)) no_images,
      (SELECT json_object_agg(action_type,n) FROM (SELECT action_type,count(*) n FROM behavior_logs WHERE metadata->>'dataset'='sts-data04-synthetic' GROUP BY action_type) x) events,
      (SELECT count(*) FROM behavior_logs WHERE metadata->>'dataset'='sts-data04-synthetic' AND action_type='SEARCH' AND tour_id IS NOT NULL) searchWithTour,
      (SELECT json_object_agg(travel_style,n) FROM (SELECT p.travel_style,count(*) n FROM user_preferences p JOIN users u ON u.id=p.user_id WHERE u.email LIKE 'sts-data04-synthetic-%@example.invalid' GROUP BY p.travel_style) x) styles`)).rows[0];
    const raw=(await c.query("SELECT r.id,r.rating,r.comment,r.sentiment_label FROM reviews r JOIN bookings b ON b.id=r.booking_id WHERE b.special_request='sts-data04-synthetic' ORDER BY r.id DESC")).rows;
    assert.equal(raw.length,110);
    const groups=new Map(), splits={train:0,validation:0,test:0};
    const reviewIndex=new Map(Array.from({length:110},(_,index)=>[reviewFor(index+1).comment,index+1]));
    for(const row of raw){const i=reviewIndex.get(row.comment);assert.ok(i);const model=reviewFor(i);assert.equal(row.rating,model.rating);assert.equal(row.comment,model.comment);
      const kind=(i-1)%5<3?'positive':(i-1)%5===3?'neutral':'negative';const key=`${kind}-${Math.floor((i-1)/5)%11}`;
      const bucket=Math.floor((i-1)/5)%11<7?'train':Math.floor((i-1)/5)%11<9?'validation':'test';
      if(groups.has(key)) assert.equal(groups.get(key),bucket); else groups.set(key,bucket);splits[bucket]++;
    }
    assert.equal(groups.size,33);assert.equal(new Set(raw.map(r=>r.comment)).size,110);
    const temporal=(await c.query(`WITH days AS (SELECT generate_series('2026-07-01'::date,'2026-12-06'::date,interval '1 day')::date d), daily AS (
      SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date d,count(*) n FROM bookings WHERE special_request='sts-data04-synthetic' GROUP BY 1)
      SELECT count(*)::int days,count(*) FILTER(WHERE coalesce(n,0)=0)::int zeros,coalesce(sum(n),0)::int total,
      coalesce(sum(n) FILTER(WHERE days.d<='2026-11-06'),0)::int train,
      coalesce(sum(n) FILTER(WHERE days.d>'2026-11-06'),0)::int test FROM days LEFT JOIN daily ON daily.d=days.d`)).rows[0];
    assert.equal(temporal.days,159);assert.equal(temporal.total,150);assert.equal(temporal.train+temporal.test,150);
    const tz=(await c.query("SELECT count(*)::int n FROM bookings WHERE special_request='sts-data04-synthetic' AND (created_at AT TIME ZONE 'UTC')::date<>(created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date")).rows[0].n;
    const cutoff=(await c.query(`SELECT (SELECT count(*) FROM behavior_logs WHERE metadata->>'dataset'='sts-data04-synthetic' AND created_at<'2026-11-07 00:00:00+07')::int past,
      (SELECT count(*) FROM behavior_logs WHERE metadata->>'dataset'='sts-data04-synthetic' AND created_at>='2026-11-07 00:00:00+07')::int excluded_future,
      (SELECT count(*) FROM bookings b WHERE b.special_request='sts-data04-synthetic' AND b.status='COMPLETED'
        AND b.created_at<'2026-11-07 00:00:00+07' AND b.completed_at<'2026-11-07 00:00:00+07'
        AND EXISTS(SELECT 1 FROM payments p WHERE p.booking_id=b.id AND p.status='SUCCESS' AND p.paid_at<'2026-11-07 00:00:00+07'))::int completed_asof`)).rows[0];
    const behaviorConsistency=(await c.query(`SELECT
      (SELECT count(*)::int FROM behavior_logs WHERE metadata->>'dataset'='sts-data04-synthetic' AND action_type='SEARCH' AND tour_id IS NOT NULL) invalid_search,
      (SELECT count(*)::int FROM favorites f JOIN users u ON u.id=f.user_id WHERE u.email LIKE 'sts-data04-synthetic-%@example.invalid' AND NOT EXISTS (
        SELECT 1 FROM behavior_logs l WHERE l.user_id=f.user_id AND l.tour_id=f.tour_id AND l.action_type='FAVORITE'
        AND l.created_at=f.created_at AND l.created_at>(SELECT max(x.created_at) FROM behavior_logs x WHERE x.user_id=f.user_id AND x.tour_id=f.tour_id AND x.action_type='UNFAVORITE'))) bad_favorites`)).rows[0];
    assert.equal(behaviorConsistency.invalid_search,0);assert.equal(behaviorConsistency.bad_favorites,0);
    assert.deepEqual(Reflect.getMetadata('roles',AnalyticsController.prototype.getPlatformAnalytics),['PLATFORM_ADMIN']);
    assert.deepEqual(Reflect.getMetadata('roles',AnalyticsController.prototype.getCompanyAnalytics),['COMPANY_ADMIN']);
    const platform=await analytics.getPlatformOverview(); const bookingStats=await analytics.getBookingStatusStatistics();
    const analyticsService=new AnalyticsService(analytics);
    const platformApi=await analyticsService.getPlatformAnalytics();
    assert.equal(platformApi.overview.totalRevenue,null);assert.equal(platformApi.overview.verifiedRealRevenue,null);
    assert.equal(platformApi.overview.simulatedPaymentValue,555000000);assert.equal(platformApi.overview.totalSuccessfulPaymentValue,555000000);
    const companies=(await c.query("SELECT DISTINCT t.company_id id FROM bookings b JOIN tour_departures d ON d.id=b.tour_departure_id JOIN tours t ON t.id=d.tour_id WHERE b.special_request='sts-data04-synthetic' ORDER BY 1 LIMIT 2")).rows;
    const companyAccounts=(await c.query('SELECT r.code,u.is_active,c.status,count(*)::int n FROM companies c JOIN users u ON u.id=c.account_user_id JOIN roles r ON r.id=u.role_id GROUP BY r.code,u.is_active,c.status')).rows;
    const scoped=[]; for(const company of companies){const actual=await analytics.getCompanyOverview(company.id);const ref=(await c.query('SELECT count(*)::int n FROM bookings b JOIN tour_departures d ON d.id=b.tour_departure_id JOIN tours t ON t.id=d.tour_id WHERE t.company_id=$1',[company.id])).rows[0].n;assert.equal(Number(actual.total_bookings),ref);
      const expected=(await c.query(`SELECT count(*)::int n,coalesce(sum(p.amount),0)::numeric amount FROM payments p JOIN bookings b ON b.id=p.booking_id JOIN tour_departures d ON d.id=b.tour_departure_id JOIN tours t ON t.id=d.tour_id WHERE t.company_id=$1 AND p.status='SUCCESS' AND p.payment_method='SIMULATED'`,[company.id])).rows[0];
      const api=await analyticsService.getCompanyAnalytics(company.id);assert.equal(api.overview.totalRevenue,null);assert.equal(api.overview.verifiedRealRevenue,null);assert.equal(api.overview.simulatedPaymentValue,Number(expected.amount));assert.equal(api.overview.simulatedPaymentCount,expected.n);
      scoped.push({companyId:company.id,bookings:ref,successfulPaymentValue:Number(actual.successful_payment_value),simulatedPaymentValue:api.overview.simulatedPaymentValue});}
    const payment=(await c.query("SELECT payment_method,status,count(*)::int n,coalesce(sum(amount),0)::text amount FROM payments GROUP BY payment_method,status ORDER BY payment_method,status")).rows;
    console.log(JSON.stringify({identity,catalog:{...stats,publicTours:publicTours.length,recommendationCandidates:candidates.length,bookableDepartures:routes.length,chatbotRanked:ranked.length,chatbotResponseTours:response.recommendations.length},recommendation:{sample:{preference:!!prefs,favorites:favorites.length,behavior:behavior.length,history:history.length},coldStartExisting:!!cold,coldStartRanked:coldRanked.length,cutoff,behaviorConsistency,excludedFromHistoricalEvaluation:['current preferences','current favorites','reviews','current candidate availability']},sentiment:{reviews:raw.length,unique: new Set(raw.map(r=>r.comment)).size,groups:groups.size,splits,storedLabels:raw.filter(r=>r.sentiment_label!==null).length},forecast:{timezone:'Asia/Ho_Chi_Minh',...temporal,utcDateDifferences:tz,cutoff:'2026-11-07'},dashboard:{platform,bookingStats,companyScopes:scoped,companyAccounts,payment,roleMetadataVerified:true}},null,2));
    await c.query('ROLLBACK');
  }finally{await c.end();}
}
main().catch(e=>{console.error(e.stack);process.exitCode=1;});
