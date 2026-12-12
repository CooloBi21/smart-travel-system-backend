require('dotenv').config({ quiet: true });
const { Client } = require('pg');
const candidate = require('./data03-wikidata-candidate.json');
const openReview = require('./data03-open-content-review.json');
const { DESTINATION, actionFor } = require('../seeds/seed-data03-destination');
const TEST = 'smart_travel_system_v2_data03_test';
const DEV = 'smart_travel_system_v2';
const reviewed = {
  Q25281: { label: 'Đà Lạt', type: 'Q515' }, Q7395483: { label: 'Sa Pa', type: 'Q2582669' },
  Q993402: { label: 'Cát Bà', type: 'Q23442' }, Q146695: { label: 'Phú Quốc', type: 'Q23442' },
  Q19491: { label: 'Nha Trang', type: 'Q3249005' }, Q370746: { label: 'Côn Đảo', type: 'Q134999516' },
};
function slugify(value) {
  return value.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
function formatDescription(item) {
  const basic = `${item.description || item.name}. Nguồn dữ liệu: ${item.source} (CC0); thu thập ${item.collectedAt}.`;
  const entry = openReview.destinations.find(row => row.qid === item.qid && row.reference);
  if (!entry) return basic;
  const ref = entry.reference;
  return `${basic}\n\n${ref.summaryVi}\nNguồn: ${ref.source}; tác giả: ${ref.authors} (${ref.history}); giấy phép: ${ref.license} (${ref.licenseUrl}); thay đổi: ${ref.changes}.`;
}
async function processCandidates(client, all, actions, items, apply) {
  for (const item of items) {
    if (!/^Q[1-9]\d*$/.test(item.qid) || item.source !== `https://www.wikidata.org/wiki/${item.qid}` || item.license !== 'CC0-1.0' ||
      !item.name || !Number.isFinite(item.latitude) || !Number.isFinite(item.longitude) || Math.abs(item.latitude) > 90 || Math.abs(item.longitude) > 180) throw new Error('Invalid candidate');
    const slug = slugify(item.name);
    const match = all.filter(row => row.slug === slug || row.name.toLocaleLowerCase('vi') === item.name.toLocaleLowerCase('vi') ||
      (Math.abs(Number(row.latitude)-item.latitude) < 0.01 && Math.abs(Number(row.longitude)-item.longitude) < 0.01));
    const description = formatDescription(item);
    const same = match.length === 1 && match[0].slug === slug && match[0].name === item.name && match[0].description === description &&
      Number(match[0].latitude) === Number(item.latitude.toFixed(6)) && Number(match[0].longitude) === Number(item.longitude.toFixed(6));
    const action = same ? 'SKIP' : match.length ? 'CONFLICT' : 'INSERT';
    actions.push({ qid: item.qid, name: item.name, action, existing: match.map(row => row.slug) });
    if (apply && action === 'INSERT') {
      const result = await client.query(`INSERT INTO public.destinations(name,slug,description,location_name,latitude,longitude,status)
        VALUES($1,$2,$3,$4,$5,$6,'ACTIVE') RETURNING id`, [item.name, slug, description, `${item.name}, Việt Nam`, item.latitude.toFixed(6), item.longitude.toFixed(6)]);
      all.push({ id:result.rows[0].id, name:item.name, slug, description,
        latitude:Number(item.latitude.toFixed(6)), longitude:Number(item.longitude.toFixed(6)) });
    }
  }
}
async function main() {
  const args = process.argv.slice(2);
  if (args.some(arg => !['--apply','--dry-run','--with-hue','--reviewed-only','--confirm-local-development'].includes(arg)) ||
    (args.includes('--apply') && (args.includes('--dry-run') || args.includes('--with-hue'))) ||
    (args.includes('--confirm-local-development') && (!args.includes('--apply') || !args.includes('--reviewed-only'))) ||
    (args.includes('--with-hue') && args.includes('--reviewed-only'))) throw new Error('Invalid mode');
  const apply = args.includes('--apply');
  const database = process.env.DB_TARGET_NAME;
  if (![TEST, DEV].includes(database) || (apply && database !== TEST) || args.includes('--confirm-local-development') ||
    !['localhost','127.0.0.1','::1'].includes(process.env.DB_HOST)) throw new Error('Unsafe target');
  const client = new Client({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 5432), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database });
  await client.connect();
  try {
    const identity = (await client.query(`SELECT current_database() AS db,
      COALESCE(inet_server_addr() <<= inet '127.0.0.0/8' OR inet_server_addr() = inet '::1',false) AS server_local,
      COALESCE(inet_client_addr() <<= inet '127.0.0.0/8' OR inet_client_addr() = inet '::1',false) AS client_local`)).rows[0];
    if (identity.db !== database || !identity.server_local || !identity.client_local) throw new Error('Unsafe connection');
    await client.query(apply ? 'BEGIN ISOLATION LEVEL SERIALIZABLE' : 'BEGIN READ ONLY');
    try {
      if (apply) await client.query("SELECT pg_advisory_xact_lock(hashtext('sts_data03_wikidata_destination_v1'))");
      const all = (await client.query('SELECT id,name,slug,description,latitude,longitude FROM public.destinations')).rows;
      const actions = [];
      if (args.includes('--with-hue')) {
        const matches = all.filter(row => row.slug === DESTINATION.slug || row.name.toLocaleLowerCase('vi') === DESTINATION.name.toLocaleLowerCase('vi') ||
          (Number(row.latitude) === DESTINATION.latitude && Number(row.longitude) === DESTINATION.longitude));
        const action = actionFor(matches);
        actions.push({ source:'UNESCO seed', name:DESTINATION.name, action, existing:matches.map(row => row.slug) });
        if (action === 'INSERT') all.push({ name:DESTINATION.name, slug:DESTINATION.slug, latitude:DESTINATION.latitude, longitude:DESTINATION.longitude });
      }
      const observations = (candidate.observations || []).filter(row => reviewed[row.requestedId]).map(row => {
        const rule = reviewed[row.requestedId];
        if (row.resolvedId !== row.requestedId || row.labelVi !== rule.label || !row.countries.includes('Q881') || !row.types.includes(rule.type)) throw new Error(`Identity not verified: ${row.requestedId}`);
        return { name:row.labelVi, qid:row.resolvedId, description:row.descriptionVi, latitude:row.latitude,
          longitude:row.longitude, source:row.source, license:row.license, collectedAt:row.collectedAt };
      });
      const items = [...candidate.candidates, ...observations];
      const selected = args.includes('--reviewed-only') ? items.filter(item => ['Q993402','Q19491'].includes(item.qid)) : items;
      if (args.includes('--reviewed-only') && (selected.length !== 2 || new Set(selected.map(item => item.qid)).size !== 2)) throw new Error('Reviewed candidate identity mismatch');
      await processCandidates(client, all, actions, selected, apply);
      console.log(JSON.stringify({ database, mode:apply?'APPLY_TEST':'DRY_RUN', actions }, null, 2));
      await client.query(apply ? 'COMMIT' : 'ROLLBACK');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
  } finally { await client.end(); }
}
if (require.main === module) main().catch(error => { console.error(`Import stopped: ${error.message}`); process.exitCode=1; });
module.exports = { processCandidates, formatDescription };
