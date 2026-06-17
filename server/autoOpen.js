// Auto Open Articles — gather the landing URLs to "warm" so Google loads the RSOC ad widget
// before real traffic hits a cold page.
//
// Resolution (all BATCHED — no per-campaign clone-template, which times out at scale):
//   1) MANUAL store — articleUrls captured at launch (rulesStore.warmArticles).
//   2) ARTICLES list for the date range — every article you own created in range, with its live
//      articleUrl. This is the day's fresh launches (one article per launched campaign).
//   3) PERFORMANCE report — campaign rows carry the RSOC landing link (rsoc_link / article_link).
//      This covers campaigns that reuse an OLDER article (relaunches) which won't be in (2).
//
// Everything paces through the client's per-token rate limiter. A 160-campaign day resolves in a
// handful of paginated reads instead of 160 slow clone-template calls.

import { getWarmArticles } from './rulesStore.js';

const MAX_ARTICLE_PAGES = 200;   // safety ceiling (200 × 100 = 20k articles)
const MAX_PERF_PAGES = 80;       // safety ceiling (80 × 200 = 16k campaign rows)
const PERF_PAGE_SIZE = 200;

// The RSOC landing link can come back under a few field names depending on feed — take the first.
const pickPerfUrl = (r) => r.rsoc_link || r.article_link || r.rsoc_article_link || r.rsoc_redirect_link || r.rsoc_url || '';

// All article landing URLs created in [from,to] (paginated). One article per launched campaign.
async function collectArticleUrls(client, { from, to }, log) {
  const urls = [];
  for (let page = 1; page <= MAX_ARTICLE_PAGES; page++) {
    let json;
    try { json = await client.listArticles({ from, to, status: 'approved', page, pageSize: 100 }); }
    catch (e) { log(`listArticles FAIL page=${page} status=${e.status} ${String(e.message).slice(0, 120)}`); break; }
    const rows = (json && json.data) || [];
    for (const a of rows) if (a.articleUrl) urls.push(a.articleUrl);
    const total = json?.pagination?.total;
    if (rows.length < 100 || (Number.isFinite(total) && page * 100 >= total)) break;
  }
  return urls;
}

// campaign_id -> landing url, from the performance report grouped by campaign + RSOC link fields.
// Covers campaigns whose article is OLDER than the date window (reused/relaunched), as long as the
// campaign has any delivery in range. Batched + paginated.
async function fetchPerfLinks(client, { from, to }, log) {
  const map = new Map();
  for (let page = 1; page <= MAX_PERF_PAGES; page++) {
    let json;
    try {
      json = await client.queryPublicPerformance({
        startDate: from, endDate: to,
        groupBy: ['campaign_id', 'rsoc_link', 'article_link'],
        sortBy: 'spend', sortDir: 'desc', page, pageSize: PERF_PAGE_SIZE,
      });
    } catch (e) { log(`performance/query FAIL page=${page} status=${e.status} ${String(e.message).slice(0, 140)}`); break; }
    const rows = (json && json.data) || [];
    if (page === 1 && rows[0]) log(`perf sample keys=${Object.keys(rows[0]).join(',')}`);
    for (const r of rows) { const id = r.campaign_id; const url = pickPerfUrl(r); if (id && url) map.set(String(id), url); }
    const total = json?.pagination?.total ?? json?.meta?.pagination?.total;
    if (rows.length < PERF_PAGE_SIZE || (Number.isFinite(total) && page * PERF_PAGE_SIZE >= total)) break;
  }
  return map;
}

// Count of COMPLETED campaign-log rows in range — informational (shown in the UI). Paginated.
async function countCompleted(client, { from, to }, log) {
  let n = 0;
  for (let page = 1; page <= 60; page++) {
    let json;
    try { json = await client.getCampaignLogs({ from, to, status: 'COMPLETED', page, pageSize: 100 }); }
    catch (e) { log(`campaign-logs FAIL page=${page} ${String(e.message).slice(0, 100)}`); break; }
    const rows = (json && json.data) || [];
    n += rows.length;
    const total = json?.pagination?.total;
    if (rows.length < 100 || (Number.isFinite(total) && n >= total)) break;
  }
  return n;
}

/**
 * Collect the article landing URLs to warm for [from,to].
 * @returns { urls: string[], counts: {...} }
 */
export async function gatherWarmUrls(client, username, { from, to } = {}) {
  const log = (...a) => { if (process.env.AUTO_OPEN_DEBUG !== 'off') console.log('[auto-open]', ...a); };
  const urls = new Set();
  const counts = { manual: 0, articles: 0, perf: 0, completed: 0, total: 0 };
  log(`gather user=${username} from=${from} to=${to}`);

  // 1) Manual store (captured at launch — covers anything the API sources miss).
  const manual = getWarmArticles(username, { from, to });
  for (const m of manual) if (m.articleUrl && !urls.has(m.articleUrl)) { urls.add(m.articleUrl); counts.manual++; }
  log(`manual store entries = ${manual.length}`);

  // 2) Every article created in range = the day's fresh launches' landing pages.
  const articleUrls = await collectArticleUrls(client, { from, to }, log);
  for (const u of articleUrls) if (!urls.has(u)) { urls.add(u); counts.articles++; }
  log(`article urls in range = ${articleUrls.length}`);

  // 3) Performance links — older reused articles (relaunches) with delivery in range.
  let perf = new Map();
  try { perf = await fetchPerfLinks(client, { from, to }, log); } catch (e) { log(`perf error ${e.message}`); }
  for (const u of perf.values()) if (u && !urls.has(u)) { urls.add(u); counts.perf++; }
  log(`perf links = ${perf.size}`);

  // Informational: how many campaigns completed in range (not used for resolution).
  try { counts.completed = await countCompleted(client, { from, to }, log); } catch { /* */ }

  counts.total = urls.size;
  log(`done: ${JSON.stringify(counts)}`);
  return { urls: [...urls], counts };
}
