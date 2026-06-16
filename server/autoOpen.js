// Auto Open Articles — gather the landing URLs to "warm" so Google loads the RSOC ad widget
// before real traffic hits a cold page.
//
// Two sources, unioned + deduped by URL:
//   1) MANUAL articles captured at launch (rulesStore.warmArticles) — covers older reused
//      articles that a today-only /articles pull would miss.
//   2) AI (and any) campaigns that COMPLETED in the date range — resolved via:
//        campaign-logs (status=COMPLETED) -> clone-template (agrsaid) -> articleUrl
//      where articleUrl comes from a date-ranged /articles map (AI + today-manual) with the
//      manual store as a fallback (old reused articles, by agrsaid).
//
// All reads go through the client's per-token rate limiter, so a 200-campaign day just paces
// itself out over ~1-2 min in the background.

import { getWarmArticles } from './rulesStore.js';

const CLONE_POOL = Math.max(1, Number(process.env.AUTO_OPEN_CLONE_CONCURRENCY) || 8);
const MAX_LOG_PAGES = 60;       // safety ceiling (60 × 100 = 6000 campaigns/day)
const MAX_ARTICLE_PAGES = 120;  // safety ceiling for the articles map

const agrsaidOf = (tpl) => (tpl && (tpl.agrsaid || (tpl.data && tpl.data.agrsaid))) || '';

// Run an async fn over a list with bounded concurrency.
async function pooled(list, size, fn) {
  let cursor = 0;
  const worker = async () => { while (cursor < list.length) { const i = cursor++; await fn(list[i], i); } };
  await Promise.all(Array.from({ length: Math.min(size, list.length) }, worker));
}

// All COMPLETED campaign-log rows in [from,to] (paginated).
async function fetchCompletedCampaigns(client, { from, to }) {
  const out = [];
  for (let page = 1; page <= MAX_LOG_PAGES; page++) {
    let json;
    try { json = await client.getCampaignLogs({ from, to, status: 'COMPLETED', page, pageSize: 100 }); }
    catch (e) { if (page === 1) throw e; break; }   // surface a first-page failure; tolerate later pages
    const rows = (json && json.data) || [];
    out.push(...rows);
    const total = json?.pagination?.total;
    if (rows.length < 100 || (Number.isFinite(total) && out.length >= total)) break;
  }
  return out;
}

// agrsaid -> articleUrl for every article in [from,to] (paginated). Covers AI + today-created manual.
async function buildArticleMap(client, { from, to }) {
  const map = new Map();
  for (let page = 1; page <= MAX_ARTICLE_PAGES; page++) {
    let json;
    try { json = await client.listArticles({ from, to, page, pageSize: 100 }); }
    catch { break; }
    const rows = (json && json.data) || [];
    for (const a of rows) if (a.agrsaid && a.articleUrl) map.set(a.agrsaid, a.articleUrl);
    const total = json?.pagination?.total;
    if (rows.length < 100 || (Number.isFinite(total) && (page * 100) >= total)) break;
  }
  return map;
}

/**
 * Collect the article landing URLs to warm.
 * @param client    SkalioClient (public token)
 * @param username  buyer username (for the manual store)
 * @param range     { from, to } YYYY-MM-DD inclusive
 * @returns { urls: string[], counts: {...} }
 */
export async function gatherWarmUrls(client, username, { from, to } = {}) {
  const urls = new Set();
  const counts = { manual: 0, ai: 0, completed: 0, resolved: 0, unresolved: 0, total: 0 };

  // 1) Manual articles captured at launch.
  const manual = getWarmArticles(username, { from, to });
  for (const m of manual) {
    if (!m.articleUrl) continue;
    if (!urls.has(m.articleUrl)) counts.manual++;
    urls.add(m.articleUrl);
  }

  // 2) Completed campaigns -> resolve landing URL.
  let logs = [];
  try { logs = await fetchCompletedCampaigns(client, { from, to }); }
  catch (e) { const err = new Error(`campaign-logs failed: ${e.message}`); err.status = e.status || 502; throw err; }
  counts.completed = logs.length;

  if (logs.length) {
    const [articleMap] = await Promise.all([buildArticleMap(client, { from, to })]);
    const storeMap = new Map();   // agrsaid -> url, for OLD reused manual articles not in the date window
    for (const m of manual) if (m.agrsaid && m.articleUrl) storeMap.set(m.agrsaid, m.articleUrl);

    await pooled(logs, CLONE_POOL, async (c) => {
      const cid = c.campaignId;
      if (!cid) { counts.unresolved++; return; }
      let agrsaid = '';
      try { agrsaid = agrsaidOf(await client.getCloneTemplate(cid)); }
      catch { counts.unresolved++; return; }
      if (!agrsaid) { counts.unresolved++; return; }
      const url = articleMap.get(agrsaid) || storeMap.get(agrsaid);
      if (url) {
        counts.resolved++;
        if (!urls.has(url)) counts.ai++;
        urls.add(url);
      } else {
        counts.unresolved++;
      }
    });
  }

  counts.total = urls.size;
  return { urls: [...urls], counts };
}
