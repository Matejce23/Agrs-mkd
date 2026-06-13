// AI Relaunch — find green Target-ROAS campaigns and relaunch them as $1 / lowest-cost +
// value-optimization duplicates (so a true winner that the tROAS bid was starving will spend).
// ALL operations go through the New (public) API (skl_live_ token).
//
// Relaunch chain per campaign:
//   (optional) pause the original  ->  duplicate 1:1 with $1 ad-set budget
//   ->  PATCH each new ad set's bid to lowest_cost + value_optimization
//   ->  activate the new ad set(s) + campaign so it goes live immediately.

const DAY = 86400000;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

// A campaign is "Target-ROAS" if its bid strategy mentions MIN_ROAS (FB enum) or min_roas.
export function isTroas(bid) { return /min_roas/i.test(String(bid || '')); }

// Days a campaign has been running (created today = 1).
export function daysRunning(createdTime, now = Date.now()) {
  const t = Date.parse(createdTime);
  if (!Number.isFinite(t)) return 0;
  return Math.max(1, Math.floor((now - t) / DAY) + 1);
}

// Map one performance row -> our normalized metric object.
function metricsOf(r) {
  return {
    budget: num(r.budget ?? r.campaign_daily_budget),
    cost: num(r.spend),
    revenue: num(r.revenue),
    profit: num(r.net_profit),
    roi: num(r.roi),
    ctr: num(r.ctr),
    tsRpc: num(r.ts_rpc),
  };
}

// Campaign metrics. Uses ONLY the groupBy shape Skalio's own docs show in examples
// ([campaign_id, fb_campaign_name]) + standard metric displayFields. No bid_strategy (ad-set
// field — crashes a campaign query), no metricsFilters, no created_time. Those gave 502s.
export function overallQuery(startDate, endDate) {
  return {
    startDate, endDate, levelTab: 'campaign',
    groupBy: ['campaign_id', 'fb_campaign_name'],
    displayFields: ['spend', 'revenue', 'net_profit', 'roi', 'ctr', 'ts_rpc', 'budget'],
    filters: { campaign_status: ['ACTIVE'] },
    sortBy: 'spend', sortDir: 'desc', pageSize: 250,
  };
}
// Per-day rows (also the source of "days running" = active days in the window).
export function perDayQuery(startDate, endDate) {
  return {
    startDate, endDate, levelTab: 'campaign',
    groupBy: ['date', 'campaign_id'],
    displayFields: ['spend', 'revenue', 'net_profit', 'roi', 'ctr', 'ts_rpc', 'budget'],
    sortDir: 'desc', pageSize: 2000,
  };
}
// Best-effort: bid strategy per campaign, queried at AD-SET level where bid_strategy is native
// and safe. If this 502s, we simply skip the tROAS filter (the account is all tROAS anyway).
export function bidStrategyQuery(startDate, endDate) {
  return {
    startDate, endDate, levelTab: 'adset',
    groupBy: ['campaign_id', 'bid_strategy'],
    displayFields: ['spend'],
    pageSize: 500,
  };
}

/**
 * List green (ROI>0), Target-ROAS, 2+ day active campaigns with last-7-day overall + per-day data.
 * @returns [{ campaignId, name, daysRunning, bidStrategy, ...metrics, days:[{date,...metrics}] }]
 */
export async function listGreenCampaigns(client, { lookbackDays = 7, now = Date.now() } = {}) {
  const endDate = ymd(new Date(now));
  const startDate = ymd(new Date(now - (lookbackDays - 1) * DAY));

  const overall = await client.queryPublicPerformance(overallQuery(startDate, endDate));
  const rows = (overall && overall.data) || [];
  if (!rows.length) return [];

  // per-day rows -> per-campaign day list (also gives days-running = # active days in window).
  let perDay = [];
  try { perDay = ((await client.queryPublicPerformance(perDayQuery(startDate, endDate))) || {}).data || []; } catch { perDay = []; }
  const daysByCampaign = {};
  for (const r of perDay) { const id = r.campaign_id; if (id) (daysByCampaign[id] ||= []).push({ date: r.date, ...metricsOf(r) }); }

  // bid strategy per campaign (best-effort). null = couldn't determine -> don't filter by it.
  let bidByCampaign = null;
  try {
    const bd = ((await client.queryPublicPerformance(bidStrategyQuery(startDate, endDate))) || {}).data || [];
    bidByCampaign = {};
    for (const r of bd) { if (r.campaign_id && r.bid_strategy && !bidByCampaign[r.campaign_id]) bidByCampaign[r.campaign_id] = r.bid_strategy; }
  } catch { bidByCampaign = null; }

  const out = [];
  for (const r of rows) {
    const id = r.campaign_id;
    if (num(r.roi) <= 0) continue;                                  // green only
    const days = (daysByCampaign[id] || []).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 7);
    if (days.length < 2) continue;                                  // 2+ active days
    const bid = bidByCampaign ? bidByCampaign[id] : null;
    if (bid && !isTroas(bid)) continue;                             // tROAS-only when strategy known
    out.push({ campaignId: id, name: r.fb_campaign_name || '(unnamed)', bidStrategy: bid || '', daysRunning: days.length, ...metricsOf(r), days });
  }
  return out;
}

/**
 * Relaunch one campaign as a $1 lowest-cost + value-optimization duplicate.
 * @param action { campaignId, name, disable }  disable=true also pauses the original.
 * @param opts   { activate=true }
 */
export async function relaunchCampaign(client, action, opts = {}) {
  const activate = opts.activate !== false;
  const { campaignId, disable } = action;

  if (disable) await client.pausePublicCampaign(campaignId);

  // 1:1 duplicate (PAUSED) with the ad-set budget forced to $1.
  const dup = await client.duplicatePublicCampaign(campaignId, { adset: { dailyBudget: 1 } });
  const newCampaignId = dup.newCampaignId;
  const adsetIds = dup.adSetIds || [];

  // Switch every new ad set to lowest-cost + value optimization (NOT tROAS).
  for (const adsetId of adsetIds) {
    await client.patchPublicAdsetBid(adsetId, { bid_strategy: 'lowest_cost', optimization_goal: 'value_optimization' });
  }

  // Go live now: activate ad sets, then the campaign.
  if (activate) {
    for (const adsetId of adsetIds) { try { await client.activatePublicAdset(adsetId); } catch { /* adset may already be active */ } }
    if (newCampaignId) await client.activatePublicCampaign(newCampaignId);
  }

  return { newCampaignId, newCampaignName: dup.newCampaignName || '', adsetIds, activated: activate };
}
