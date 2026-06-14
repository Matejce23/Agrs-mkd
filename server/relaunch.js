// AI Relaunch — find green Target-ROAS campaigns and relaunch them as $1 / lowest-cost +
// value-optimization duplicates. ALL operations use the New (public) API (skl_live_ token).
//
// Performance query: uses the EXACT shape from Skalio's working docs example (date grain,
// sortBy roi) with NO displayFields / filters / metricsFilters — sending those returns a 502.
// The default response gives everything we need:
//   total_cost, total_revenue, net_profit, roi (%), ctr (%), ts_rpc, days_running,
//   campaign_status, bid_strategy[] (array of {bidStrategy,...}), budget[] (array, cents).

const DAY = 86400000;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Retry a flaky call with backoff — used after a duplicate while Facebook is still creating the
// cloned ad sets (the bid PATCH 502s / times out until the ad set actually exists on FB).
async function retry(fn, delays = [12000, 20000, 35000, 50000]) {
  let last;
  for (let i = 0; i <= delays.length; i++) {
    try { return await fn(); }
    catch (e) { last = e; if (i < delays.length) await sleep(delays[i]); }
  }
  throw last;
}
const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

export function isTroas(bid) { return /min_roas/i.test(String(bid || '')); }

// Daily budget across the row's ad sets — the API returns cents, so -> dollars.
function sumBudget(r) { return (Array.isArray(r.budget) ? r.budget : []).reduce((s, b) => s + num(b.budget), 0) / 100; }
function dayMetrics(r) {
  return {
    budget: sumBudget(r), cost: num(r.total_cost), revenue: num(r.total_revenue),
    profit: num(r.net_profit), roi: num(r.roi), ctr: num(r.ctr), tsRpc: num(r.ts_rpc),
  };
}

// Exactly the docs' working example body (+ page/pageSize). Nothing else.
export function perfQuery(startDate, endDate, page = 1) {
  return {
    startDate, endDate,
    groupBy: ['date', 'campaign_id', 'fb_campaign_name', 'campaign_status'],
    sortBy: 'roi', sortDir: 'desc', page, pageSize: 200,
  };
}

async function fetchAllRows(client, startDate, endDate) {
  let all = [], page = 1, total = Infinity;
  while (all.length < total && page <= 40) {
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
 * List green (ROI>0), Target-ROAS, 2+ day ACTIVE campaigns with last-7-day overall + per-day data.
 * Aggregates the per-day rows per campaign for the header; keeps the daily rows for the breakdown.
 */
export async function listGreenCampaigns(client, { lookbackDays = 7, now = Date.now() } = {}) {
  const endDate = ymd(new Date(now));
  const startDate = ymd(new Date(now - (lookbackDays - 1) * DAY));
  const rows = await fetchAllRows(client, startDate, endDate);

  const byCamp = new Map();
  for (const r of rows) { const id = r.campaign_id; if (!id) continue; if (!byCamp.has(id)) byCamp.set(id, []); byCamp.get(id).push(r); }

  const out = [];
  for (const [id, list] of byCamp) {
    const rs = list.slice().sort((a, b) => (a.date < b.date ? 1 : -1));   // newest first
    const latest = rs[0];
    if ((latest.campaign_status || '') !== 'ACTIVE') continue;            // active only
    const bidStrategy = latest.bid_strategy?.[0]?.bidStrategy || '';
    if (!isTroas(bidStrategy)) continue;                                  // Target-ROAS only
    const daysRunning = Math.max(0, ...rs.map((r) => num(r.days_running)));
    if (daysRunning < 2) continue;                                       // 2+ days running

    let cost = 0, revenue = 0, profit = 0, clicks = 0, impressions = 0, tsRev = 0;
    for (const r of rs) {
      cost += num(r.total_cost); revenue += num(r.total_revenue); profit += num(r.net_profit);
      clicks += num(r.total_clicks); impressions += num(r.total_impressions);
      tsRev += num(r.ts_rpc) * num(r.total_clicks);
    }
    if (cost <= 0) continue;
    const roi = (profit / cost) * 100;                                   // overall ROI %
    if (roi <= 0) continue;                                              // green only

    out.push({
      campaignId: id, name: latest.fb_campaign_name || '(unnamed)', bidStrategy, daysRunning,
      budget: sumBudget(latest), cost, revenue, profit, roi,
      ctr: impressions > 0 ? (clicks / impressions) * 100 : 0,
      tsRpc: clicks > 0 ? tsRev / clicks : 0,
      days: rs.map((r) => ({ date: r.date, ...dayMetrics(r) })).slice(0, 7),
    });
  }
  out.sort((a, b) => b.profit - a.profit);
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

  const dup = await client.duplicatePublicCampaign(campaignId, { adset: { dailyBudget: 1 } });
  const newCampaignId = dup.newCampaignId;
  const adsetIds = dup.adSetIds || [];

  // Facebook is still creating the cloned ad sets — give it a head start, then retry the bid
  // change with backoff (it 502s/times out until the new ad set actually exists on FB).
  await sleep(opts.settleMs ?? 12000);
  try {
    for (const adsetId of adsetIds) {
      await retry(() => client.patchPublicAdsetBid(adsetId, { bid_strategy: 'lowest_cost', optimization_goal: 'value_optimization' }), opts.retryDelays);
    }
  } catch (e) {
    const err = new Error(`Duplicate created (campaign ${newCampaignId}) but bid change failed: ${e.message}`);
    err.newCampaignId = newCampaignId; throw err;
  }

  if (activate) {
    for (const adsetId of adsetIds) { try { await retry(() => client.activatePublicAdset(adsetId), [8000, 15000]); } catch { /* already active */ } }
    if (newCampaignId) await retry(() => client.activatePublicCampaign(newCampaignId), [8000, 15000]);
  }

  return { newCampaignId, newCampaignName: dup.newCampaignName || '', adsetIds, activated: activate };
}
