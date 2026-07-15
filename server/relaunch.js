// AI Relaunch — find green Target-ROAS campaigns and relaunch them as $1 / lowest-cost +
// value-optimization campaigns. ALL operations use the New (public) API (skl_live_ token).
//
// List query: the EXACT date-grain shape proven to work (groupBy date+campaign_id+name+status,
// sortBy roi). Per-day rows are aggregated per campaign for the header; the last 7 days are kept
// for the breakdown. (A no-date aggregated query under-returned, so we stick with this.)
//
// Relaunch uses clone-template (NOT /duplicate): GET the campaign as a POST /campaigns body, flip
// bid to lowest_cost + value + $1, then POST /campaigns so the bid is set AT creation. (/duplicate
// can't change bid strategy, forcing a PATCH on an ad set Facebook hasn't finished creating yet.)

import { filterOwnCampaigns } from './buyerFilter.js';

const DAY = 86400000;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

export function isTroas(bid) { return /min_roas/i.test(String(bid || '')); }

async function retry(fn, delays = [8000, 15000]) {
  let last;
  for (let i = 0; i <= delays.length; i++) {
    try { return await fn(); }
    catch (e) { last = e; if (i < delays.length) await sleep(delays[i]); }
  }
  throw last;
}

// Daily budget across the row's ad sets — API returns cents -> dollars.
function sumBudget(r) { return (Array.isArray(r.budget) ? r.budget : []).reduce((s, b) => s + num(b.budget), 0) / 100; }
function dayMetrics(r) {
  return {
    budget: sumBudget(r), cost: num(r.total_cost), revenue: num(r.total_revenue),
    profit: num(r.net_profit), roi: num(r.roi), ctr: num(r.ctr), tsRpc: num(r.ts_rpc),
  };
}

// Proven working query shape (date grain, sortBy roi). Defaults give every field we need.
export function perfQuery(startDate, endDate, page = 1) {
  return {
    startDate, endDate,
    groupBy: ['date', 'campaign_id', 'fb_campaign_name', 'campaign_status'],
    sortBy: 'roi', sortDir: 'desc', page, pageSize: 200,
  };
}

async function fetchAllRows(client, startDate, endDate) {
  let all = [], page = 1, total = Infinity;
  // Green campaigns sort to the top (roi desc), so even if we cap, we keep them.
  while (all.length < total && page <= 100) {
    const res = await client.queryPublicPerformance(perfQuery(startDate, endDate, page));
    const data = (res && res.data) || [];
    all = all.concat(data);
    total = res?.meta?.pagination?.total ?? all.length;
    if (!data.length) break;
    page += 1;
  }
  return all;
}

/**
 * Campaigns with ROI >= 2% over the last `lookbackDays`, ANY bid strategy, ANY days-running, ANY status
 * (so permanently-off winners still show up for relaunch). The 2% ROI floor is the ONLY filter.
 * Aggregates per-day rows per campaign; keeps last 7 days of data for the mini chart.
 */
export async function listGreenCampaigns(client, { lookbackDays = 30, now = Date.now() } = {}) {
  const endDate = ymd(new Date(now));
  const startDate = ymd(new Date(now - (Math.max(1, lookbackDays) - 1) * DAY));
  const rows = await fetchAllRows(client, startDate, endDate);

  const byCamp = new Map();
  for (const r of rows) { const id = r.campaign_id; if (!id) continue; if (!byCamp.has(id)) byCamp.set(id, []); byCamp.get(id).push(r); }

  const out = [];
  for (const [id, list] of byCamp) {
    const rs = list.slice().sort((a, b) => (a.date < b.date ? 1 : -1));   // newest first
    const latest = rs[0];
    const bidStrategy = latest.bid_strategy?.[0]?.bidStrategy || '';   // kept for display; NOT filtered on
    const daysRunning = Math.max(0, ...rs.map((r) => num(r.days_running)));

    let cost = 0, revenue = 0, profit = 0, clicks = 0, impressions = 0, tsRev = 0;
    for (const r of rs) {
      cost += num(r.total_cost); revenue += num(r.total_revenue); profit += num(r.net_profit);
      clicks += num(r.total_clicks); impressions += num(r.total_impressions);
      tsRev += num(r.ts_rpc) * num(r.total_clicks);
    }
    if (cost <= 0) continue;                                             // need spend to compute ROI
    const roi = (profit / cost) * 100;
    if (roi < 2) continue;                                              // ONLY filter: ROI >= 2%

    out.push({
      campaignId: id, name: latest.fb_campaign_name || '(unnamed)', status: latest.campaign_status || '',
      bidStrategy, daysRunning,
      budget: sumBudget(latest), cost, revenue, profit, roi,
      ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
      tsRpc: clicks > 0 ? tsRev / clicks : 0,
      days: rs.map((r) => ({ date: r.date, ...dayMetrics(r) })).slice(0, 7),
    });
  }
  out.sort((a, b) => b.profit - a.profit);
  return filterOwnCampaigns(out, client.buyerCode);   // all-access tokens see every buyer → keep only own
}

/**
 * Relaunch one campaign via clone-template: recreate it 1:1 (same article + creative) as a $1
 * lowest-cost + value-optimization campaign, then activate it.
 * @param action { campaignId, name, disable }  disable=true also pauses the original.
 *                name = the new campaign's name/note (e.g. original name + " - relaunch").
 */
export async function relaunchCampaign(client, action, opts = {}) {
  const activate = opts.activate !== false;
  const { campaignId, disable, name } = action;

  if (disable) await client.pausePublicCampaign(campaignId);

  // clone-template is the slow endpoint (frequent 45s timeouts) — retry it before giving up.
  const tpl = await retry(() => client.getCloneTemplate(campaignId), [5000, 12000]);

  // VIDEO campaigns: clone-template is shaped as a POST /campaigns body, whose creative is IMAGE-ONLY
  // ({image,headline,primaryText}), so a video campaign comes back with an empty creative.image and
  // POST /campaigns rejects it ("Missing required creative.image"). Relaunch these via /duplicate, which
  // clones the REAL Meta ad (video included) — set $1 budget there. (Duplicate can't change bid strategy,
  // so a video relaunch keeps the source campaign's own strategy.)
  const hasImage = !!(tpl?.creative && String(tpl.creative.image || '').trim());
  if (!hasImage) {
    console.log(`[relaunch] campaign ${campaignId} has no creative.image → treating as VIDEO, relaunching via /duplicate`);
    const dupBody = { campaignDailyBudget: 1 };
    if (name) dupBody.name = name;
    if (opts.startTime) dupBody.adset = { schedule: opts.startTime };
    const dup = await client.duplicatePublicCampaign(campaignId, dupBody);
    const newCampaignId = dup?.campaignId || dup?.id || dup?.data?.campaignId || dup?.newCampaignId || null;
    if (activate && newCampaignId) await retry(() => client.activatePublicCampaign(newCampaignId));
    else if (!newCampaignId) console.warn(`[relaunch] duplicate of ${campaignId} returned no new id: ${JSON.stringify(dup).slice(0, 200)}`);
    return { newCampaignId, newCampaignName: name || tpl.campaignName || '', activated: activate && !!newCampaignId, via: 'duplicate-video' };
  }

  // Flip ONLY bid strategy + budget; everything else (article/creative/geo/pixel/page/account)
  // carries over from the template. NOTE: keep targetRoas — some feeds (e.g. mine) require it
  // present even when bidStrategy is lowest_cost (it's just ignored by that strategy). And
  // clone-template returns adsCategory:null, which mine also requires -> default it.
  const body = { ...tpl, dailyBudget: 1, bidStrategy: 'lowest_cost', optimization: 'value', bidAmount: 0 };
  if (body.targetRoas == null || body.targetRoas === '') body.targetRoas = num(tpl.targetRoas) || 0.7;
  if (!body.adsCategory) body.adsCategory = 'low';
  // Dynamic feeds (e.g. tarzo) require mainKeyword; clone-template returns it null -> use the first
  // related keyword (article-based feeds derive it from agrsaid, so leaving it null is fine there).
  if (!body.mainKeyword) body.mainKeyword = (Array.isArray(tpl.keywords) ? tpl.keywords.find(Boolean) : null) || undefined;
  if (name) body.campaignName = name;
  // Optional schedule: ISO instant (e.g. "2026-06-15T10:00:00.000Z"). Omitted => launches now.
  if (opts.startTime) body.startTime = opts.startTime;

  const created = await client.createPublicCampaign(body);
  const newCampaignId = created.campaignId || created.id || null;

  if (activate && newCampaignId) await retry(() => client.activatePublicCampaign(newCampaignId));

  return { newCampaignId, newCampaignName: name || tpl.campaignName || '', activated: activate };
}
