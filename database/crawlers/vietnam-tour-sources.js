const cheerio = require('cheerio');

const SOURCES = [
  {
    code: 'VIETRAVEL',
    listingUrl: 'https://travel.com.vn/en/du-lich-viet-nam.aspx',
    hosts: ['travel.com.vn'],
    detailPath: /\/(chuong-trinh\/|en\/[^/]+$)/i,
  },
  {
    code: 'BESTPRICE',
    listingUrl: 'https://www.bestprice.vn/tour',
    hosts: ['bestprice.vn', 'www.bestprice.vn'],
    detailPath: /\/tour\/[^/]+\.html$/i,
  },
  {
    code: 'SAIGONTOURIST',
    listingUrl: 'https://saigontourist.net/tours/phu-quoc',
    hosts: ['saigontourist.net'],
    detailPath: /\/tour(s)?\//i,
  },
];

function cleanText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function hasDuration(value) {
  return /(\d+)\s*ngày(?:\s*(\d+)\s*đêm)?/i.test(value)
    || /(\d+)\s*N\s*(\d+)\s*Đ/i.test(value);
}

function absoluteUrl(base, href) {
  try {
    const url = new URL(href, base);
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function nearbyText($, element, sourceCode) {
  if (sourceCode === 'VIETRAVEL' && $(element).attr('data-field') === 'tourName') {
    const card = $(element).closest('li');
    const code = cleanText(card.find('[data-field="tourCode"]').first().text());
    const departureFrom = cleanText(card.find('[data-field="departureFrom"]').first().text());
    const duration = cleanText(card.find('[data-field="duration"]').first().text());
    const priceNode = card.find('[data-field="priceFrom"]').first();
    const price = cleanText(priceNode.attr('data-price') || priceNode.text());
    return cleanText(`${code} ${departureFrom} ${duration} ${price ? `${price} VND` : ''}`);
  }
  let current = $(element);
  let fallback = '';
  for (let depth = 0; depth < 5 && current.length; depth += 1) {
    const text = cleanText(current.text());
    if (hasDuration(text) && /(₫|đ|VND|liên hệ)/i.test(text)) {
      fallback = text;
      if (sourceCode !== 'VIETRAVEL' || /\bND[A-Z0-9-]{5,}\b/i.test(text)) return text;
    }
    current = current.parent();
  }
  return fallback || cleanText($(element).parent().text());
}

function extractSourceCode(text, url, sourceCode) {
  const patterns = sourceCode === 'VIETRAVEL'
    ? [/\b(ND[A-Z0-9-]{5,})\b/i, /program\s*code\s*:?\s*([A-Z0-9-]+)/i]
    : sourceCode === 'SAIGONTOURIST'
      ? [/\b(STN\d{3}-\d{4}-\d{4,})\b/i]
      : [];
  for (const pattern of patterns) {
    const match = text.match(pattern) || url.match(pattern);
    if (match) return match[1].toUpperCase();
  }
  return new URL(url).pathname.split('/').filter(Boolean).at(-1)?.slice(0, 120) || null;
}

function extractListing(html, source, limit) {
  const $ = cheerio.load(html);
  const items = [];
  const seen = new Set();

  $('a[href]').each((_, element) => {
    if (items.length >= limit) return;
    const url = absoluteUrl(source.listingUrl, $(element).attr('href'));
    if (!url || seen.has(url)) return;
    const parsed = new URL(url);
    if (!source.hosts.includes(parsed.hostname)) return;

    const title = cleanText($(element).attr('title') || $(element).text() || $('img', element).attr('alt'));
    if (title.length < 12 || /^(chi tiết|xem chi tiết|view details)$/i.test(title)) return;
    const context = nearbyText($, element, source.code);
    const likelyDetail = source.detailPath.test(parsed.pathname) || hasDuration(title);
    if (!likelyDetail || !hasDuration(`${title} ${context}`)) return;

    seen.add(url);
    items.push({
      sourceCode: source.code,
      sourceUrl: url,
      sourceId: extractSourceCode(`${title} ${context}`, url, source.code),
      title,
      context,
      departureFrom: source.code === 'VIETRAVEL'
        ? cleanText($(element).closest('li').find('[data-field="departureFrom"]').first().text())
        : null,
    });
  });
  return items;
}

function extractDetail(html, raw) {
  const $ = cheerio.load(html);
  const metaTitle = cleanText($('meta[property="og:title"]').attr('content'));
  const heading = cleanText($('h1').first().text());
  const isGenericTitle = (value) => {
    const folded = cleanText(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    return /he thong ban tour|du lich vietravel|bestprice|saigontourist/.test(folded);
  };
  const title = [heading, metaTitle].find((value) => value && value.length >= 12 && !isGenericTitle(value)) || raw.title;
  const body = cleanText($('main').text() || $('body').text()).slice(0, 30000);
  return {
    ...raw,
    listingContext: raw.context,
    title,
    context: cleanText(`${title} ${body}`),
    sourceId: extractSourceCode(`${title} ${raw.context || ''} ${body}`, raw.sourceUrl, raw.sourceCode) || raw.sourceId,
  };
}

function crawlerTimeoutMs() {
  const configured = Number(process.env.STS_CRAWLER_TIMEOUT_MS || 30000);
  return Number.isFinite(configured) ? Math.min(60000, Math.max(5000, configured)) : 30000;
}

function retryDelayMs(response, attempt) {
  const retryAfter = response?.headers?.get?.('retry-after');
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) return Math.min(30000, Math.max(0, seconds * 1000));
    const dateDelay = Date.parse(retryAfter) - Date.now();
    if (Number.isFinite(dateDelay)) return Math.min(30000, Math.max(0, dateDelay));
  }
  return Math.min(8000, 500 * (2 ** attempt) + Math.floor(Math.random() * 250));
}

async function fetchText(url, timeoutMs = crawlerTimeoutMs(), maxAttempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await fetch(url, {
        headers: {
          'User-Agent': 'SmartTravelSystemCatalogResearch/1.0 (+educational-demo; contact=local-admin)',
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: controller.signal,
      });
      if (response.ok) return await response.text();
      const retryable = response.status === 429 || response.status >= 500;
      const error = new Error(`HTTP ${response.status}`);
      if (!retryable || attempt === maxAttempts - 1) throw error;
      lastError = error;
    } catch (error) {
      const retryable = error?.name === 'AbortError' || error instanceof TypeError || /^HTTP (429|5\d\d)$/.test(error.message);
      if (!retryable || attempt === maxAttempts - 1) throw error;
      lastError = error;
    } finally {
      clearTimeout(timeout);
    }
    const safeTarget = `${new URL(url).origin}${new URL(url).pathname}`;
    console.warn(`[crawler] retry ${attempt + 2}/${maxAttempts} for ${safeTarget}: ${lastError.message}`);
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs(response, attempt)));
  }
  throw lastError;
}

async function crawlSources({ limit = 75, fetcher = fetchText, sourceCodes } = {}) {
  const selected = sourceCodes?.length
    ? SOURCES.filter((source) => sourceCodes.includes(source.code))
    : SOURCES;
  if (!selected.length) throw new Error('No matching crawler sources selected.');
  const perSource = Math.max(1, Math.ceil(limit / selected.length));
  const report = [];
  const items = [];
  for (const source of selected) {
    try {
      const html = await fetcher(source.listingUrl);
      const extracted = extractListing(html, source, perSource);
      const detailed = [];
      let detailSuccess = 0;
      let detailFailed = 0;
      for (const item of extracted) {
        try {
          detailed.push(extractDetail(await fetcher(item.sourceUrl), item));
          detailSuccess += 1;
        } catch {
          detailed.push(item);
          detailFailed += 1;
        }
      }
      report.push({
        source: source.code, url: source.listingUrl,
        status: detailFailed ? 'PARTIAL' : 'SUCCESS', extracted: detailed.length,
        requestsSucceeded: 1 + detailSuccess, requestsFailed: detailFailed,
      });
      items.push(...detailed);
    } catch (error) {
      report.push({ source: source.code, url: source.listingUrl, status: 'FAILED', extracted: 0, requestsSucceeded: 0, requestsFailed: 1, reason: error.message });
    }
  }
  return { report, items: items.slice(0, limit) };
}

module.exports = { SOURCES, cleanText, extractListing, extractDetail, crawlerTimeoutMs, retryDelayMs, crawlSources, fetchText };
