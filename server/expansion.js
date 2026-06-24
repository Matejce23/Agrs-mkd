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

// Normalize a performance row into a campaign card. Field names vary, so we read every likely alias and
// log the raw row once so we can lock the exact names from real data.
function normRow(r) {
  return {
    campaignId: r.campaign_id ?? r.campaignId ?? null,
    fbCampaignId: r.external_campaign_id ?? r.facebookCampaignId ?? r.fb_campaign_id ?? null,
    name: r.fb_campaign_name ?? r.campaign_name ?? r.rsoc_campaign_name ?? '',
    status: r.campaign_status ?? r.campaign_effective_status ?? '',
    createdTime: r.campaign_created_time ?? r.created_time ?? null,
    feed: r.feed_provider ?? r.rsoc_feed_name ?? r.feed ?? '',
    cost: num(r.total_cost ?? r.cost ?? r.spend),
    revenue: num(r.total_revenue ?? r.revenue),
    profit: num(r.net_profit),
    roi: num(r.roi),
    tsRpc: num(r.ts_rpc),
    ctr: num(r.ctr),
    images: r.file_urls ?? r.file_image_hashes ?? r.image_hashes ?? r.image_urls ?? null,
  };
}

const daysBetween = (fromIso, to = new Date()) => {
  const f = new Date(fromIso); if (Number.isNaN(f.getTime())) return null;
  return Math.floor((to.getTime() - f.getTime()) / 86400000);
};

// 1) Source campaigns to expand: the buyer's own campaigns, default running >= minDays and overall ROI
//    >= minRoi. We pull a wide window so "overall" reflects the campaign's whole life, then filter.
export async function listExpandableCampaigns(client, { minDays = 2, minRoi = 0.20, lookbackDays = 90 } = {}) {
  const endDate = ymd(new Date());
  const startDate = ymd(new Date(Date.now() - lookbackDays * 86400000));
  const body = {
    startDate, endDate, levelTab: 'campaign',
    groupBy: ['campaign_id', 'fb_campaign_name', 'campaign_status', 'campaign_created_time', 'feed_provider', 'external_campaign_id'],
    displayFields: ['spend', 'revenue', 'net_profit', 'roi', 'ts_rpc', 'ctr', 'file_urls', 'image_hashes'],
    sortBy: 'roi', sortDir: 'desc', page: 1, pageSize: 500,
  };
  EXP_LOG('listExpandableCampaigns window', startDate, '->', endDate, '| minDays', minDays, 'minRoi', minRoi);
  let res; try { res = await client.queryPublicPerformance(body); }
  catch (e) { EXP_LOG('listExpandableCampaigns query FAILED:', e?.message || e); return []; }
  const data = (res && res.data) || [];
  EXP_LOG('perf rows=', data.length, 'resKeys=[' + keysOf(res) + ']');
  if (data.length) { EXP_LOG('SAMPLE perf row keys=[' + keysOf(data[0]) + ']'); EXP_LOG('SAMPLE perf row FULL:', JSON.stringify(data[0]).slice(0, 1200)); }
  const all = data.map(normRow);
  const kept = all.filter((c) => {
    const d = c.createdTime ? daysBetween(c.createdTime) : minDays;   // missing created = don't exclude on age
    return (d == null || d >= minDays) && c.roi >= minRoi && c.cost > 0;
  });
  EXP_LOG(`kept ${kept.length}/${all.length} (running>=${minDays}d & roi>=${minRoi})`);
  if (kept.length) EXP_LOG('kept sample:', JSON.stringify(kept.slice(0, 3)));
  return kept;
}

// 2) Country breakdown for ONE campaign (campaign start -> today), only countries with ROI > minRoi.
//    Public perf has no campaign_id FILTER, so we group by campaign_id+country and keep our id (uuid).
export async function getCountryBreakdown(client, { campaignId, fbCampaignId, startDate, minRoi = 0.01 } = {}) {
  const endDate = ymd(new Date());
  const start = startDate || ymd(new Date(Date.now() - 90 * 86400000));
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
