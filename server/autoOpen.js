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

import { getWarmArticles } from './rulesStore.js';

const CLONE_POOL = Math.max(1, Number(process.env.AUTO_OPEN_CLONE_CONCURRENCY) || 4);
const MAX_LOG_PAGES = 60;
const MAX_ARTICLE_PAGES = 200;
const MAX_PERF_PAGES = 80;
const PERF_PAGE_SIZE = 200;

const pickPerfUrl = (r) => r.rsoc_link || r.article_link || r.rsoc_article_link || r.rsoc_redirect_link || r.rsoc_url || '';
const agrsaidOf = (tpl) => (tpl && (tpl.agrsaid || (tpl.data && tpl.data.agrsaid))) || '';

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
  }
  return out;
}

// campaign_id -> landing url, from the performance report grouped by campaign + RSOC link fields.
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
  const counts = { completed: 0, perf: 0, template: 0, unresolved: 0, total: 0 };
  log(`gather user=${username} from=${from} to=${to}`);

  let completed = [];
  try { completed = await fetchCompletedCampaigns(client, { from, to }, log); }
  catch (e) { const err = new Error(`campaign-logs failed: ${e.message}`); err.status = e.status || 502; throw err; }
  counts.completed = completed.length;
  log(`completed campaigns = ${completed.length}`);
  if (!completed.length) { counts.total = 0; log(`done: ${JSON.stringify(counts)}`); return { urls: [], counts }; }

  // 1) Resolve via the performance report (batched).
  const perf = await fetchPerfLinks(client, { from, to }, log);
  log(`perf links = ${perf.size}`);
  const needFallback = [];
  for (const c of completed) {
    const id = c.facebookCampaignId || c.campaignId;
    const url = id ? perf.get(String(id)) : '';
    if (url) { if (!urls.has(url)) counts.perf++; urls.add(url); }
    else needFallback.push(c);
  }

  // 2) clone-template fallback ONLY for the campaigns performance didn't cover (zero delivery yet).
  if (needFallback.length) {
    log(`clone-template fallback for ${needFallback.length} campaign(s)`);
    const articleMap = await buildArticleMap(client, { from, to }, log);
    const storeMap = new Map();
    for (const m of getWarmArticles(username, { from, to })) if (m.agrsaid && m.articleUrl) storeMap.set(m.agrsaid, m.articleUrl);
    await pooled(needFallback, CLONE_POOL, async (c) => {
      const fbId = c.facebookCampaignId;   // clone-template needs the fb id ("120…")
      if (!fbId) { counts.unresolved++; return; }
      let tpl;
      try { tpl = await client.getCloneTemplate(fbId); }
      catch (e) { counts.unresolved++; log(`clone-template FAIL cid=${fbId} status=${e.status}`); return; }
      const agrsaid = agrsaidOf(tpl);
      const url = agrsaid ? (articleMap.get(agrsaid) || storeMap.get(agrsaid)) : '';
      if (url) { if (!urls.has(url)) counts.template++; urls.add(url); }
      else counts.unresolved++;
    });
  }

  counts.total = urls.size;
  log(`done: ${JSON.stringify(counts)}`);
  return { urls: [...urls], counts };
}
