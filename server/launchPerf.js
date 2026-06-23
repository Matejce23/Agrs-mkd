// On-demand performance for ONE launch-history entry. The launch wrote a unique tag (agrslnch-…) into
// every campaign's note, so we find that launch's campaigns via campaign-logs `search=<tag>` (precise,
// timeout-proof — never relies on the ai-campaigns response). Then we pull performance for exactly those
// campaign_ids and aggregate into Total / per-feed / per-day / per-feed-per-day.
//
// Reads are PACED (sequential + a delay between calls) so a "Get Data" click never competes with launches.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const PERF_DELAY_MS = Number(process.env.PERF_READ_DELAY_MS) || 700;

const feedCode = (label) => {
  const f = String(label || '').toLowerCase();
  if (f.includes('mine')) return 'mine';
  if (f.includes('tarzo')) return 'tarzo';
  if (f.includes('predicto')) return 'predicto';
  return f || 'other';
};
const zero = () => ({ cost: 0, revenue: 0, profit: 0 });
const add = (o, c, r, p) => { o.cost += c; o.revenue += r; o.profit += p; };

const DBG = (...a) => console.log('[launch-perf]', ...a);
const keysOf = (o) => (o && typeof o === 'object') ? Object.keys(o) : [];

export async function getLaunchPerformance(client, { launchTags = [], date } = {}) {
  const start = ymd(date ? new Date(date) : new Date(Date.now() - 30 * 86400000));
  const end = ymd(new Date());
  DBG('=== getLaunchPerformance START ===');
  DBG('buyerCode:', client?.buyerCode, '| publicToken?', !!client?.publicToken);
  DBG('input launchTags:', JSON.stringify(launchTags), '| date:', date);
  DBG('computed window  start:', start, '| end:', end);

  // 1) Resolve the launch's campaigns by tag (campaign-logs search). Paced, paginated.
  const campToFeed = new Map();   // campaignId -> feed code
  for (const tag of launchTags) {
    if (!tag) { DBG('skip empty tag'); continue; }
    DBG(`--- campaign-logs search for tag="${tag}" ---`);
    for (let page = 1; page <= 20; page++) {
      let res;
      try { res = await client.getCampaignLogs({ search: tag, from: start, to: end, page, pageSize: 100 }); }
      catch (e) { DBG(`  campaign-logs page ${page} THREW:`, e?.message || e); break; }
      const rows = (res && res.data) || [];
      const total = res?.pagination?.total ?? rows.length;
      DBG(`  page ${page}: rows=${rows.length} pagination.total=${res?.pagination?.total} resKeys=[${keysOf(res)}]`);
      if (rows.length) {
        const s = rows[0];
        DBG(`  sample row keys=[${keysOf(s)}]`);
        DBG(`  sample campaignId=${s.campaignId} facebookCampaignId=${s.facebookCampaignId} feed=${JSON.stringify(s.feed)} status=${s.status} name=${JSON.stringify(s.campaignName)}`);
      }
      for (const r of rows) { if (r.campaignId) campToFeed.set(String(r.campaignId), feedCode(r.feed)); }
      if (!rows.length || page * 100 >= total) break;
      await sleep(PERF_DELAY_MS);
    }
    await sleep(PERF_DELAY_MS);
  }
  const ids = new Set(campToFeed.keys());
  DBG(`campToFeed size=${ids.size}`);
  DBG('campToFeed sample:', JSON.stringify([...campToFeed.entries()].slice(0, 8)));
  if (!ids.size) {
    DBG('!! ids.size===0 → returning found:0 (tag search matched no campaign-logs rows)');
    return { found: 0, total: zero(), perFeed: {}, perDay: [], start, end, fetchedAt: new Date().toISOString() };
  }

  // 2) Performance grouped by date+campaign_id, narrowed to campaigns CREATED in the window, then kept
  //    only for our campaign_ids. Paced, paginated.
  const rowsAll = [];
  let perfSeen = 0, perfMatched = 0;
  for (let page = 1; page <= 100; page++) {
    let res;
    try {
      // NO filters — the token already scopes to this buyer, and we keep only our campaign_ids below.
      // (An explicit buyer/created_time filter returned zero rows → every campaign showed $0.)
      res = await client.queryPublicPerformance({
        startDate: start, endDate: end, levelTab: 'campaign',
        groupBy: ['date', 'campaign_id'],
        displayFields: ['spend', 'revenue', 'net_profit', 'roi'],
        sortBy: 'roi', sortDir: 'desc', page, pageSize: 200,
      });
    } catch (e) { DBG(`performance page ${page} THREW:`, e?.message || e); break; }
    const data = (res && res.data) || [];
    const total = res?.meta?.pagination?.total ?? res?.pagination?.total ?? data.length;
    perfSeen += data.length;
    DBG(`--- performance page ${page}: data=${data.length} total=${total} resKeys=[${keysOf(res)}] metaKeys=[${keysOf(res?.meta)}]`);
    if (data.length) {
      const s = data[0];
      DBG(`  perf sample row keys=[${keysOf(s)}]`);
      DBG(`  perf sample campaign_id=${s.campaign_id} date=${s.date} total_cost=${s.total_cost} cost=${s.cost} spend=${s.spend} total_revenue=${s.total_revenue} revenue=${s.revenue} net_profit=${s.net_profit} roi=${s.roi}`);
      DBG(`  perf sample FULL:`, JSON.stringify(s));
    }
    let matchedThisPage = 0;
    for (const r of data) { if (ids.has(String(r.campaign_id))) { rowsAll.push(r); matchedThisPage++; } }
    perfMatched += matchedThisPage;
    DBG(`  matched this page=${matchedThisPage} (cumulative matched=${perfMatched} / seen=${perfSeen})`);
    if (!data.length || page * 200 >= total) break;
    await sleep(PERF_DELAY_MS);
  }
  DBG(`performance done: rowsAll=${rowsAll.length} (matched ${perfMatched} of ${perfSeen} seen) against ${ids.size} ids`);

  // 3) Aggregate. ROI is recomputed per bucket (profit/cost) in the UI — we only carry cost/rev/profit.
  const total = zero();
  const perFeed = {};                  // feed -> {cost,revenue,profit}
  const perDayMap = new Map();         // date -> { date, total:{...}, feeds:{ feed:{...} } }
  for (const r of rowsAll) {
    const feed = campToFeed.get(String(r.campaign_id)) || 'other';
    const cost = num(r.total_cost ?? r.cost ?? r.spend);
    const rev = num(r.total_revenue ?? r.revenue);
    const profit = num(r.net_profit);
    const d = r.date || end;
    add(total, cost, rev, profit);
    (perFeed[feed] ||= zero()); add(perFeed[feed], cost, rev, profit);
    if (!perDayMap.has(d)) perDayMap.set(d, { date: d, total: zero(), feeds: {} });
    const day = perDayMap.get(d);
    add(day.total, cost, rev, profit);
    (day.feeds[feed] ||= zero()); add(day.feeds[feed], cost, rev, profit);
  }
  const perDay = [...perDayMap.values()].sort((a, b) => (a.date < b.date ? 1 : -1));   // newest day first
  DBG('AGG total:', JSON.stringify(total));
  DBG('AGG perFeed:', JSON.stringify(perFeed));
  DBG('AGG perDay days=', perDay.length);
  DBG('=== getLaunchPerformance END (found=' + ids.size + ') ===');
  return { found: ids.size, total, perFeed, perDay, start, end, fetchedAt: new Date().toISOString() };
}
