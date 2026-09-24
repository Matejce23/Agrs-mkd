// Auto Open Articles — gather the landing URLs to "warm" so Google loads the RSOC ad widget
// before real traffic hits a cold page.
//
// STRICTLY gated to the campaigns campaign-logs returns (the buyer's launches), nothing else.
// For each COMPLETED campaign we resolve its landing URL via, in order:
//   1) PERFORMANCE report (batched) — campaign_id -> rsoc_link/article_link. Covers any campaign
//      with delivery in range (incl. older reused articles). One paginated call for all of them.
//   2) clone-template fallback — only for campaigns the performance report didn't cover (freshly
//      launched, zero delivery yet). Low concurrency so it never 504-storms; uses the fb campaign id.
//      agrsaid -> articleUrl via a date-ranged /articles map, with the manual store as a fallback.
//
// This never warms an article that isn't tied to a completed campaign.
//
// WHAT GETS OPENED: the campaign's EXACT final link on its launched domain — e.g.
//   https://www.all-you-search.com/<article>?channel=40000&st=bluen&as=l
// Source 1 (performance `rsoc_link`) IS that link, channel included — but only once there's traffic.
// Source 2 (old-API creation log, the dashboard's "Campaign Details" call) has link + channelId + styleId
// from launch, so no-traffic Mine campaigns get the exact link too. Both count as `perf` (exact).
// Source 3 (clone-template) is the last resort and can only rebuild it WITHOUT the channel (`noChannel`).
//
// DOMAIN SWAP is OFF (buyer decision, Sep 2026). It used to re-host every URL onto a DIFFERENT domain in
// the same feed. Set AUTO_OPEN_DOMAIN_SWAP=on to bring that behaviour back.

import { getWarmArticles } from './rulesStore.js';
import { DOMAINS_BY_FEED } from './launchConfig.js';
import { filterOwnCampaigns } from './buyerFilter.js';

// Flatten the per-feed landing domains → [{ feed, domain }], LONGEST-first so path-carrying domains
// (e.g. "www.atv.com/dcg") match before any bare-host domain would.
const KNOWN_DOMAINS = Object.entries(DOMAINS_BY_FEED)
  .flatMap(([feed, list]) => (list || []).map((domain) => ({ feed, domain })))
  .sort((a, b) => b.domain.length - a.domain.length);

const stripScheme = (u) => String(u || '').replace(/^https?:\/\//i, '');
// Which feed a landing URL belongs to, by its domain ('' if unknown).
const feedOfUrl = (u) => {
  const bare = stripScheme(u);
  const m = KNOWN_DOMAINS.find(({ domain }) => bare.startsWith(domain) && ['', '/', '?', '#'].includes(bare.charAt(domain.length)));
  return m ? m.feed : '';
};
const schemeOf = (u) => (/^http:\/\//i.test(String(u || '')) ? 'http://' : 'https://');

// Re-host a resolved landing URL onto a random DIFFERENT domain in the SAME feed. Identifies the feed by
// matching the URL's host(+path prefix) against the known domain lists (so it handles path-based domains
// and never guesses URL structure). Returns the URL unchanged if the domain isn't recognised or the feed
// has no alternate. Cached per original URL so a shared article maps to one consistent alternate per run.
function swapDomain(url, cache, log) {
  if (cache.has(url)) return cache.get(url);
  let out = url;
  const bare = stripScheme(url);
  const match = KNOWN_DOMAINS.find(({ domain }) => {
    if (!bare.startsWith(domain)) return false;
    const next = bare.charAt(domain.length);   // boundary: exact host, or a path/query/hash follows
    return next === '' || next === '/' || next === '?' || next === '#';
  });
  if (match) {
    const alts = (DOMAINS_BY_FEED[match.feed] || []).filter((d) => d !== match.domain);
    if (alts.length) {
      const alt = alts[Math.floor(Math.random() * alts.length)];
      out = schemeOf(url) + alt + bare.slice(match.domain.length);
    } else if (log) { log(`swap skip (no alternate in feed=${match.feed}) ${url}`); }
  } else if (log) { log(`swap skip (unrecognised domain) ${url}`); }
  cache.set(url, out);
  return out;
}

const CLONE_POOL = Math.max(1, Number(process.env.AUTO_OPEN_CLONE_CONCURRENCY) || 2);   // low: clone-template 504s under contention
const CLONE_TIMEOUT_MS = Number(process.env.AUTO_OPEN_CLONE_TIMEOUT_MS) || 120000;       // give the slow endpoint room to respond
const MAX_LOG_PAGES = 60;
const MAX_ARTICLE_PAGES = 200;
const MAX_PERF_PAGES = 80;
const PERF_PAGE_SIZE = 200;
const PAGE_DELAY_MS = Number(process.env.AUTO_OPEN_PAGE_DELAY_MS) || 400;   // gentle pacing between log/perf pages so it never overloads the API mid-launch

const pickPerfUrl = (r) => r.rsoc_link || r.article_link || r.rsoc_article_link || r.rsoc_redirect_link || r.rsoc_url || '';
const TZ = process.env.BOT_TIMEZONE || 'Europe/Skopje';
const todayYmd = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

// clone-template returns the domain markdown-wrapped: "[www.x.com](https://www.x.com)" -> "www.x.com".
const bareDomain = (d) => { const m = /^\[([^\]]+)\]\(/.exec(String(d || '')); return (m ? m[1] : String(d || '')).replace(/^https?:\/\//i, '').replace(/\/+$/, ''); };
const AS_CODE = { low: 'l', medium: 'm', high: 'h', l: 'l', m: 'm', h: 'h' };

// No traffic yet → rebuild the final link as far as the data allows: the article on the campaign's
// LAUNCHED domain (the article lookup can return it on another domain of the same feed), plus Mine's
// st (article style) and as (ads category) from the campaign template. The channel can't be added.
function toFinalLink(url, tpl = {}) {
  let out = String(url || '');
  if (!out) return out;
  const launched = bareDomain(tpl.domain);
  const bare = stripScheme(out);
  const match = KNOWN_DOMAINS.find(({ domain }) => {
    if (!bare.startsWith(domain)) return false;
    const next = bare.charAt(domain.length);
    return next === '' || next === '/' || next === '?' || next === '#';
  });
  if (launched && match && match.domain !== launched) out = schemeOf(out) + launched + bare.slice(match.domain.length);
  if (String(tpl.feed || '').toLowerCase() === 'mine') {
    try {
      const u = new URL(out);
      if (tpl.articleStyle && !u.searchParams.has('st')) u.searchParams.set('st', tpl.articleStyle);
      const as = AS_CODE[String(tpl.adsCategory || '').toLowerCase()];
      if (as && !u.searchParams.has('as')) u.searchParams.set('as', as);
      out = u.toString();
    } catch { /* not a parseable URL — leave it */ }
  }
  return out;
}
// Creation log (old API, same call as the dashboard's "Campaign Details") -> the ad's real destination.
// The feed-campaign response holds { link, channelId, styleId }; the final link the ad runs is
//   <link>?channel=<channelId>&st=<styleId>&as=<adsCategory>
// Only built for Mine (that's the verified format). Other feeds return [] and fall through.
const isMineFc = (fc, details) => /mine/i.test(fc.feedType || fc.feedProvider || '') || /^mm-/i.test(fc.feedName || '') || String(details?.feed || '').toLowerCase() === 'mine';
export function finalLinksFromCreationLog(json) {
  if (!json || typeof json !== 'object') return [];
  const logs = Array.isArray(json.logs) ? json.logs : [];
  let adsCat = json.originalRequestData?.adsCategory || json.campaign_info?.additional_data?.adsCategory || '';
  const fcs = [];
  for (const l of logs) {
    const d = l && l.details; if (!d) continue;
    adsCat = adsCat || d.feed_campaign_request?.adsCategory || d.feed_data?.adsCategory || '';
    if (d.complete_feed_campaign_response) fcs.push([d.complete_feed_campaign_response, d]);
    for (const r of d.complete_results || []) if (r && r.feedCampaign) fcs.push([r.feedCampaign, d]);
  }
  const out = new Set();
  for (const [fc, d] of fcs) {
    if (!fc.link || !fc.channelId || !isMineFc(fc, d)) continue;
    try {
      const u = new URL(/^https?:\/\//i.test(fc.link) ? fc.link : `https://${fc.link}`);
      if (!u.searchParams.has('channel')) u.searchParams.set('channel', String(fc.channelId));
      if (fc.styleId && !u.searchParams.has('st')) u.searchParams.set('st', String(fc.styleId));
      const as = AS_CODE[String(adsCat).toLowerCase()];
      if (as && !u.searchParams.has('as')) u.searchParams.set('as', as);
      out.add(u.toString());
    } catch { /* unparseable link — skip */ }
  }
  return [...out];
}
const LOG_POOL = Math.max(1, Number(process.env.AUTO_OPEN_LOG_CONCURRENCY) || 3);

const agrsaidOf = (tpl) => (tpl && (tpl.agrsaid || (tpl.data && tpl.data.agrsaid))) || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// clone-template with a couple of retries — the endpoint 504s/timeouts under load (GET = safe to retry).
async function cloneTemplate(client, id) {
  for (let attempt = 0; ; attempt++) {
    try { return await client.getCloneTemplate(id, CLONE_TIMEOUT_MS); }
    catch (e) {
      const retriable = e.status === 429 || (e.status >= 500 && e.status < 600);
      if (retriable && attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
      throw e;
    }
  }
}

// agrsaid -> articleUrl: date-ranged map (fresh) -> manual store -> direct /articles?search=<agrsaid>
// (covers OLDER reused articles not in the date window). Cached so shared agrsaids resolve once.
// Returns { url, why }. `why` names the step that failed, so an unresolved campaign in the log says
// WHICH of these it was instead of a bare "no article":
//   not_visible — the public API has no row for this AGRSAID. GET /public/v1/articles is documented as
//                 "the articles you own — scoped to your buyers", so a REUSED article (expansion,
//                 relaunch, duplicate, manual-article launch) that another buyer created is invisible
//                 to this token. That is the usual case.
//   no_url      — the article was found but carries no articleUrl yet (e.g. still processing).
//   error       — the lookup itself failed.
async function resolveUrl(client, agrsaid, articleMap, storeMap, cache, log, tpl = {}) {
  if (!agrsaid) return { url: '', why: 'no_agrsaid' };
  if (articleMap.has(agrsaid)) return { url: articleMap.get(agrsaid), why: 'ok' };
  if (storeMap.has(agrsaid)) return { url: storeMap.get(agrsaid), why: 'ok' };
  // Cache the in-flight PROMISE so concurrent campaigns that share an agrsaid only search once.
  if (cache.has(agrsaid)) return cache.get(agrsaid);
  const p = (async () => {
    // EXACT match only. The old code also accepted "the single row the search returned", which warms
    // an UNRELATED article whenever a search happens to come back with one wrong hit.
    const pick = (rows) => (rows || []).find((a) => a && a.agrsaid === agrsaid) || null;
    let found = null; let errored = false;
    try {
      // 1) documented exact lookup, then 2) free-text search (which also covers AGRSAID).
      found = pick((await client.listArticles({ agrsaid, pageSize: 10 }))?.data);
      if (!found) found = pick((await client.listArticles({ search: agrsaid, pageSize: 10 }))?.data);
    } catch (e) { errored = true; log(`articles lookup FAIL agrsaid=${agrsaid} ${String(e.message).slice(0, 80)}`); }
    if (found && found.articleUrl) return { url: found.articleUrl, why: 'ok' };

    // 3) Shared library. The OLD-API article search spans ALL buyers' approved articles (it's the search
    //    the launch screen uses), so it can see a reused article this buyer doesn't own. Search by the
    //    article's own title inside its feed and accept only an EXACT AGRSAID match.
    const title = tpl.articleTitle || tpl.articleName || '';
    if (title && tpl.feed && typeof client.searchArticles === 'function') {
      try {
        const lang = String(tpl.language || 'English').split(' - ')[0].trim() || 'English';
        const rows = await client.searchArticles({ search: title, feed: tpl.feed, language: lang, limit: 10 });
        const hit = (rows || []).find((a) => a && a.articleId === agrsaid);
        if (hit && hit.articleUrl) return { url: hit.articleUrl, why: 'ok_shared' };
        if (hit) return { url: '', why: 'no_url' };
      } catch (e) { log(`shared-library lookup FAIL agrsaid=${agrsaid} ${String(e.message).slice(0, 80)}`); }
    }
    return { url: '', why: found ? 'no_url' : (errored ? 'error' : 'not_visible') };
  })();
  cache.set(agrsaid, p);
  return p;
}

async function pooled(list, size, fn) {
  let cursor = 0;
  const worker = async () => { while (cursor < list.length) { const i = cursor++; await fn(list[i], i); } };
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, worker));
}

// All COMPLETED campaign-log rows in [from,to] (paginated). The authoritative campaign list.
async function fetchCompletedCampaigns(client, { from, to }, log) {
  const out = [];
  for (let page = 1; page <= MAX_LOG_PAGES; page++) {
    let json;
    try { json = await client.getCampaignLogs({ from, to, status: 'COMPLETED', page, pageSize: 100 }); }
    catch (e) { if (page === 1) throw e; break; }
    const rows = (json && json.data) || [];
    out.push(...rows);
    const total = json?.pagination?.total;
    if (rows.length < 100 || (Number.isFinite(total) && out.length >= total)) break;
    await sleep(PAGE_DELAY_MS);   // gentle pacing so it never overloads the API while others launch
  }
  return out;
}

// campaign_id -> landing url, from the performance report grouped by campaign + RSOC link fields.
// Window runs from the launch date through TODAY: campaigns are usually scheduled for the next day, so
// on their launch day they have no traffic and no row — reading only [from,to] missed almost all of them.
// Indexed by BOTH ids (FB campaign_id and Skalio external_campaign_id) so either campaign-log id matches.
// Value: { url, exact } — exact = came from rsoc_link, the real final link with its channel.
async function fetchPerfLinks(client, { from, to }, log) {
  const map = new Map();
  const endDate = [to, todayYmd()].filter(Boolean).sort().pop();
  const put = (key, val) => { if (!key) return; const k = String(key); const cur = map.get(k); if (!cur || (!cur.exact && val.exact)) map.set(k, val); };
  for (let page = 1; page <= MAX_PERF_PAGES; page++) {
    let json;
    try {
      json = await client.queryPublicPerformance({
        startDate: from, endDate,
        groupBy: ['campaign_id', 'external_campaign_id', 'rsoc_link', 'article_link'],
        sortBy: 'spend', sortDir: 'desc', page, pageSize: PERF_PAGE_SIZE,
      });
    } catch (e) { log(`performance/query FAIL page=${page} status=${e.status} ${String(e.message).slice(0, 140)}`); break; }
    const rows = (json && json.data) || [];
    if (page === 1 && rows[0]) log(`perf sample keys=${Object.keys(rows[0]).join(',')}`);
    for (const r of rows) {
      const url = pickPerfUrl(r); if (!url) continue;
      // Exact only if it really carries the channel — Skalio sometimes reports a bare rsoc_link, which
      // must still go through the creation-log lookup to get ?channel=…&st=…&as=….
      // (Mine only — other feeds use their own link format and keep the report's link as-is.)
      const val = { url, exact: !!r.rsoc_link && (/[?&]channel=/.test(r.rsoc_link) || feedOfUrl(r.rsoc_link) !== 'mine') };
      put(r.campaign_id, val); put(r.external_campaign_id, val);
    }
    const total = json?.pagination?.total ?? json?.meta?.pagination?.total;
    if (rows.length < PERF_PAGE_SIZE || (Number.isFinite(total) && page * PERF_PAGE_SIZE >= total)) break;
    await sleep(PAGE_DELAY_MS);   // gentle pacing
  }
  return map;
}

// agrsaid -> articleUrl for articles in [from,to] (paginated) — for the clone-template fallback.
async function buildArticleMap(client, { from, to }, log) {
  const map = new Map();
  for (let page = 1; page <= MAX_ARTICLE_PAGES; page++) {
    let json;
    try { json = await client.listArticles({ from, to, page, pageSize: 100 }); }
    catch (e) { log(`listArticles FAIL page=${page} ${String(e.message).slice(0, 120)}`); break; }
    const rows = (json && json.data) || [];
    for (const a of rows) if (a.agrsaid && a.articleUrl) map.set(a.agrsaid, a.articleUrl);
    const total = json?.pagination?.total;
    if (rows.length < 100 || (Number.isFinite(total) && page * 100 >= total)) break;
  }
  return map;
}

/**
 * Collect the article landing URLs to warm — only for the campaigns campaign-logs returns.
 * @returns { urls: string[], counts: {...} }
 */
export async function gatherWarmUrls(client, username, { from, to } = {}) {
  const log = (...a) => { if (process.env.AUTO_OPEN_DEBUG !== 'off') console.log('[auto-open]', ...a); };
  const urls = new Set();
  // perf = exact final link (with channel) · template = rebuilt, no channel (no traffic yet)
  const counts = { completed: 0, perf: 0, fromLogs: 0, template: 0, noChannel: 0, shared: 0, unresolved: 0, swapped: 0, total: 0 };
  const reasons = {};   // why each unresolved campaign failed (see resolveUrl)
  log(`gather user=${username} from=${from} to=${to}`);

  let completed = [];
  try { completed = await fetchCompletedCampaigns(client, { from, to }, log); }
  catch (e) { const err = new Error(`campaign-logs failed: ${e.message}`); err.status = e.status || 502; throw err; }
  // All-access tokens return every buyer's logs → keep only this buyer's own (by the fb-<code> name tag).
  const beforeOwn = completed.length;
  completed = filterOwnCampaigns(completed, client.buyerCode, (r) => r.campaignName);
  if (completed.length !== beforeOwn) log(`buyer filter (${client.buyerCode}): ${completed.length}/${beforeOwn} own`);
  counts.completed = completed.length;
  log(`completed campaigns = ${completed.length}`);
  if (!completed.length) { counts.total = 0; log(`done: ${JSON.stringify(counts)}`); return { urls: [], counts }; }

  // 1) Resolve via the performance report (batched).
  const perf = await fetchPerfLinks(client, { from, to }, log);
  log(`perf links = ${perf.size}`);
  const needFallback = [];
  for (const c of completed) {
    const hit = perf.get(String(c.campaignId)) || perf.get(String(c.facebookCampaignId)) || null;
    if (hit && hit.exact) { if (!urls.has(hit.url)) counts.perf++; urls.add(hit.url); }
    else needFallback.push(c);   // no traffic yet (or only a bare article_link) -> rebuild from the template
  }
  log(`exact final links from performance = ${counts.perf}; ${needFallback.length} without traffic`);

  // 2) Creation log (old API, buyer's own JWT) — the exact ad destination for campaigns with no traffic
  //    yet. Anything it can't resolve (no JWT, non-Mine feed, missing process) drops to step 3.
  if (needFallback.length && typeof client.getCreationLog === 'function' && client.token) {
    const rest = [];
    let failed = 0;
    await pooled(needFallback, LOG_POOL, async (c) => {
      const pid = c.processId || c.process_id || c.campaignId;
      if (!pid) { rest.push(c); return; }
      let links = [];
      try { links = finalLinksFromCreationLog(await client.getCreationLog(pid)); }
      catch (e) { failed++; if (failed <= 3) log(`creation-log FAIL pid=${pid} status=${e.status} ${String(e.message).slice(0, 100)}`); }
      if (!links.length) { rest.push(c); return; }
      for (const u of links) { if (!urls.has(u)) { counts.perf++; counts.fromLogs++; } urls.add(u); }
    });
    log(`exact final links from creation logs = ${counts.fromLogs}; ${rest.length} left (${failed} failed)`);
    needFallback.length = 0; needFallback.push(...rest);
  }

  // 3) clone-template fallback ONLY for what neither source covered (no channel available).
  if (needFallback.length) {
    log(`clone-template fallback for ${needFallback.length} campaign(s)`);
    const articleMap = await buildArticleMap(client, { from, to }, log);
    const storeMap = new Map();
    for (const m of getWarmArticles(username, { from, to })) if (m.agrsaid && m.articleUrl) storeMap.set(m.agrsaid, m.articleUrl);
    const urlCache = new Map();   // agrsaid -> url (shared agrsaids resolve once)
    await pooled(needFallback, CLONE_POOL, async (c) => {
      const fbId = c.facebookCampaignId;   // clone-template needs the fb id ("120…")
      if (!fbId) { counts.unresolved++; return; }
      let tpl;
      try { tpl = await cloneTemplate(client, fbId); }
      catch (e) { counts.unresolved++; log(`clone-template FAIL cid=${fbId} status=${e.status}`); return; }
      const agrsaid = agrsaidOf(tpl);
      const { url: articleUrl, why } = await resolveUrl(client, agrsaid, articleMap, storeMap, urlCache, log, tpl);
      const url = toFinalLink(articleUrl, tpl);
      if (url) {
        if (!urls.has(url)) { counts.template++; counts.noChannel++; if (why === 'ok_shared') counts.shared++; }
        urls.add(url);
      } else {
        counts.unresolved++;
        reasons[why] = (reasons[why] || 0) + 1;
        log(`no article [${why}] agrsaid=${agrsaid} cid=${fbId}`);
      }
    });
    if (Object.keys(reasons).length) log(`unresolved by reason: ${JSON.stringify(reasons)}`);
  }

  // DOMAIN SWAP — off by default; the exact final link is opened as-is.
  let finalUrls = [...urls];
  if (process.env.AUTO_OPEN_DOMAIN_SWAP === 'on') {
    const swapCache = new Map();
    const swapped = new Set();
    for (const u of urls) { const s = swapDomain(u, swapCache, log); if (s !== u) counts.swapped++; swapped.add(s); }
    finalUrls = [...swapped];
  }

  counts.total = finalUrls.length;
  log(`done: ${JSON.stringify(counts)}`);
  return { urls: finalUrls, counts };
}
