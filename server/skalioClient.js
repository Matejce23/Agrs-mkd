// Thin wrapper over the Skalio API. One instance per user (carries that buyer's token).
//
// Budgets in the Skalio API are in CENTS (1300 = $13, 500 = $5). This client converts:
// reads return dollars; writes accept dollars and send cents.

import { acquireRate } from './rateLimiter.js';

const BASE = process.env.SKALIO_BASE_URL || 'https://skalio-487118111089.europe-west1.run.app';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const METRICS = [
  'budget', 'bid_strategy', 'cost', 'revenue', 'net_profit', 'roi', 'rpc', 'cpa',
  'conversions', 'ctr', 'cpc', 'cr', 'ad_clicks', 'clicks', 'cpm', 'rpm',
  'days_running', 'impressions', 'sessions', 'view_content', 'leads',
  'campaign_status', 'record_count', 'ts_cpa', 'ts_rpc', 'eps', 'ts_epc',
  'ts_cr', 'purchases_conversion_value', 'roas',
];

export class SkalioClient {
  constructor({ token, buyerCode, adAccountIds }) {
    this.token = token;
    this.buyerCode = buyerCode;
    this.adAccountIds = adAccountIds || [];
  }

  headers() {
    return {
      accept: 'application/json, text/plain, */*',
      authorization: `Bearer ${this.token}`,
      'content-type': 'application/json',
    };
  }

  // category: 'read' (120/min) | 'write' (20/min) | 'ai' (3/min). We self-throttle
  // per the token's bucket BEFORE sending, and still honor a server 429 + Retry-After
  // as a safety net (waits the header delay and retries, up to a few times).
  async #req(path, { method = 'GET', body, category = 'read' } = {}) {
    await acquireRate(this.token, category);
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${BASE}${path}`, {
        method,
        headers: this.headers(),
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429 && attempt < 5) {
        const ra = Number(res.headers.get('retry-after'));
        const waitMs = (Number.isFinite(ra) && ra > 0 ? ra : Math.min(60, 2 ** attempt)) * 1000;
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        const err = new Error(`Skalio ${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
        err.status = res.status;
        err.rateLimited = res.status === 429;
        throw err;
      }
      return res.json();
    }
  }

  // Validate/decode the stored token. Returns { Username, Email, exp, ... }.
  async getSession() {
    return this.#req(`/api/admin/auth/get-session?token=${encodeURIComponent(this.token)}`);
  }

  // List campaigns (current state) for a date range. Returns normalized campaigns.
  async getCampaigns({ startDate, endDate }) {
    const body = {
      startDate, endDate,
      groupBy: ['fb_campaign_name', 'campaign_id'],
      metrics: METRICS,
      displayFields: ['bid_strategy'],
      filters: { ad_account_id: this.adAccountIds, buyer: [this.buyerCode] },
      metricsFilters: [],
      levelTab: 'campaign',
      sortBy: 'roi', sortDir: 'desc',
      page: 1, pageSize: 200,
    };
    const json = await this.#req('/api/performance/dynamic-analytics/v2/query', { method: 'POST', body });
    return (json.data || []).map(normalizeCampaign);
  }

  // Day-by-day rows for one campaign, newest first.
  async getDailyHistory({ campaignId, startDate, endDate }) {
    const body = {
      startDate, endDate,
      groupBy: ['date'],
      metrics: METRICS,
      filters: { ad_account_id: this.adAccountIds, buyer: [this.buyerCode], campaign_id: [campaignId] },
      metricsFilters: [],
      levelTab: 'campaign',
      sortBy: 'date', sortDir: 'desc',
      page: 1, pageSize: 50,
    };
    const json = await this.#req('/api/performance/dynamic-analytics/v2/query', { method: 'POST', body });
    return (json.data || []).map((d) => ({
      date: d.date,
      roi: Number(d.roi),
      net_profit: Number(d.net_profit),
      cost: Number(d.total_cost),
      revenue: Number(d.total_revenue),
      status: d.campaign_status,
    }));
  }

  // ---- WRITES (used in Phase 2) ----
  async updateBudget({ adSetId, budgetDollars }) {
    return this.#req('/api/facebook/adSet/update', {
      method: 'PUT', category: 'write',
      body: { adSetId, daily_budget: Math.round(budgetDollars * 100), Draft: false, publish: true },
    });
  }

  async updateTargetRoas({ adSetId, targetRoas }) {
    return this.#req('/api/facebook/adSet/update', {
      method: 'PUT', category: 'write',
      body: {
        adSetId, bidStrategy: 'LOWEST_COST_WITH_MIN_ROAS',
        targetRoas, optimizationGoal: 'VALUE', Draft: false, publish: true,
      },
    });
  }

  async setCampaignStatus({ campaignId, status }) {
    return this.#req('/api/facebook/campaign/update', {
      method: 'PUT', category: 'write',
      body: { campaignId, status, Draft: false, publish: true },
    });
  }

  // ---- AD SPY ----
  async adSpyFacets({ date, urlCategoryIds = 1 }) {
    const qs = buildQuery({ date, urlCategoryIds, paginated: 1, limit: 50, offset: 0 });
    return this.#req(`/api/ads-spy/static-facets-prefetch?${qs}`);
  }

  // Grouped keyword folders (ranked). Pass groupBy:'main_keyword'.
  // feedProvider omitted = all competitors. mainKeywordContains = keyword search.
  async adSpyKeywordFolders({ date, language, feedProvider, mediaType, daysRunning, mainKeywordContains, urlCategoryIds = 1, page = 1, limit = 50 }) {
    const qs = buildQuery({
      page, limit, sortBy: 'date', sortDir: 'desc', groupBy: 'main_keyword', urlCategoryIds,
      date, language, feedProvider, mediaType, mainKeywordContains, days_running: daysRunningParam(daysRunning),
    });
    const json = await this.#req(`/api/ads-spy/adheart-teasers?${qs}`);
    return json.data || [];
  }

  // The ads inside one keyword folder.
  async adSpyKeywordAds({ keyword, date, language, feedProvider, mediaType, daysRunning, urlCategoryIds = 1, page = 1, limit = 50 }) {
    const qs = buildQuery({
      page, limit, sortBy: 'date', sortDir: 'desc', folderMainKeyword: keyword, skipTotal: 1, urlCategoryIds,
      date, language, feedProvider, mediaType, days_running: daysRunningParam(daysRunning),
    });
    const json = await this.#req(`/api/ads-spy/adheart-teasers?${qs}`);
    return json.data || [];
  }

  // ---- LAUNCH ----
  // Available channel count per feed: { predicto, mine, frontstory, ... }
  async freeChannelsCount() {
    const json = await this.#req('/api/rsoc/campaign/free-channels-count');
    return json.data || json || {};
  }

  async listPresets(userId, presetType = 'ai') {
    const qs = buildQuery({ presetType, userId, _t: Date.now() });
    const json = await this.#req(`/api/ai-campaign/presets?${qs}`);
    return json.data || [];
  }

  async createAICampaign(body) {
    return this.#req('/api/ai-campaign/createAIcampaign', { method: 'POST', body, category: 'ai' });
  }

  // ---- MANUAL ARTICLE LOOKUP ----
  // Search the approved-article pool for a feed. `language` is the long name
  // ("English"/"Spanish"). Returns trimmed rows (no heavy articleContent body).
  async searchArticles({ search, feed, language = 'English', status = 'approved', limit = 10 }) {
    const qs = buildQuery({
      dates: '', nameSearch: '', search: (search || '').trim(), buyer: '', vertical: '', country: '',
      status, feed, offset: 0, limit, sort: '', language, requestedFromDashboard: 'all',
    });
    const json = await this.#req(`/api/rsoc/articles/getAll?${qs}`);
    return (json.data || []).map((a) => ({
      articleId: a.AGRSAID,        // <- the id the launch payload needs (NOT the numeric id)
      headline: a.headline || a.name || '',
      mainKeyword: a.mainKeyword || '',
      feed: a.feed,
    }));
  }
}

// "1 days,2 days,…N days" from a [min,max] range; null/empty → undefined (omit).
function daysRunningParam(range) {
  if (!range || !Array.isArray(range) || range.length !== 2) return undefined;
  const [min, max] = range;
  if (!Number.isFinite(min) || !Number.isFinite(max) || max < min) return undefined;
  const out = [];
  for (let n = min; n <= max; n++) out.push(`${n} days`);
  return out.join(',');
}

function buildQuery(params) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    sp.set(k, String(v));
  }
  return sp.toString();
}

// Map a raw campaign row to the shape the rule engine expects.
export function normalizeCampaign(row) {
  const bid = Array.isArray(row.bid_strategy) ? row.bid_strategy[0] : null;
  const bud = Array.isArray(row.budget) ? row.budget[0] : null;
  return {
    campaignId: row.campaign_id,
    name: row.fb_campaign_name,
    status: row.campaign_status,
    daysRunning: row.days_running,
    // budget array values are in cents -> dollars
    budget: bud ? Number(bud.budget) / 100 : null,
    adSetId: bid?.adsetId || bud?.adsetId || null,
    targetRoas: bid ? Number(bid.targetRoas) : null,
    bidStrategy: bid?.bidStrategy || null,
    roi: Number(row.roi),
    roas: Number(row.roas),
    cost: Number(row.total_cost),
    revenue: Number(row.total_revenue),
    netProfit: Number(row.net_profit),
    tsRpc: Number(row.ts_rpc),
  };
}
