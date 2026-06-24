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
    // feed_provider is an OBJECT {icon,name,value} — extract the string (rendering the object blanks React).
    const fp = latest.feed_provider;
    const feed = (fp && typeof fp === 'object') ? (fp.value || fp.name || '') : (fp || '');
    out.push({
      // In public perf: campaign_id = the FB campaign id ("120…", what clone-template needs); external = uuid.
      fbId: id, uuid: latest.external_campaign_id ?? null,
      name: latest.fb_campaign_name || '(unnamed)', status: latest.campaign_status || '',
      feed, daysRunning,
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

// 2) Country breakdown for ONE campaign via the OLD API (each user's own token — fast, and it can filter
//    by campaign_id, which public perf can't). fbId = the FB campaign id ("120…"). Only ROI >= minRoi.
export async function getCountryBreakdown(client, { fbId, startDate, lookbackDays = 14, minRoi = 0.01 } = {}) {
  const endDate = ymd(new Date());
  const start = startDate || ymd(new Date(Date.now() - (Math.max(1, lookbackDays) - 1) * 86400000));
  EXP_LOG('getCountryBreakdown fbId=', fbId, 'window', start, '->', endDate);
  // 'country' rolls multi-country campaigns into "MIX"; 'fb_countries' is the per-delivery-country split
  // we want. Try fb_countries first; fall back to country. Log both so we can confirm the right one.
  const realCountries = (rs) => rs.filter((r) => /^[A-Z]{2}$/.test(String(r.country || ''))).length;
  let rows = [];
  for (const groupField of ['fb_countries', 'country']) {
    try {
      const rs = await client.getCampaignCountryPerf({ fbId, startDate: start, endDate, groupField });
      EXP_LOG(`breakdown groupBy=${groupField} rows=${rs.length} sample=`, JSON.stringify(rs.slice(0, 6)));
      if (realCountries(rs) >= 1) { rows = rs; break; }   // got real 2-letter countries → use this dimension
      if (!rows.length) rows = rs;                        // keep as fallback (e.g. MIX) if nothing better
    } catch (e) { EXP_LOG(`breakdown groupBy=${groupField} FAILED:`, e?.message || e); }
  }
  const out = rows.map((r) => { const cost = num(r.total_cost), profit = num(r.net_profit); return { country: r.country, cost, revenue: num(r.total_revenue), profit, roi: cost > 0 ? profit / cost : 0 }; })
    .filter((c) => c.country && c.roi >= minRoi)
    .sort((a, b) => b.roi - a.roi);
  EXP_LOG(`breakdown kept ${out.length} countries roi>=${minRoi}:`, JSON.stringify(out.slice(0, 14)));
  return out;
}

// 3) PROBE — logs the clone-template body (it's fast and contains EVERYTHING we need to re-drive a
//    campaign for any expansion: feed, country, language, keywords, article, creative image URLs,
//    platforms, placements, pixel, budget, bid). No campaign-logs call (that endpoint times out).
export async function probeCampaign(client, { fbId, uuid, name } = {}) {
  EXP_LOG('=== PROBE fbId=', fbId, 'uuid=', uuid, 'name=', JSON.stringify(name), '===');
  try {
    const tpl = await client.getCloneTemplate(fbId);
    EXP_LOG(`clone-template(${fbId}) OK keys=[${keysOf(tpl)}]`);
    EXP_LOG('  platforms=', JSON.stringify(tpl?.platforms), 'placements=', JSON.stringify(tpl?.placements));
    EXP_LOG('  country=', JSON.stringify(tpl?.country), 'language=', JSON.stringify(tpl?.language), 'feed=', JSON.stringify(tpl?.feed), 'vertical=', JSON.stringify(tpl?.vertical));
    EXP_LOG('  keywords=', JSON.stringify(tpl?.keywords), 'mainKeyword=', JSON.stringify(tpl?.mainKeyword));
    EXP_LOG('  creatives count=', Array.isArray(tpl?.creatives) ? tpl.creatives.length : 0, '| creative keys=[' + keysOf(tpl?.creative) + ']');
    EXP_LOG('  FULL clone-template:', JSON.stringify(tpl).slice(0, 3000));
  } catch (e) { EXP_LOG(`clone-template(${fbId}) FAILED status=${e?.status} msg=${e?.message}`); }
  EXP_LOG('=== PROBE END ===');
}
