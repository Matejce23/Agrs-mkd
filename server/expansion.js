// AI Expansion (mat/tale only, in test). Phase 1 = the source-campaign list + country breakdown + a
// per-campaign PROBE that logs everything we need to confirm the API shapes for Phase 2 (clone-template,
// originalRequestData via campaign-logs ?expand=request, image URLs, and the id spaces in play).
//
// Logging is intentionally verbose and ALWAYS on for this module: it's restricted to mat/tale and only
// fires when they use the Expansion screen, so it can't spam normal traffic. Set EXPANSION_DEBUG=off to
// silence if ever needed.

const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const keysOf = (o) => (o && typeof o === 'object') ? Object.keys(o) : [];
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const EXP_LOG = (...a) => { if (process.env.EXPANSION_DEBUG !== 'off') console.log('[expansion]', ...a); };

// 1) Source campaigns to expand. Mirrors the PROVEN relaunch list query (short window + per-day rows
//    aggregated client-side) so it doesn't time out on heavy accounts. Returns ROI as a RATIO (profit/
//    cost), running days from the `days_running` field. NO image enrichment here (file_urls is a heavy
//    post-query enrichment that helped blow the 45s timeout) — images come in a follow-up step.
export async function listExpandableCampaigns(client, { minDays = 2, minRoi = 0.20, lookbackDays = 7 } = {}) {
  const endDate = ymd(new Date());
  const startDate = ymd(new Date(Date.now() - (Math.max(1, lookbackDays) - 1) * 86400000));
  EXP_LOG('listExpandableCampaigns window', startDate, '->', endDate, '| minDays', minDays, 'minRoi', minRoi);
  // Paginate per-day campaign rows (date adds the only real cardinality; the other dims are 1:1 per campaign).
  let rows = [], page = 1, total = Infinity;
  while (rows.length < total && page <= 60) {
    let res;
    try {
      res = await client.queryPublicPerformance({
        startDate, endDate,
        groupBy: ['date', 'campaign_id', 'external_campaign_id', 'fb_campaign_name', 'campaign_status', 'feed_provider'],
        sortBy: 'roi', sortDir: 'desc', page, pageSize: 200,
      });
    } catch (e) { EXP_LOG(`perf page ${page} FAILED:`, e?.message || e); break; }
    const data = (res && res.data) || [];
    if (page === 1) { EXP_LOG('perf page1 rows=', data.length, 'resKeys=[' + keysOf(res) + ']'); if (data[0]) { EXP_LOG('SAMPLE row keys=[' + keysOf(data[0]) + ']'); EXP_LOG('SAMPLE row FULL:', JSON.stringify(data[0]).slice(0, 1400)); } }
    rows = rows.concat(data);
    total = res?.meta?.pagination?.total ?? rows.length;
    if (!data.length) break;
    page += 1;
  }
  EXP_LOG('perf total rows fetched=', rows.length);

  // Aggregate per campaign.
  const byCamp = new Map();
  for (const r of rows) { const id = r.campaign_id; if (!id) continue; if (!byCamp.has(id)) byCamp.set(id, []); byCamp.get(id).push(r); }
  const out = [];
  for (const [id, list] of byCamp) {
    const rs = list.slice().sort((a, b) => (a.date < b.date ? 1 : -1));   // newest first
    const latest = rs[0];
    const daysRunning = Math.max(0, ...rs.map((r) => num(r.days_running)));
    let cost = 0, revenue = 0, profit = 0, clicks = 0, impressions = 0, tsRev = 0;
    for (const r of rs) {
      cost += num(r.total_cost); revenue += num(r.total_revenue); profit += num(r.net_profit);
      clicks += num(r.total_clicks); impressions += num(r.total_impressions);
      tsRev += num(r.ts_rpc) * num(r.total_clicks);
    }
    if (cost <= 0) continue;
    const roi = profit / cost;   // ratio (0.20 = 20%)
    out.push({
      campaignId: id, fbCampaignId: latest.external_campaign_id ?? null,
      name: latest.fb_campaign_name || '(unnamed)', status: latest.campaign_status || '',
      feed: latest.feed_provider || '', daysRunning,
      cost, revenue, profit, roi,
      ctr: impressions > 0 ? clicks / impressions : 0,
      tsRpc: clicks > 0 ? tsRev / clicks : 0,
      images: null,   // filled by a follow-up image fetch (kept out of the heavy list query)
    });
  }
  const kept = out.filter((c) => c.daysRunning >= minDays && c.roi >= minRoi).sort((a, b) => b.profit - a.profit);
  EXP_LOG(`kept ${kept.length}/${out.length} (running>=${minDays}d & roi>=${minRoi})`);
  if (kept.length) EXP_LOG('kept sample:', JSON.stringify(kept.slice(0, 4)));
  return kept;
}

// 2) Country breakdown for ONE campaign (campaign start -> today), only countries with ROI > minRoi.
//    Public perf has no campaign_id FILTER, so we group by campaign_id+country and keep our id (uuid).
export async function getCountryBreakdown(client, { campaignId, fbCampaignId, startDate, lookbackDays = 14, minRoi = 0.01 } = {}) {
  const endDate = ymd(new Date());
  const start = startDate || ymd(new Date(Date.now() - (Math.max(1, lookbackDays) - 1) * 86400000));
  const ids = new Set([campaignId, fbCampaignId].filter(Boolean).map(String));
  const body = {
    startDate: start, endDate, levelTab: 'campaign',
    groupBy: ['campaign_id', 'country'],
    displayFields: ['spend', 'revenue', 'net_profit', 'roi'],
    sortBy: 'roi', sortDir: 'desc', page: 1, pageSize: 500,
  };
  EXP_LOG('getCountryBreakdown for', JSON.stringify([...ids]), 'window', start, '->', endDate);
  let res; try { res = await client.queryPublicPerformance(body); }
  catch (e) { EXP_LOG('breakdown query FAILED:', e?.message || e); return []; }
  const data = (res && res.data) || [];
  EXP_LOG('breakdown rows total=', data.length);
  if (data.length) EXP_LOG('breakdown SAMPLE row:', JSON.stringify(data[0]).slice(0, 600));
  const mine = data.filter((r) => ids.has(String(r.campaign_id ?? r.campaignId)));
  EXP_LOG('breakdown rows matching our campaign=', mine.length);
  const out = mine.map((r) => ({ country: r.country, cost: num(r.total_cost ?? r.cost), revenue: num(r.total_revenue ?? r.revenue), profit: num(r.net_profit), roi: num(r.roi) }))
    .filter((c) => c.country && c.roi >= minRoi)
    .sort((a, b) => b.roi - a.roi);
  EXP_LOG(`breakdown kept ${out.length} countries with roi>=${minRoi}:`, JSON.stringify(out.slice(0, 12)));
  return out;
}

// 3) PROBE — the Phase-2 reconnaissance. For a campaign, log: the clone-template body shape (so we know
//    how to flip platform/placements/country/creative), and originalRequestData from campaign-logs
//    ?expand=request (so we know whether we can re-drive the AI flow), plus the id formats in play.
export async function probeCampaign(client, { campaignId, fbCampaignId, name } = {}) {
  EXP_LOG('=== PROBE campaignId=', campaignId, 'fbCampaignId=', fbCampaignId, 'name=', JSON.stringify(name), '===');

  // a) clone-template (needs the FB id "120…"; try fb first, then the uuid).
  for (const id of [fbCampaignId, campaignId].filter(Boolean)) {
    try {
      const tpl = await client.getCloneTemplate(id);
      EXP_LOG(`clone-template(${id}) OK keys=[${keysOf(tpl)}]`);
      EXP_LOG('  platforms=', JSON.stringify(tpl?.platforms), 'placements=', JSON.stringify(tpl?.placements));
      EXP_LOG('  country=', JSON.stringify(tpl?.country), 'language=', JSON.stringify(tpl?.language), 'feed=', JSON.stringify(tpl?.feed));
      EXP_LOG('  mainKeyword=', JSON.stringify(tpl?.mainKeyword), 'vertical=', JSON.stringify(tpl?.vertical), 'presetId=', JSON.stringify(tpl?.presetId));
      EXP_LOG('  article keys=[' + keysOf(tpl?.article) + '] creative keys=[' + keysOf(tpl?.creative) + ']');
      EXP_LOG('  FULL clone-template:', JSON.stringify(tpl).slice(0, 2500));
      break;
    } catch (e) { EXP_LOG(`clone-template(${id}) FAILED status=${e?.status} msg=${e?.message}`); }
  }

  // b) originalRequestData via campaign-logs ?expand=request — search by name if we have it.
  try {
    const res = await client.getCampaignLogs({ search: name || undefined, expand: 'request', page: 1, pageSize: 20 });
    const rows = (res && res.data) || [];
    EXP_LOG(`campaign-logs(expand=request) rows=${rows.length}`);
    const match = rows.find((r) => String(r.campaignId) === String(campaignId) || String(r.facebookCampaignId) === String(fbCampaignId)) || rows[0];
    if (match) {
      EXP_LOG('  matched row keys=[' + keysOf(match) + ']');
      EXP_LOG('  campaignId=', match.campaignId, 'facebookCampaignId=', match.facebookCampaignId, 'feed=', JSON.stringify(match.feed));
      EXP_LOG('  has originalRequestData?', !!match.originalRequestData, '| keys=[' + keysOf(match.originalRequestData) + ']');
      if (match.originalRequestData) EXP_LOG('  FULL originalRequestData:', JSON.stringify(match.originalRequestData).slice(0, 2500));
    }
  } catch (e) { EXP_LOG('campaign-logs(expand=request) FAILED:', e?.message || e); }

  EXP_LOG('=== PROBE END ===');
}
