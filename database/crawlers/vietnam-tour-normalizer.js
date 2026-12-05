const crypto = require('node:crypto');
const { cleanText } = require('./vietnam-tour-sources');

const DESTINATION_ALIASES = {
  'da-lat': ['da-lat', 'dalat'],
  'da-nang': ['da-nang'],
  'phu-quoc': ['phu-quoc', 'dao-phu-quoc'],
  'khu-bao-ton-thien-nhien-pu-luong': ['pu-luong'],
  'hoi-quan-phuoc-kien': ['hoi-quan-phuoc-kien'],
  'nha-co-phung-hung': ['nha-co-phung-hung'],
  'nui-thien-an': ['nui-thien-an'],
  'thac-gio': ['thac-gio'],
  'moc-chau': ['moc-chau', 'moc-chau-island', 'thac-dai-yem', 'ban-ang'],
  'buon-ma-thuot': ['buon-ma-thuot', 'buon-me-thuot', 'ho-lak', 'buon-don'],
  'ha-long': ['ha-long', 'vinh-ha-long', 'tuan-chau'],
  'can-tho': ['can-tho', 'cho-noi-cai-rang'],
  'chau-doc': ['chau-doc', 'nui-cam', 'tra-su'],
  'mu-cang-chai': ['mu-cang-chai', 'nghia-lo', 'tu-le'],
};

function slugify(value) {
  return cleanText(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 180);
}

function parseDuration(text) {
  const cleaned = cleanText(text);
  const words = cleaned.match(/(\d+)\s*ngày(?:\s*(\d+)\s*đêm)?/i);
  if (words) return Number(words[1]);
  const compact = cleaned.match(/(\d+)\s*N\s*(\d+)\s*Đ/i);
  return compact ? Number(compact[1]) : null;
}

function parsePrice(text, strategy = 'preferred') {
  const cleaned = cleanText(text);
  const preferred = cleaned.match(/giá\s*(?:từ)?\s*:?\s*(\d{1,3}(?:[.,]\d{3})+|\d{6,})\s*(?:₫|đ|VND)/i);
  if (strategy === 'preferred' && preferred) return Number(preferred[1].replace(/[^0-9]/g, ''));
  const candidates = [...cleaned.matchAll(/(\d{1,3}(?:[.,]\d{3})+|\d{6,})\s*(?:₫|đ|VND)/gi)]
    .map((match) => Number(match[1].replace(/[^0-9]/g, '')))
    .filter((value) => Number.isSafeInteger(value) && value >= 100000);
  if (!candidates.length) return null;
  return strategy === 'max' ? Math.max(...candidates) : Math.min(...candidates);
}

function inferStyle(title) {
  const value = title.toLowerCase();
  if (/biển|đảo|phú quốc|nha trang|côn đảo/.test(value)) return 'BEACH';
  if (/nghỉ dưỡng|resort|tự do|wellness/.test(value)) return 'RELAX';
  if (/trek|thám hiểm|leo núi|hang động/.test(value)) return 'ADVENTURE';
  if (/di sản|phố cổ|văn hóa|làng nghề|chùa|đền/.test(value)) return 'CULTURE';
  return 'EXPLORE';
}

function resolveDestination(text, destinations, departureFrom = '') {
  let folded = slugify(text);
  const departure = slugify(departureFrom);
  if (departure) folded = folded.replace(new RegExp(`(^|-)${departure}(?=-|$)`, 'g'), '$1');
  const matches = destinations.flatMap((destination) => {
    const aliases = DESTINATION_ALIASES[destination.slug]
      || [slugify(destination.slug || destination.name)];
    const positions = aliases.filter((alias) => alias.length >= 3)
      .map((alias) => ({ alias, index: (`-${folded}-`).indexOf(`-${alias}-`) }))
      .filter((match) => match.index >= 0);
    if (!positions.length) return [];
    const first = positions.sort((left, right) => left.index - right.index || right.alias.length - left.alias.length)[0];
    return [{ destination, ...first }];
  }).sort((left, right) => left.index - right.index || right.alias.length - left.alias.length);
  return matches[0]?.destination || null;
}

function isInternationalTour(raw) {
  const folded = slugify(`${raw.title} ${raw.sourceUrl}`);
  return /(^|-)(han-quoc|seoul|nami|nhat-ban|osaka|kobe|kyoto|tokyo|fuji|phu-si|trung-hoa|thuong-hai|bac-kinh|hang-chau|dai-loan|dai-bac|dai-trung|cao-hung)(-|$)/.test(folded);
}

function stableSlug(raw) {
  const identity = `${raw.sourceCode}:${raw.sourceId || canonicalizeSourceUrl(raw.sourceUrl)}`;
  const suffix = crypto.createHash('sha256').update(identity).digest('hex').slice(0, 10);
  return `crawl-${raw.sourceCode.toLowerCase()}-${slugify(raw.sourceId || raw.title).slice(0, 145)}-${suffix}`;
}

function canonicalizeSourceUrl(value) {
  const url = new URL(value);
  url.hash = '';
  const trackingNames = new Set(['fbclid', 'gclid', 'dclid', 'msclkid', 'ref', 'referrer']);
  for (const name of [...url.searchParams.keys()]) {
    const lower = name.toLowerCase();
    if (lower.startsWith('utm_') || lower.startsWith('mc_') || trackingNames.has(lower)) url.searchParams.delete(name);
  }
  url.searchParams.sort();
  return url.toString();
}

function normalizeTour(raw, references) {
  const durationDays = parseDuration(`${raw.title} ${raw.listingContext || ''}`) || parseDuration(raw.context);
  const listingPriceStrategy = raw.sourceCode === 'VIETRAVEL' ? 'max' : 'preferred';
  const price = parsePrice(raw.listingContext || '', listingPriceStrategy) || parsePrice(raw.context);
  const international = isInternationalTour(raw);
  const destination = international ? null : resolveDestination(`${raw.title} ${raw.sourceUrl}`, references.destinations, raw.departureFrom);
  const reasons = [];
  if (!durationDays) reasons.push('MISSING_DURATION');
  if (!price) reasons.push('MISSING_PRICE');
  if (international) reasons.push('INTERNATIONAL_TOUR');
  else if (!destination) reasons.push('UNRESOLVED_DESTINATION');
  if (raw.sourceCode === 'VIETRAVEL' && !/^ND[A-Z0-9-]{5,}$/i.test(raw.sourceId || '')) reasons.push('UNVERIFIED_SOURCE_CODE');

  return {
    sourceCode: String(raw.sourceCode || '').trim().toUpperCase(),
    sourceId: raw.sourceId ? String(raw.sourceId).trim().toUpperCase() : null,
    sourceUrl: canonicalizeSourceUrl(raw.sourceUrl),
    slug: stableSlug(raw),
    title: cleanText(raw.title).slice(0, 255),
    description: `Tour tham khảo được chuẩn hóa cho môi trường demo STS từ thông tin công khai của ${raw.sourceCode}. Vui lòng kiểm tra trực tiếp nguồn trước khi sử dụng cho giao dịch.`,
    durationDays,
    price,
    destinationSlug: destination?.slug || null,
    categoryCode: durationDays === 1 ? 'DAY_TOUR' : 'PACKAGE_TOUR',
    travelStyle: inferStyle(raw.title),
    status: 'DRAFT',
    itinerary: [],
    services: [],
    images: [],
    departures: [],
    validation: reasons.length ? 'SKIP' : 'READY_DRAFT',
    reasons,
  };
}

function normalizeAndDeduplicate(rawItems, references) {
  const byIdentity = new Map();
  for (const raw of rawItems) {
    const item = normalizeTour(raw, references);
    const key = `${item.sourceCode}:${item.sourceUrl}`;
    if (!byIdentity.has(key)) byIdentity.set(key, item);
  }
  return [...byIdentity.values()];
}

module.exports = { DESTINATION_ALIASES, slugify, parseDuration, parsePrice, inferStyle, resolveDestination, isInternationalTour, canonicalizeSourceUrl, normalizeTour, normalizeAndDeduplicate };
