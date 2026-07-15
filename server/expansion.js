// AI Expansion (mat/tale only, in test). Phase 1 = the source-campaign list + country breakdown + a
// per-campaign PROBE that logs everything we need to confirm the API shapes for Phase 2 (clone-template,
// originalRequestData via campaign-logs ?expand=request, image URLs, and the id spaces in play).
//
// Logging is intentionally verbose and ALWAYS on for this module: it's restricted to mat/tale and only
// fires when they use the Expansion screen, so it can't spam normal traffic. Set EXPANSION_DEBUG=off to
// silence if ever needed.

import { filterOwnCampaigns } from './buyerFilter.js';

const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
const keysOf = (o) => (o && typeof o === 'object') ? Object.keys(o) : [];
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const EXP_LOG = (...a) => { if (process.env.EXPANSION_DEBUG !== 'off') console.log('[expansion]', ...a); };

// 1) Source campaigns to expand. Mirrors the PROVEN relaunch list query (short window + per-day rows
//    aggregated client-side) so it doesn't time out on heavy accounts. Returns ROI as a RATIO (profit/
//    cost), running days from the `days_running` field. NO image enrichment here (file_urls is a heavy
//    post-query enrichment that helped blow the 45s timeout) — images come in a follow-up step.
export async function listExpandableCampaigns(client, { minDays = 2, minRoi = 0.20, minCost = 0, lookbackDays = 7 } = {}) {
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
  const kept = out.filter((c) => c.daysRunning >= minDays && c.roi >= minRoi && c.cost >= minCost).sort((a, b) => b.profit - a.profit);
  EXP_LOG(`kept ${kept.length}/${out.length} (running>=${minDays}d & roi>=${minRoi} & cost>=${minCost})`);
  const own = filterOwnCampaigns(kept, client.buyerCode);   // all-access tokens see every buyer → keep only own
  if (own.length !== kept.length) EXP_LOG(`buyer filter (${client.buyerCode}): ${own.length}/${kept.length} own`);
  if (own.length) EXP_LOG('kept sample:', JSON.stringify(own.slice(0, 4)));
  return own;
}

// 2) Country breakdown for ONE campaign via the OLD API (each user's own token — fast, and it can filter
//    by campaign_id, which public perf can't). fbId = the FB campaign id ("120…"). Only ROI >= minRoi.
export async function getCountryBreakdown(client, { fbId, startDate, lookbackDays = 14, minRoi = 0.01 } = {}) {
  const endDate = ymd(new Date());
  // AdInsights drops revenue/ROI over long ranges (returns cost-only rows), so CLAMP to at most ~14 days
  // back regardless of what the caller passed.
  const maxBack = ymd(new Date(Date.now() - (Math.max(1, lookbackDays) - 1) * 86400000));
  const start = (startDate && startDate > maxBack) ? startDate : maxBack;
  EXP_LOG('getCountryBreakdown (AdInsights) fbId=', fbId, 'window', start, '->', endDate);
  let rows; try { rows = await client.getCampaignCountryInsights({ fbId, startDate: start, endDate }); }
  catch (e) { EXP_LOG('AdInsights breakdown FAILED:', e?.message || e); return { countries: [], pending: false }; }
  EXP_LOG('AdInsights rows=', rows.length, 'sample=', JSON.stringify(rows.slice(0, 8)));
  // roi/ctr come back as PERCENTS → convert to ratios for the UI. Keep real 2-letter countries that spent.
  const mapped = rows.map((r) => ({ country: r.country, cost: r.cost, revenue: r.revenue, profit: r.profit, roi: (Number(r.roiPct) || 0) / 100 }))
    .filter((c) => /^[A-Z]{2}$/.test(String(c.country || '').trim()) && c.cost > 0);
  const real = mapped.filter((c) => c.roi >= minRoi).sort((a, b) => b.roi - a.roi);
  if (real.length) { EXP_LOG(`breakdown kept ${real.length} countries (cost>0 & roi>=${minRoi})`); return { countries: real, pending: false }; }
  // No ROI≥floor but cost IS present → Skalio hasn't attributed RSOC revenue yet (data lag). Return the
  // countries by cost so the user still sees the spread, flagged pending.
  const costOnly = mapped.slice().sort((a, b) => b.cost - a.cost);
  EXP_LOG(`breakdown: no country cleared roi>=${minRoi}; returning ${costOnly.length} by cost (revenue pending=${costOnly.length > 0})`);
  return { countries: costOnly, pending: costOnly.length > 0 };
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
