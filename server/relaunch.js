// AI Relaunch — find green Target-ROAS campaigns and relaunch them as $1 / lowest-cost +
// value-optimization campaigns. ALL operations use the New (public) API (skl_live_ token).
//
// Relaunch uses clone-template (NOT /duplicate): GET the campaign as a POST /campaigns body,
// flip bid to lowest_cost + value + $1, then POST /campaigns so the bid is set AT creation.
// (/duplicate can't change bid strategy, forcing a PATCH on an ad set Facebook hasn't finished
// creating yet — which 502s/times out. clone-template avoids that entirely.)

const DAY = 86400000;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

export function isTroas(bid) { return /min_roas/i.test(String(bid || '')); }

// Retry a flaky call with backoff (used for activate right after create).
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
function metrics(r) {
  return {
    budget: sumBudget(r), cost: num(r.total_cost), revenue: num(r.total_revenue),
    profit: num(r.net_profit), roi: num(r.roi), ctr: num(r.ctr), tsRpc: num(r.ts_rpc),
  };
}

// List: ONE aggregated row per campaign over the window (no date grain -> small result even for
// a 90-day window). Server aggregates total_cost/revenue/roi/ctr/ts_rpc + days_running + status.
export function listQuery(startDate, endDate, page = 1) {
  return { startDate, endDate, groupBy: ['campaign_id', 'fb_campaign_name', 'campaign_status'], sortBy: 'roi', sortDir: 'desc', page, pageSize: 200 };
}
// Per-day rows (date grain) for the breakdown — last 7 days only.
export function perDayQuery(startDate, endDate, page = 1) {
  return { startDate, endDate, groupBy: ['date', 'campaign_id'], sortBy: 'roi', sortDir: 'desc', page, pageSize: 500 };
}

async function fetchAll(client, qfn, startDate, endDate) {
  let all = [], page = 1, total = Infinity;
  while (all.length < total && page <= 60) {
    const res = await client.queryPublicPerformance(qfn(startDate, endDate, page));
    const data = (res && res.data) || [];
    all = all.concat(data);
    total = res?.meta?.pagination?.total ?? all.length;
    if (!data.length) break;
    page += 1;
  }
  return all;
}

/**
 * Green (ROI>0), Target-ROAS, 2+ day campaigns over the last `lookbackDays`, ANY status (the UI
 * filters by Active/Paused/Permanently Off). Each carries last-7-day per-day data.
 */
export async function listGreenCampaigns(client, { lookbackDays = 90, now = Date.now() } = {}) {
  const endDate = ymd(new Date(now));
  const listStart = ymd(new Date(now - (Math.max(1, lookbackDays) - 1) * DAY));
  const perDayStart = ymd(new Date(now - 6 * DAY));

  const listRows = await fetchAll(client, listQuery, listStart, endDate);
  const perDayRows = await fetchAll(client, perDayQuery, perDayStart, endDate);

  const daysByCampaign = {};
  for (const r of perDayRows) { const id = r.campaign_id; if (id) (daysByCampaign[id] ||= []).push({ date: r.date, ...metrics(r) }); }

  const out = [];
  for (const r of listRows) {
    const id = r.campaign_id; if (!id) continue;
    const bidStrategy = r.bid_strategy?.[0]?.bidStrategy || '';
    if (!isTroas(bidStrategy)) continue;            // Target-ROAS only
    if (num(r.days_running) < 2) continue;          // 2+ days running
    if (num(r.roi) <= 0) continue;                  // green only
    const days = (daysByCampaign[id] || []).sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, 7);
    out.push({
      campaignId: id, name: r.fb_campaign_name || '(unnamed)', status: r.campaign_status || '',
      bidStrategy, daysRunning: num(r.days_running),
      ...metrics(r),
      days,
    });
  }
  out.sort((a, b) => b.profit - a.profit);
  return out;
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

  const tpl = await client.getCloneTemplate(campaignId);
  // Flip bid strategy + budget; everything else (article/creative/geo/pixel/page/account) carries over.
  const body = { ...tpl, dailyBudget: 1, bidStrategy: 'lowest_cost', optimization: 'value', bidAmount: 0 };
  delete body.targetRoas;                 // lowest_cost doesn't use a target ROAS
  if (name) body.campaignName = name;

  const created = await client.createPublicCampaign(body);
  const newCampaignId = created.campaignId || created.id || null;

  if (activate && newCampaignId) await retry(() => client.activatePublicCampaign(newCampaignId));

  return { newCampaignId, newCampaignName: name || tpl.campaignName || '', activated: activate };
}
