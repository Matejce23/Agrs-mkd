// Thin wrapper over the Skalio API. One instance per user (carries that buyer's token).
//
// Budgets in the Skalio API are in CENTS (1300 = $13, 500 = $5). This client converts:
// reads return dollars; writes accept dollars and send cents.

import { acquireRate, peekRate, note429 } from './rateLimiter.js';
import { trackedFetch } from './httpClient.js';
import { getTokenOwners } from './store.js';

// Resolve an old-API JWT back to its buyer for clear "which token expired" logging.
function ownerOfToken(token) {
  try { const o = getTokenOwners().find((x) => x.token === token); return o ? (o.displayName || o.username || o.buyerCode || 'unknown') : 'unknown (not in config)'; }
  catch { return 'unknown'; }
}

// Hard timeouts so no outbound socket can hang forever (hung sockets leak and exhaust the pool).
const OLD_REQ_TIMEOUT_MS = Number(process.env.OLD_REQ_TIMEOUT_MS) || 60000;   // old API gets slow under multi-buyer load; 30s was aborting article searches
const LAUNCH_TIMEOUT_MS = Number(process.env.LAUNCH_TIMEOUT_MS) || 90000;

// Media we pull from third parties (ads-spy mp4s, JSON2Video renders) before re-hosting it on
// Skalio's file-manager. Skalio's /public/v1/files runs on Vercel (~4.5 MB request-body cap), so
// anything bigger is guaranteed to 413 — there is no point downloading it at all.
const MEDIA_FETCH_TIMEOUT_MS = Number(process.env.MEDIA_FETCH_TIMEOUT_MS) || 60000;
const MEDIA_MAX_BYTES = Number(process.env.FILE_UPLOAD_MAX_BYTES) || 4.5 * 1024 * 1024;
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;

// Download a remote file into a Buffer with BOTH bounds enforced:
//   • a hard abort timeout (via trackedFetch) — a bare fetch() here could hang forever, which is the
//     exact socket-leak that once exhausted the outbound pool;
//   • a size ceiling checked against Content-Length FIRST (so an oversized file is never downloaded)
//     and again while streaming (covers chunked responses that declare no length).
// Oversize throws with status 413 so callers can report it like any other upload rejection.
async function fetchBoundedBuffer(url, { timeoutMs = MEDIA_FETCH_TIMEOUT_MS, maxBytes = MEDIA_MAX_BYTES } = {}) {
  let res;
  try {
    res = await trackedFetch(url, {}, timeoutMs);
  } catch (err) {
    // trackedFetch aborts on timeout; surface that as a readable cause instead of "This operation
    // was aborted", which tells the buyer nothing about which step failed.
    const aborted = err?.name === 'AbortError' || /abort|timed out/i.test(err?.message || '');
    const e = new Error(aborted ? `source download timed out after ${timeoutMs}ms` : `source fetch failed: ${err.message}`);
    e.status = aborted ? 504 : (err.status || 502); throw e;
  }
  if (!res.ok) { const e = new Error(`source fetch failed (${res.status}) for ${url}`); e.status = res.status; throw e; }

  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    try { await res.body?.cancel(); } catch { /* */ }
    const e = new Error(`source is ${mb(declared)} — over the ${mb(maxBytes)} upload cap (not downloaded)`);
    e.status = 413; throw e;
  }
  const sourceType = res.headers.get('content-type') || '';
  if (!res.body) return { buffer: Buffer.from(await res.arrayBuffer()), sourceType };

  const reader = res.body.getReader();
  const chunks = []; let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch { /* */ }
      const e = new Error(`source exceeds the ${mb(maxBytes)} upload cap (aborted mid-download)`);
      e.status = 413; throw e;
    }
    chunks.push(value);
  }
  return { buffer: Buffer.concat(chunks), sourceType };
}

const BASE = process.env.SKALIO_BASE_URL || 'https://skalio-487118111089.europe-west1.run.app';
// Public API (separate base + skl_live_ token) — used ONLY to upload reference images
// to the file-manager so AI-creative reference launches have a real file-manager URL.
const PUBLIC_BASE = process.env.SKALIO_PUBLIC_BASE_URL || 'https://www.skalio.io';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const METRICS = [
  'budget', 'bid_strategy', 'cost', 'revenue', 'net_profit', 'roi', 'rpc', 'cpa',
  'conversions', 'ctr', 'cpc', 'cr', 'ad_clicks', 'clicks', 'cpm', 'rpm',
  'days_running', 'impressions', 'sessions', 'view_content', 'leads',
  'campaign_status', 'record_count', 'ts_cpa', 'ts_rpc', 'eps', 'ts_epc',
  'ts_cr', 'purchases_conversion_value', 'roas',
];

// Resilient cache for the slow public /presets endpoint (30s+, frequently times out). Once a buyer's
// presets load we keep them: a fresh hit (<TTL) skips the network entirely — so a launch fired right
// after opening the screen never re-times-out — and on ANY fetch error we serve the last good list.
// Stale beats empty: an empty preset list makes every category skip with "no preset configured".
const PRESETS_TTL_MS = Number(process.env.PRESETS_CACHE_TTL_MS) || 10 * 60 * 1000;
const _presetsCache = new Map();   // key -> { at, data }

// Round-robin cursor for aggressive read-token sharing (module-global so every client instance shares it).
let _rrCounter = 0;

// Old-API JWTs that returned 403 "invalid or expired token" — quarantined (module-global) so the shared
// ad-spy/article pool stops re-picking a dead token every request. TTL-bounded so a token that gets
// refreshed in config is retried again after the window (no restart needed).
const _badArticleTokens = new Map();   // token -> quarantinedUntil (ms epoch)
const ARTICLE_TOKEN_QUARANTINE_MS = Number(process.env.ARTICLE_TOKEN_QUARANTINE_MS) || 15 * 60 * 1000;
const isArticleTokenBad = (t) => { const u = _badArticleTokens.get(t); if (!u) return false; if (Date.now() >= u) { _badArticleTokens.delete(t); return false; } return true; };
const quarantineArticleToken = (t) => { if (t) _badArticleTokens.set(t, Date.now() + ARTICLE_TOKEN_QUARANTINE_MS); };

// Ads-spy cache. Ad-spy is shared, public, slowly-changing data, so we cache successful responses keyed
// by their full query and serve repeats from memory — repeated/overlapping previews stop re-hitting
// Skalio entirely. SAFETY: we NEVER cache an empty or failed result (a throw propagates and is never
// reached here; an empty array is skipped), so a keyword can only ever be MISSED if its read genuinely
// failed — and a failed read isn't cached, so it just refetches fresh next time.
const ADSPY_TTL_MS = Number(process.env.ADSPY_CACHE_TTL_MS) || 8 * 60 * 1000;
const ADSPY_CACHE_MAX = Number(process.env.ADSPY_CACHE_MAX) || 4000;
const _adspyCache = new Map();   // key -> { at, data }
function adspyCacheGet(key) {
  const h = _adspyCache.get(key);
  if (h && Date.now() - h.at < ADSPY_TTL_MS) return h.data;
  if (h) _adspyCache.delete(key);   // expired
  return null;
}
function adspyCacheSet(key, data) {
  if (!Array.isArray(data) || !data.length) return;   // never cache empty/failed results
  _adspyCache.set(key, { at: Date.now(), data });
  if (_adspyCache.size > ADSPY_CACHE_MAX) {            // bound memory: drop oldest entries
    const drop = _adspyCache.size - ADSPY_CACHE_MAX; let i = 0;
    for (const k of _adspyCache.keys()) { if (i++ >= drop) break; _adspyCache.delete(k); }
  }
}

export class SkalioClient {
  constructor({ token, publicToken, publicTokenSource, buyerCode, adAccountIds, readTokenPool, articleTokenPool }) {
    this.token = token;
    this.publicToken = publicToken || '';
    this.publicTokenSource = publicTokenSource || 'unknown';
    this.buyerCode = buyerCode;
    this.adAccountIds = adAccountIds || [];
    // Shared pool of public tokens — only for SHARED reads (Ad Spy), to borrow idle buyers' read budget.
    this.readTokenPool = Array.isArray(readTokenPool) ? readTokenPool : [];
    // Shared pool of OLD-API tokens — only for article search (Old API), to parallelize across buyers.
    this.articleTokenPool = Array.isArray(articleTokenPool) ? articleTokenPool : [];
  }

  // Idlest OLD-API token for article search (least-loaded, like the read pool), SKIPPING any token
  // quarantined for being expired/invalid. ARTICLE_POOL=off disables pooling.
  #pickArticleToken() {
    const pool = (this.articleTokenPool || []).filter((t) => !isArticleTokenBad(t));
    if (process.env.ARTICLE_POOL === 'off' || !pool.length) {
      const own = this.token || '';
      return isArticleTokenBad(own) ? '' : own;
    }
    let best = pool[0], bestAvail = peekRate(pool[0], 'read');
    for (let i = 1; i < pool.length; i++) {
      const a = peekRate(pool[i], 'read');
      if (a > bestAvail) { bestAvail = a; best = pool[i]; }
    }
    return best;
  }

  // Old-API read that survives an expired JWT in the shared pool: on a 403 "invalid or expired token"
  // it quarantines that token and retries with a different one, until the pool is exhausted.
  async #articleReq(path) {
    let lastErr;
    for (let i = 0; i < 6; i++) {
      const tok = this.#pickArticleToken();
      if (!tok) break;
      try { return await this.#req(path, { token: tok }); }
      catch (e) {
        const expired = e?.status === 403 && /invalid or expired token/i.test(e?.message || '');
        if (!expired) throw e;
        quarantineArticleToken(tok);
        const left = (this.articleTokenPool || []).filter((t) => !isArticleTokenBad(t)).length;
        console.warn(`[adspy] EXPIRED old-API token belongs to buyer "${ownerOfToken(tok)}" — quarantined …${String(tok).slice(-6)} (${left} usable tokens left). Refresh this buyer's skalioToken in config.`);
        lastErr = e;
      }
    }
    const err = lastErr || new Error('no usable old-API token for ads-spy'); err.status = err.status || 403; err.tokensExhausted = true; throw err;
  }

  // Pick a token for a SHARED public read. AGGRESSIVE sharing: round-robin across own + pool tokens so
  // reads fan out evenly across ALL idle tokens from the very first request (not just once the own token
  // drains). Skip any token that's nearly out of budget; if every token is drained, fall back to the
  // most-available one. This maximises use of unused tokens every time. TOKEN_POOL=off disables pooling.
  #pickReadToken() {
    if (process.env.TOKEN_POOL === 'off' || !this.readTokenPool.length) return this.publicToken;
    const seen = new Set();
    const candidates = [];
    for (const t of [this.publicToken, ...this.readTokenPool]) { if (t && !seen.has(t)) { seen.add(t); candidates.push(t); } }
    if (!candidates.length) return this.publicToken;
    // Round-robin starting point (module-global), skipping drained tokens.
    for (let i = 0; i < candidates.length; i++) {
      const t = candidates[(_rrCounter++) % candidates.length];
      if (peekRate(t, 'publicRead') >= 1) return t;
    }
    // All drained → most-available.
    return candidates.reduce((best, t) => (peekRate(t, 'publicRead') > peekRate(best, 'publicRead') ? t : best), candidates[0]);
  }

  // True when this buyer has a usable skl_live token. Public (skl_live) is the primary path for
  // ALL data reads (presets, ad-spy preview, etc.); the old-API token is only a fallback for legacy
  // buyers without a skl_live token, plus channels-per-feed + article search.
  #hasPublic() {
    return !!this.publicToken && !this.publicToken.startsWith('PASTE_');
  }

  // "buyer=mat token=skl_live_…ab12 (users.json)" — enough to match against Skalio's token page without
  // ever logging the secret (same last-4 mask the Token Monitor uses). Pool tokens are marked as such.
  tokenHint(tok = this.publicToken) {
    const mask = tok ? `skl_live_…${String(tok).slice(-4)}` : '(none)';
    const src = tok === this.publicToken ? this.publicTokenSource : 'shared read pool';
    return `buyer=${this.buyerCode || '?'} token=${mask} (${src})`;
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
  async #req(path, { method = 'GET', body, category = 'read', token } = {}) {
    const tok = token || this.token;   // `token` override lets article search use the shared (mat) token
    await acquireRate(tok, category);
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await trackedFetch(`${BASE}${path}`, {
          method,
          headers: { accept: 'application/json, text/plain, */*', authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        }, OLD_REQ_TIMEOUT_MS);
      } catch (e) {
        // Client-side timeout/abort (no HTTP status — "This operation was aborted"). The old API gets slow
        // while many buyers preview at once; reads are idempotent, so RETRY with backoff instead of failing
        // (a failed article search was silently returning "no match" for every keyword). Writes don't retry.
        const aborted = e?.name === 'AbortError' || /abort|timed out/i.test(e?.message || '');
        if (aborted && category === 'read' && attempt < 4) { await sleep(Math.min(8000, 1500 * (attempt + 1))); continue; }
        throw e;
      }
      // Retry 429 (rate) and — for READS — transient 5xx (the article endpoint returns 500 "timed out"
      // under load). Reads are idempotent so retrying is safe; writes only retry 429.
      if ((res.status === 429 || (res.status >= 500 && category === 'read')) && attempt < 4) {
        if (res.status === 429) note429(tok, category);   // live monitoring
        const ra = Number(res.headers.get('retry-after'));
        const waitMs = (Number.isFinite(ra) && ra > 0 ? ra : Math.min(20, 2 ** attempt)) * 1000;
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

  // ---- HEALTH PINGS (for the live status bar) ----
  // Raw fetch (NOT #req) so a bad status doesn't consume the rate bucket or loop on 429 —
  // we just want up/down + latency. Old API = internal; New API = public /public/v1.
  async pingOldApi() {
    const t0 = Date.now();
    try {
      const res = await trackedFetch(`${BASE}/api/admin/auth/get-session?token=${encodeURIComponent(this.token)}`, { headers: this.headers() }, 8000);
      return { ok: res.ok, status: res.status, ms: Date.now() - t0 };
    } catch (e) { return { ok: false, error: e.message, ms: Date.now() - t0 }; }
  }

  async pingNewApi() {
    if (!this.publicToken || this.publicToken.startsWith('PASTE_')) return { ok: false, reason: 'no_token' };
    const t0 = Date.now();
    try {
      const res = await trackedFetch(`${PUBLIC_BASE}/public/v1/feeds`, { headers: { authorization: `Bearer ${this.publicToken}`, accept: 'application/json' } }, 8000);
      return { ok: res.ok, status: res.status, ms: Date.now() - t0 };
    } catch (e) { return { ok: false, error: e.message, ms: Date.now() - t0 }; }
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

  // Per-day rows for a SPECIFIC set of campaign_ids (old API, filtered → fast, no full-account scan).
  // Used by launch-performance: the public /performance/query with no filter scans the whole account
  // and times out, so we filter by campaign_id here. Chunks the id list and returns raw rows
  // [{ campaign_id, date, total_cost, total_revenue, net_profit }].
  //
  // The old perf API needs the ad_account_id + buyer filters (campaign_id alone returns nothing). Most
  // buyers have an EMPTY adAccountIds in config, so the caller passes the ad-account ids discovered from
  // the campaign-logs rows (each row carries adAccountId) — no manual per-buyer config needed. Falls back
  // to this.adAccountIds (config) when none are passed (e.g. mat). buyer comes from config (this.buyerCode).
  async getCampaignPerfByIds({ ids = [], startDate, endDate, adAccountIds } = {}) {
    const list = [...new Set(ids.map((s) => String(s)))].filter(Boolean);
    const accts = (Array.isArray(adAccountIds) && adAccountIds.length) ? [...new Set(adAccountIds.map(String))] : (this.adAccountIds || []);
    const mapRows = (data) => (data || []).map((d) => ({
      campaign_id: d.campaign_id,
      date: d.date,
      total_cost: Number(d.total_cost) || 0,
      total_revenue: Number(d.total_revenue) || 0,
      net_profit: Number(d.net_profit) || 0,
    }));
    const baseFilters = {};
    if (accts.length) baseFilters.ad_account_id = accts;
    if (this.buyerCode) baseFilters.buyer = [this.buyerCode];
    const queryBody = (extraFilters) => ({
      startDate, endDate,
      groupBy: ['date', 'campaign_id'],
      metrics: METRICS,
      filters: { ...baseFilters, ...extraFilters },   // ad_account_id (from logs) + buyer + campaign_id
      metricsFilters: [],
      levelTab: 'campaign',
      sortBy: 'date', sortDir: 'desc',
      page: 1, pageSize: 1000,
    });
    const out = [];
    for (let i = 0; i < list.length; i += 50) {
      const chunk = list.slice(i, i + 50);
      const json = await this.#req('/api/performance/dynamic-analytics/v2/query', { method: 'POST', body: queryBody({ campaign_id: chunk }), category: 'read' });
      out.push(...mapRows(json.data));
    }
    if (out.length) return out;
    // Fallback: unfiltered buyer query for the window (proven path, like getCampaigns). Caller filters
    // client-side by bare-uuid match. Logs a sample so we can confirm the real id format.
    const json = await this.#req('/api/performance/dynamic-analytics/v2/query', { method: 'POST', body: queryBody({}), category: 'read' });
    const all = mapRows(json.data);
    if (process.env.LOG_VERBOSE === 'on') console.log('[launch-perf] (client) filtered=0 → unfiltered fallback rows=' + all.length + ' sampleIds=' + JSON.stringify(all.slice(0, 5).map((r) => r.campaign_id)));
    return all;
  }

  // Per-COUNTRY performance for ONE campaign (old API, fast — can filter by campaign_id, unlike public).
  // fbId = the Facebook campaign id ("120…"). groupField selects the dimension: 'country' is the campaign's
  // TARGET setting (multi-country campaigns roll up to "MIX"); 'fb_countries' is the per-delivery-country
  // breakdown we actually want. Returns [{ country, total_cost, total_revenue, net_profit }].
  async getCampaignCountryPerf({ fbId, startDate, endDate, groupField = 'country' } = {}) {
    const filters = { campaign_id: [String(fbId)] };
    if (this.adAccountIds?.length) filters.ad_account_id = this.adAccountIds;
    if (this.buyerCode) filters.buyer = [this.buyerCode];
    const body = {
      startDate, endDate, groupBy: [groupField], metrics: METRICS,
      filters, metricsFilters: [], levelTab: 'campaign',
      sortBy: 'roi', sortDir: 'desc', page: 1, pageSize: 500,
    };
    const json = await this.#req('/api/performance/dynamic-analytics/v2/query', { method: 'POST', body, category: 'read' });
    return (json.data || []).map((d) => ({
      country: d[groupField] ?? d.country ?? d.fb_countries, total_cost: Number(d.total_cost) || 0,
      total_revenue: Number(d.total_revenue) || 0, net_profit: Number(d.net_profit) || 0,
    }));
  }

  // Per-DELIVERY-COUNTRY breakdown for ONE campaign — the dashboard's AdInsights endpoint (old API, each
  // user's own JWT). This is the ONLY source that truly splits US/CA/… (dynamic-analytics rolls them into
  // one row). fbId = FB campaign id ("120…"). NOTE: roi/ctr here are PERCENTS (31.98 = 31.98%).
  async getCampaignCountryInsights({ fbId, startDate, endDate } = {}) {
    const path = `/api/AdInsights/ad-insights?accountId=&Id=${encodeURIComponent(fbId)}&filterBy=country&daterange=${startDate},${endDate}&sort=`;
    const json = await this.#req(path, { method: 'GET', category: 'read' });
    return (json.data || []).map((d) => ({
      country: d.country,
      cost: Number(d.cost) || 0, revenue: Number(d.revenue) || 0, profit: Number(d.net_profit) || 0,
      roiPct: Number(d.roi) || 0, ctrPct: Number(d.ctr) || 0, tsRpc: Number(d.ts_rpc) || 0,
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
  // Public ads-spy GET. Same teaser/folder rows as the dashboard. Used as a fallback for buyers
  // who only have a New (public) API token (no old-api token => this.token is empty).
  async #publicAdsSpy(params, { timeoutMs = 45000 } = {}) {
    const qs = buildQuery(params);
    return this.#publicReq(`/public/v1/ads-spy/teasers?${qs}`, { method: 'GET', category: 'read', timeoutMs, shared: true });
  }

  async adSpyFacets({ date, urlCategoryIds = 1 }) {
    // PREVIEW facets run on the OLD API (fast static-facets-prefetch), via the shared pool of all buyers'
    // JWTs. Public grouped facets are only a last resort if no old-api token exists anywhere.
    if (this.#pickArticleToken()) {
      const qs = buildQuery({ date, urlCategoryIds, paginated: 1, limit: 50, offset: 0 });
      try { return await this.#articleReq(`/api/ads-spy/static-facets-prefetch?${qs}`); }
      catch (e) { if (!e.tokensExhausted || !this.#hasPublic()) throw e; /* else fall through to public */ }
    }
    const safe = async (params) => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try { return await this.#publicAdsSpy(params, { timeoutMs: 60000 }); }
        catch (e) { if (attempt === 0) { await sleep(1000); continue; } console.warn('[adSpyFacets]', e.message); return { data: [] }; }
      }
    };
    const [fp, lng] = await Promise.all([
      safe({ groupBy: 'feed_provider', date, urlCategoryIds, sortDir: 'desc', page: 1, limit: 50 }),
      safe({ groupBy: 'language', date, urlCategoryIds, sortDir: 'desc', page: 1, limit: 50 }),
    ]);
    const items = (rows, key) => (rows?.data || []).map((r) => ({ name: r[key], count: r.count })).filter((x) => x.name);
    return { feedProviders: { items: items(fp, 'feed_provider') }, languages: { items: items(lng, 'language') } };
  }

  // Grouped keyword folders (ranked). Pass groupBy:'main_keyword'.
  // feedProvider omitted = all competitors. mainKeywordContains = keyword search.
  async adSpyKeywordFolders({ date, language, feedProvider, mediaType, daysRunning, mainKeywordContains, urlCategoryIds = 1, page = 1, limit = 50 }) {
    // Cache by full query (shared public data). A throw propagates (never cached); empty isn't cached.
    const ck = `folders|${date}|${language || ''}|${feedProvider || ''}|${mediaType || ''}|${daysRunningParam(daysRunning) || ''}|${mainKeywordContains || ''}|${urlCategoryIds}|${page}|${limit}`;
    const hit = adspyCacheGet(ck);
    if (hit) return hit;
    // PREVIEW runs on the OLD API, spread across the shared pool of ALL buyers' JWTs (fast + reliable).
    // skl_live is launch-only. Public path is a last resort only if no old-api token exists anywhere.
    let data;
    const usePublic = async () => {
      const json = await this.#publicAdsSpy({
        groupBy: 'main_keyword', sortDir: 'desc', urlCategoryIds, page, limit: Math.min(50, limit),
        date, language, feedProvider, mediaType, mainKeywordContains, days_running: daysRunningParam(daysRunning),
      });
      return json.data || [];
    };
    if (this.#pickArticleToken()) {
      const qs = buildQuery({
        page, limit, sortBy: 'date', sortDir: 'desc', groupBy: 'main_keyword', urlCategoryIds,
        date, language, feedProvider, mediaType, mainKeywordContains, days_running: daysRunningParam(daysRunning),
      });
      try { const json = await this.#articleReq(`/api/ads-spy/adheart-teasers?${qs}`); data = json.data || []; }
      catch (e) { if (e.tokensExhausted && this.#hasPublic()) data = await usePublic(); else throw e; }
    } else if (this.#hasPublic()) { data = await usePublic(); }
    else { data = []; }
    adspyCacheSet(ck, data);
    return data;
  }

  // The ads inside one keyword folder.
  async adSpyKeywordAds({ keyword, date, language, feedProvider, mediaType, daysRunning, urlCategoryIds = 1, page = 1, limit = 50 }) {
    // Cache by full query incl. keyword (shared public data). Throw propagates (never cached); empty isn't cached.
    const ck = `ads|${keyword}|${date}|${language || ''}|${feedProvider || ''}|${mediaType || ''}|${daysRunningParam(daysRunning) || ''}|${urlCategoryIds}|${page}|${limit}`;
    const hit = adspyCacheGet(ck);
    if (hit) return hit;
    // PREVIEW on the OLD API via the shared JWT pool; public only as a last resort.
    let data;
    // Public has no folder cursor — filter by exact mainKeyword instead (same teaser rows).
    const usePublic = async () => {
      const json = await this.#publicAdsSpy({
        mainKeyword: keyword, sortDir: 'desc', urlCategoryIds, page, limit: Math.min(50, limit),
        date, language, feedProvider, mediaType, days_running: daysRunningParam(daysRunning),
      });
      return json.data || [];
    };
    if (this.#pickArticleToken()) {
      const qs = buildQuery({
        page, limit, sortBy: 'date', sortDir: 'desc', folderMainKeyword: keyword, skipTotal: 1, urlCategoryIds,
        date, language, feedProvider, mediaType, days_running: daysRunningParam(daysRunning),
      });
      try { const json = await this.#articleReq(`/api/ads-spy/adheart-teasers?${qs}`); data = json.data || []; }
      catch (e) { if (e.tokensExhausted && this.#hasPublic()) data = await usePublic(); else throw e; }
    } else if (this.#hasPublic()) { data = await usePublic(); }
    else { data = []; }
    adspyCacheSet(ck, data);
    return data;
  }

  // ---- LAUNCH ----
  // Available channel count per feed: { predicto, mine, frontstory, ... }
  async freeChannelsCount() {
    if (!this.token) return {};   // not exposed on the public API — UI shows 0 channels, launch still works
    const json = await this.#req('/api/rsoc/campaign/free-channels-count');
    return json.data || json || {};
  }

  async listPresets(userId, presetType = 'ai') {
    // Presets load from the OLD API — per buyer: their OWN JWT + their OWN skalioUserId (NOT pooled, or
    // you'd get another buyer's presets). The skl_live /public/v1/presets path is only a fallback for a
    // buyer with no old-API token/userId. (skl_live remains the LAUNCH token; preset IDs are the same
    // record across both APIs for the same Skalio account, so an old-API presetId still applies at launch.)
    if (this.token && userId) {
      const key = `old:${userId}:${presetType}`;
      const hit = _presetsCache.get(key);
      if (hit && Date.now() - hit.at < PRESETS_TTL_MS) return hit.data;   // fresh: no network
      try {
        const qs = buildQuery({ presetType, userId, _t: Date.now() });
        const json = await this.#req(`/api/ai-campaign/presets?${qs}`);
        const data = json.data || [];
        _presetsCache.set(key, { at: Date.now(), data });
        return data;
      } catch (e) {
        if (hit) { console.warn('[listPresets] old-api error — serving %d cached presets:', hit.data.length, e.message); return hit.data; }
        throw e;
      }
    }
    // Fallback: skl_live /public/v1/presets (no old-API token/userId). Only 'ai' presets are exposed there.
    if (presetType !== 'ai' || !this.#hasPublic()) return [];
    const key = `pub:${this.publicToken}`;
    const hit = _presetsCache.get(key);
    if (hit && Date.now() - hit.at < PRESETS_TTL_MS) return hit.data;
    try {
      const data = await this.#fetchPublicPresets();
      _presetsCache.set(key, { at: Date.now(), data });
      return data;
    } catch (e) {
      if (hit) { console.warn('[listPresets] public timeout — serving %d cached presets:', hit.data.length, e.message); return hit.data; }
      throw e;
    }
  }

  // Drop this buyer's cached presets so the NEXT listPresets fetches fresh — used on Preview so a newly
  // created MM/TZ/PRD preset is picked up immediately instead of waiting out the cache TTL.
  bustPresetsCache(userId) {
    if (userId) { _presetsCache.delete(`old:${userId}:ai`); _presetsCache.delete(`old:${userId}:ai-creative`); }
    if (this.publicToken) _presetsCache.delete(`pub:${this.publicToken}`);
  }

  // Fetch + normalize public presets, retrying once on the frequent slow-timeout (bumped to 45s).
  async #fetchPublicPresets() {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const json = await this.#publicReq('/public/v1/presets', { method: 'GET', category: 'read', timeoutMs: 45000 });
        return (json.data || [])
          .filter((p) => !p.presetType || p.presetType === 'ai')
          .map((p) => ({ id: p.id, name: p.name, feeds: p.feeds }));
      } catch (e) { lastErr = e; if (attempt === 0) await sleep(1500); }
    }
    throw lastErr;
  }

  async createAICampaign(body) {
    return this.#req('/api/ai-campaign/createAIcampaign', { method: 'POST', body, category: 'ai' });
  }

  // V1 launch via the PUBLIC API (https://www.skalio.io/public/v1/ai-campaigns) using the
  // skl_live_ token. Returns { processId, status, platform }.
  async createPublicAICampaign(body) {
    if (!this.publicToken || this.publicToken.startsWith('PASTE_')) {
      const e = new Error('No Skalio public (skl_live_) token configured — needed for V1 (public API) launches.');
      e.status = 400; throw e;
    }
    // DEBUG: a one-line summary of the exact request (always), + the FULL request body unless
    // LOG_AI_PAYLOAD=off. Pair this with the campaign-logs status updates to debug what Skalio does
    // with what we send (e.g. the resolved pixel). Tip: set dry_run via DRY_RUN=on to NOT launch.
    const sum = `feed=${JSON.stringify(body?.feed)} kw="${body?.mainKeyword || ''}" lang="${body?.language || ''}" bid=${body?.bidStrategy} budget=${body?.dailyBudget} troas=${body?.targetRoas} opt=${body?.optimization} pixelId=${body?.pixelId} cat=${body?.specialCategory || 'none'} article=${body?.article?.mode} presetId=${body?.presetId || 'none'}`;
    if (process.env.LOG_VERBOSE === 'on') {
      if (process.env.LOG_AI_PAYLOAD === 'off') console.log('[V1 ai-campaigns REQUEST] %s', sum);
      else console.log('[V1 ai-campaigns REQUEST] %s\n  BODY: %s', sum, JSON.stringify(body));
    }
    if (process.env.DRY_RUN === 'on') body = { ...body, dry_run: true };   // see Skalio's resolved payload, don't launch
    await acquireRate(this.publicToken, 'ai');
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await trackedFetch(`${PUBLIC_BASE}/public/v1/ai-campaigns`, {
          method: 'POST',
          headers: { authorization: `Bearer ${this.publicToken}`, 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }, LAUNCH_TIMEOUT_MS);
      } catch (e) {
        // Abort/timeout: the async pipeline may have ALREADY created the campaign, so NEVER retry
        // (non-idempotent) — treat exactly like a gateway timeout: submitted but unconfirmed.
        console.warn(`[V1 ai-campaigns SUBMITTED (client timeout, unconfirmed)] keyword="${body?.mainKeyword || ''}" lang="${body?.language || ''}": ${e.message}`);
        return { status: 'SUBMITTED', unconfirmed: true, httpStatus: 0, clientTimeout: true };
      }
      if (res.status === 429 && attempt < 5) {
        note429(this.publicToken, 'ai');   // live monitoring
        const ra = Number(res.headers.get('retry-after'));
        await sleep((Number.isFinite(ra) && ra > 0 ? ra : Math.min(60, 2 ** attempt)) * 1000);
        continue;
      }
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        // The ai-campaigns pipeline is async: Skalio's gateway often returns 502/504
        // (ROUTER_EXTERNAL_TARGET_ERROR) AFTER the campaign was already created on its side
        // (confirmed visible on the dashboard). Treat a gateway timeout as a SUBMITTED but
        // UNCONFIRMED success — counting it as launched keeps the keyword deduped so a retry
        // can't double-launch the campaign that DID go live. NEVER retry here (non-idempotent).
        const gatewayTimeout = res.status === 502 || res.status === 504 || /ROUTER_EXTERNAL_TARGET_ERROR/i.test(t);
        if (gatewayTimeout) {
          console.warn(`[V1 ai-campaigns SUBMITTED (gateway ${res.status}, unconfirmed)] keyword="${body?.mainKeyword || ''}" lang="${body?.language || ''}"`);
          return { status: 'SUBMITTED', unconfirmed: true, httpStatus: res.status };
        }
        // Log the FULL Skalio response so the exact validation error is visible in Render logs.
        console.error('[V1 ai-campaigns RESPONSE FAIL %s] %s\n  RESPONSE: %s', res.status, sum, t);
        const e = new Error(`Skalio V1 ai-campaigns -> ${res.status}: ${t.slice(0, 500)}${res.status === 401 ? ` [${this.tokenHint()}]` : ''}`);
        e.status = res.status; throw e;
      }
      // DEBUG: log the FULL success response (processId/status, or the dry_run resolved_payload).
      const okJson = await res.json().catch(() => ({}));
      if (process.env.LOG_VERBOSE === 'on') console.log('[V1 ai-campaigns RESPONSE OK %s] %s\n  RESPONSE: %s', res.status, sum, JSON.stringify(okJson));
      return okJson;
    }
  }

  // ---- NEW (public) API helper + relaunch operations (all use the skl_live_ token) ----
  async #publicReq(path, { method = 'POST', body, category = 'write', timeoutMs = 30000, shared = false } = {}) {
    if (!this.publicToken || this.publicToken.startsWith('PASTE_')) {
      const e = new Error('No Skalio public (skl_live_) token configured — needed for the New (public) API.');
      e.status = 400; throw e;
    }
    // SHARED reads (Ad Spy / article search = same data for everyone) borrow the idlest pool token;
    // everything else uses this buyer's own token.
    const token = (shared && category === 'read') ? this.#pickReadToken() : this.publicToken;
    // Public reads use a slightly LOWER cap than Skalio's hard 120/min/token limit (default 100), so a
    // fast bursty preview always leaves headroom under their cap — the status ping and concurrent calls
    // on the same token don't get 429'd (which is what made the New API read "down"). Still bursty/fast.
    const rateCat = category === 'read' ? 'publicRead' : category;
    await acquireRate(token, rateCat);
    for (let attempt = 0; ; attempt++) {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);   // never hang forever
      let res;
      try {
        res = await trackedFetch(`${PUBLIC_BASE}${path}`, {
          method,
          headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
          signal: ctrl.signal,   // own AbortController already bounds this; trackedFetch counts it
        }, 0, category === 'read');   // gate public READS through the global concurrency cap
      } catch (e) {
        clearTimeout(t);
        const err = new Error(e.name === 'AbortError' ? `Skalio public ${method} ${path} timed out after ${timeoutMs}ms` : `Skalio public ${method} ${path} -> ${e.message}`);
        err.status = 504; throw err;
      }
      clearTimeout(t);
      if (res.status === 429 && attempt < 5) {
        note429(token, rateCat);   // live monitoring
        const ra = Number(res.headers.get('retry-after'));
        await sleep((Number.isFinite(ra) && ra > 0 ? ra : Math.min(60, 2 ** attempt)) * 1000);
        continue;
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        const e = new Error(`Skalio public ${method} ${path} -> ${res.status}: ${txt.slice(0, 300)}${res.status === 401 ? ` [${this.tokenHint(token)}]` : ''}`);
        e.status = res.status; throw e;
      }
      return res.json().catch(() => ({}));
    }
  }

  // ---- FEED DISCOVERY ----
  // The feeds this token may publish to (static + dynamic). This is the authoritative source for a
  // feed's `feed` identifier — the launch docs say "pick from the dropdown", there is no fixed enum.
  async listFeeds() {
    const json = await this.#publicReq('/public/v1/feeds', { method: 'GET', category: 'read', timeoutMs: 30000 });
    return json.data || json.feeds || json || [];
  }
  // Valid landing domains for one feed (`domain` is required for most article-based feeds).
  async listFeedDomains(feed) {
    const json = await this.#publicReq(`/public/v1/domains?feed=${encodeURIComponent(feed)}`, { method: 'GET', category: 'read', timeoutMs: 30000 });
    return json.data || json.domains || json || [];
  }

  // Performance query (read). Returns { platform, data:[rows], pagination }.
  async queryPublicPerformance(body) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await this.#publicReq('/public/v1/performance/query', { method: 'POST', body, category: 'read', timeoutMs: 45000 }); }
      catch (e) { lastErr = e; if (attempt < 2) await sleep(2000 * (attempt + 1)); }
    }
    throw lastErr;
  }
  // Campaign / adset state (writes).
  pausePublicCampaign(id) { return this.#publicReq(`/public/v1/campaigns/${id}/pause`, { method: 'POST', body: {} }); }
  activatePublicCampaign(id) { return this.#publicReq(`/public/v1/campaigns/${id}/activate`, { method: 'POST', body: {} }); }
  activatePublicAdset(id) { return this.#publicReq(`/public/v1/adsets/${id}/activate`, { method: 'POST', body: {} }); }
  // Duplicate 1:1 into a new PAUSED campaign. body may override name/campaignDailyBudget/adset.
  // Clones ad sets + ads on Meta -> can be slow, so a generous timeout.
  duplicatePublicCampaign(id, body) { return this.#publicReq(`/public/v1/campaigns/${id}/duplicate`, { method: 'POST', body, timeoutMs: 150000 }); }
  // Clone-template: returns the campaign's data shaped as a POST /campaigns body (so we can edit
  // bid/budget and re-create it with the bid strategy set AT creation — no post-create PATCH).
  getCloneTemplate(id, timeoutMs = 45000) { return this.#publicReq(`/public/v1/campaigns/${id}/clone-template`, { method: 'GET', category: 'read', timeoutMs }); }

  // ---- AUTO OPEN ARTICLES (new public API) ----
  // Campaign creation logs (one row per launch process). status: STARTED|IN_PROGRESS|COMPLETED|FAILED.
  // Returns { platform, data:[{ campaignId, status, feed, vertical, country, mainKeyword, createdAt, ... }], pagination }.
  // Retries on the frequent slow-timeout (the public API is slow while others are launching) so a single
  // stalled page doesn't fail the whole read. Gated by the global read cap so it never overloads the API.
  async getCampaignLogs({ from, to, status, feedProvider, search, mainKeyword, expand, page = 1, pageSize = 100 } = {}) {
    // expand='request' adds originalRequestData (echo of the original ai-campaigns POST body) — used by
    // AI Expansion to re-drive a campaign with new keywords/article/creative/language.
    const qs = buildQuery({ from, to, status, feedProvider, search, mainKeyword, expand, page, pageSize, sortBy: 'createdAt', sortDir: 'desc' });
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await this.#publicReq(`/public/v1/campaign-logs?${qs}`, { method: 'GET', category: 'read', timeoutMs: 45000 }); }
      catch (e) { lastErr = e; if (attempt < 2) await sleep(2000 * (attempt + 1)); }
    }
    throw lastErr;
  }
  // OLD API: the full creation log of one launch process — the same call the Skalio dashboard's
  // "Campaign Details" makes. Its feed-campaign response carries the real ad destination
  // (link + channelId + styleId), even before the campaign has any traffic. Buyer's OWN JWT only.
  getCreationLog(processId) {
    if (!this.token) { const e = new Error('no old-API token for creation logs'); e.status = 401; return Promise.reject(e); }
    return this.#req(`/api/creationLogs/v2/campaign-creation-logs/${encodeURIComponent(processId)}`);
  }
  // List the buyer's articles (newest first). Each row carries the live landing `articleUrl`.
  // Returns { platform, data:[{ agrsaid, articleUrl, feed, vertical, status, createdAt, ... }], pagination }.
  listArticles({ from, to, status, feed, search, agrsaid, page = 1, pageSize = 100 } = {}) {
    const qs = buildQuery({ from, to, status, feed, search, agrsaid, page, pageSize, sortBy: 'createdAt', sortDir: 'desc' });
    return this.#publicReq(`/public/v1/articles?${qs}`, { method: 'GET', category: 'read', timeoutMs: 45000 });
  }
  // Create a regular campaign (used for relaunch via clone-template). Creates on Meta -> slow.
  createPublicCampaign(body) { return this.#publicReq('/public/v1/campaigns', { method: 'POST', body, timeoutMs: 150000 }); }
  // Change an ad set's bid strategy + optimization goal (e.g. lowest_cost + value_optimization).
  patchPublicAdsetBid(id, body) { return this.#publicReq(`/public/v1/adsets/${id}/bid`, { method: 'PATCH', body }); }
  patchPublicAdsetBudget(id, dailyBudget) { return this.#publicReq(`/public/v1/adsets/${id}/budget`, { method: 'PATCH', body: { dailyBudget } }); }

  // ---- MANUAL ARTICLE LOOKUP ----
  // Search the approved-article pool for a feed. `language` is the long name
  // ("English"/"Spanish"). Returns trimmed rows (no heavy articleContent body).
  // Article search = the OLD API (/api/rsoc/articles/getAll), the same call the dashboard makes (~99%
  // match; the public /articles endpoint couldn't match by keyword). Spread across the OLD-API token
  // POOL (mat/tale/ap) for ~3× throughput. Articles ONLY use this pool.
  async searchArticles({ search, feed, language = 'English', status = 'approved', limit = 10 }) {
    const token = this.#pickArticleToken();
    if (!token) return [];
    const qs = buildQuery({
      dates: '', nameSearch: '', search: (search || '').trim(), buyer: '', vertical: '', country: '',
      status, feed, offset: 0, limit, sort: '', language, requestedFromDashboard: 'all',
    });
    const json = await this.#req(`/api/rsoc/articles/getAll?${qs}`, { token });
    if (process.env.LOG_VERBOSE === 'on') {
      const r0 = (json.data || [])[0];
      console.log('[article-api] getAll?%s -> %d rows', qs, (json.data || []).length);
      if (r0) console.log('[article-api] sample row keys=%j | AGRSAID=%j mainKeyword=%j headline=%j name=%j', Object.keys(r0), r0.AGRSAID, r0.mainKeyword, r0.headline, r0.name);
    }
    return (json.data || []).map((a) => ({
      articleId: a.AGRSAID,
      headline: a.headline || a.name || '',
      mainKeyword: a.mainKeyword || '',
      feed: a.feed,
      // Live landing URL — captured at launch so Auto Open Articles can warm manual articles
      // (incl. older reused ones) without a per-campaign API lookup. Field name varies on the old API.
      articleUrl: a.articleUrl || a.article_url || a.url || a.landingUrl || '',
    }));
  }

  // ---- FILE-MANAGER UPLOAD (public API) ----
  // Download an external image (e.g. an ads-spy competitor creative) and upload it to
  // the Skalio file-manager via the PUBLIC API, returning a real file-manager file the
  // AI-creative endpoint accepts as a reference. Uses the buyer's skl_live_ public token.
  // Returns { id, URL, name, type, size }.
  async uploadReferenceImage({ url, vertical = 'general', language = 'en', filename } = {}) {
    if (!this.publicToken || this.publicToken.startsWith('PASTE_')) {
      const e = new Error('No Skalio public (skl_live_) token configured — needed to upload reference images.');
      e.status = 400; throw e;
    }
    // 1) fetch the source bytes (external URL; not rate-limited by Skalio). Bounded by timeout +
    //    size ceiling — a bare fetch() here could hang forever and leak the socket.
    const { buffer: buf, sourceType } = await fetchBoundedBuffer(url);
    const contentType = sourceType || 'image/jpeg';
    const name = filename || (url.split('?')[0].split('/').pop() || 'reference.jpg');

    return this.uploadFileFromBuffer({ buffer: buf, filename: name, contentType, vertical, language });
  }

  // Upload raw bytes to the file-manager (multipart). Works for any media type (image, audio, video) —
  // used by Video Expansion to host the TTS voiceover mp3 and, via uploadFileFromUrl, the rendered mp4.
  // Returns { id, URL, name, type, size }.
  async uploadFileFromBuffer({ buffer, filename, contentType = 'application/octet-stream', vertical = 'general', language = 'en' } = {}) {
    if (!this.publicToken || this.publicToken.startsWith('PASTE_')) {
      const e = new Error('No Skalio public (skl_live_) token configured — needed to upload files.');
      e.status = 400; throw e;
    }
    const name = filename || 'upload.bin';
    await acquireRate(this.publicToken, 'write');
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: contentType }), name);
    form.append('vertical', vertical);
    form.append('language', language);
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${PUBLIC_BASE}/public/v1/files`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.publicToken}` }, // no content-type: fetch sets the multipart boundary
        body: form,
      });
      if (res.status === 429 && attempt < 5) {
        const ra = Number(res.headers.get('retry-after'));
        await sleep((Number.isFinite(ra) && ra > 0 ? ra : Math.min(60, 2 ** attempt)) * 1000);
        continue;
      }
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        const hint = res.status === 401 ? ` [${this.tokenHint()}]` : '';
        const redir = res.redirected ? ` [redirected to ${res.url} — Authorization is dropped on cross-origin redirects]` : '';
        const e = new Error(`Skalio file upload -> ${res.status}: ${t.slice(0, 200)}${hint}${redir}`);
        e.status = res.status; throw e;
      }
      const json = await res.json();
      const f = json.file || json;
      // Skalio returns the AUTHENTICATED console URL (storage.cloud.google.com), which external services
      // (JSON2Video, Facebook) can't download — rewrite to the PUBLIC form (storage.googleapis.com), which
      // is what Skalio's own docs use for creative URLs.
      const publicUrl = String(f.URL || '').replace('https://storage.cloud.google.com/', 'https://storage.googleapis.com/');
      return { id: f.id, URL: publicUrl, name: f.name || name, type: f.type || 'other', size: Number(f.Size) || null };
    }
  }

  // Download bytes from an external URL (a JSON2Video render, an ads-spy competitor mp4) and upload
  // them to the file-manager. Bounded by timeout + size ceiling — see fetchBoundedBuffer.
  async uploadFileFromUrl({ url, filename, contentType, vertical = 'general', language = 'en', maxBytes } = {}) {
    const { buffer, sourceType } = await fetchBoundedBuffer(url, maxBytes ? { maxBytes } : {});
    const ct = contentType || sourceType || 'application/octet-stream';
    const name = filename || (url.split('?')[0].split('/').pop() || 'file.bin');
    return this.uploadFileFromBuffer({ buffer, filename: name, contentType: ct, vertical, language });
  }
}

// Facebook health = Graph API reachability (token-less). Any HTTP response < 500 means Graph
// is up (a 400 "missing token" still proves it's reachable); a network error/5xx = down.
export async function pingFacebook() {
  const t0 = Date.now();
  try {
    const res = await trackedFetch('https://graph.facebook.com/v19.0/', { method: 'GET' }, 8000);
    return { ok: res.status < 500, status: res.status, ms: Date.now() - t0 };
  } catch (e) { return { ok: false, error: e.message, ms: Date.now() - t0 }; }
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
