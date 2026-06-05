// Target ROAS rule engine — DATA-DRIVEN.
//
// Rules are instances of typed handlers (each with editable params + an `enabled`
// flag) evaluated in `priority` order. The first rule that returns an action wins;
// otherwise the campaign is held. Users can toggle/edit/delete the built-in rules
// AND compose their own from scratch via the `custom` type (condition builder).
//
// Actions: kill (pause), reduce (cut budget), push (raise budget +/- tROAS),
//          raise_troas (tighten), monitor (hold/alert).
//
// Target ROAS is stored as a decimal (0.7 = 70%); the UI shows percentages.

const PROFITABLE = 0;
const TROAS_HARD_CAP = 1.3;
const r2 = (x) => Math.round(x * 100) / 100;
const sum = (arr, f) => arr.reduce((a, d) => a + (Number(f(d)) || 0), 0);

export const DEFAULT_RULES = [
  { id: 'kill-broken', type: 'kill_spend_roi', name: 'Kill — broken (≤ -100%)', enabled: true, priority: 10, params: { minSpend: 1, maxRoi: -100 } },
  { id: 'kill-failed', type: 'kill_spend_roi', name: 'Kill — failed to prove (≤ -50%)', enabled: true, priority: 20, params: { minSpend: 2, maxRoi: -50 } },
  { id: 'kill-no-traction', type: 'kill_breakeven', name: 'Kill — no traction (breakeven)', enabled: true, priority: 30, params: { minDays: 4, maxRoi: 10, floorRoi: -50 } },
  { id: 'close-streak', type: 'close_loss_streak', name: 'Kill — 3 losing days', enabled: true, priority: 40, params: { days: 3 } },
  { id: 'reduce-streak', type: 'reduce_loss_streak', name: 'Reduce 50% — 2 losing days', enabled: true, priority: 50, params: { days: 2, cutPct: 50 } },
  { id: 'raise-troas-weak', type: 'raise_troas_weak', name: 'Raise Target ROAS — spending but thin', enabled: true, priority: 60, params: { maxRoi: 10, days: 2, minUtil: 0.8, step: 0.1, cap: 1.3 } },
  { id: 'scale-bands', type: 'scale_roi_band', name: 'Scale — ROI bands', enabled: true, priority: 70, params: { minRoi: 30, aggressiveRoi: 40, minUtil: 0.8, troasStep: 0.1, troasCap: 1.3 } },
];

// Type metadata for the UI: editable fields + plain-language explainer.
export const RULE_TYPES = {
  kill_spend_roi: { label: 'Kill on spend + ROI', action: 'kill', fields: ['minSpend', 'maxRoi'],
    help: 'Kills (pauses) a campaign that has spent at least “min spend” and sits at or below “max ROI”. Catches early, clear losers.' },
  kill_breakeven: { label: 'Kill on breakeven / no traction', action: 'kill', fields: ['minDays', 'maxRoi', 'floorRoi'],
    help: 'Kills a campaign that has run at least “min days” but is stuck at or below “max ROI” (and above “floor ROI”). It had time and shows no traction.' },
  close_loss_streak: { label: 'Kill on losing streak', action: 'kill', fields: ['days'],
    help: 'Kills a campaign after this many losing days in a row.' },
  reduce_loss_streak: { label: 'Reduce budget on losing streak', action: 'reduce', fields: ['days', 'cutPct'],
    help: 'Cuts the budget by “cut %” after this many losing days in a row (never below $1).' },
  raise_troas_weak: { label: 'Raise Target ROAS when thin', action: 'raise_troas', fields: ['maxRoi', 'days', 'minUtil', 'step', 'cap'],
    help: 'When the campaign is spending (≥ “min util”) but ROI stays below “max ROI” for “days” running, raises Target ROAS by “step” (up to “cap”) instead of budget.' },
  scale_roi_band: { label: 'Scale by ROI band', action: 'push', fields: ['minRoi', 'aggressiveRoi', 'minUtil', 'troasStep', 'troasCap'],
    help: 'The scaling engine: on a 2nd green day, spending ≥ “min util”, with today ROI ≥ “min ROI”, it scales budget + Target ROAS. Today ROI ≥ “aggressive ROI” scales harder.' },
  custom: { label: 'Custom rule (build your own)', action: 'varies', custom: true, fields: [],
    help: 'Build your own rule: add one or more conditions (metric / operator / value) that must ALL be true, then choose what happens.' },
};

// Vocabulary for the custom condition builder. Values are in human units.
export const METRICS = {
  today_roi: { label: 'Today ROI', unit: '%' },
  overall_roi: { label: 'Overall ROI (window)', unit: '%' },
  spend: { label: 'Total spend', unit: '$' },
  days_running: { label: 'Days running', unit: 'd' },
  utilisation_pct: { label: 'Budget spent today', unit: '%' },
  loss_streak: { label: 'Losing days in a row', unit: 'd' },
  green_days: { label: 'Profitable days (window)', unit: 'd' },
  budget: { label: 'Daily budget', unit: '$' },
  troas_pct: { label: 'Target ROAS', unit: '%' },
};
export const OPS = { gte: '≥', lte: '≤', gt: '>', lt: '<', eq: '=' };
export const ACTIONS = {
  kill: { label: 'Kill (pause campaign)', needsValue: false },
  reduce_budget_pct: { label: 'Reduce budget by…', needsValue: true, unit: '%' },
  raise_budget_pct: { label: 'Raise budget by…', needsValue: true, unit: '%' },
  set_budget: { label: 'Set budget to…', needsValue: true, unit: '$' },
  raise_troas_pct: { label: 'Raise Target ROAS by…', needsValue: true, unit: '%' },
  set_troas_pct: { label: 'Set Target ROAS to…', needsValue: true, unit: '%' },
  alert: { label: 'Alert only (hold)', needsValue: false },
};

function nextTroas(troas, step, cap) {
  if (troas >= cap) return troas;
  return Math.min(r2(troas + step), cap);
}

function pushTarget(budget, troas, todayRoi, p) {
  const aggressive = todayRoi >= p.aggressiveRoi;
  let nb;
  if (budget >= 50) nb = Math.round(budget * (aggressive ? 1.3 : 1.2));
  else if (budget <= 10) nb = aggressive ? Math.min(20, Math.max(15, budget * 3)) : budget + 5;
  else nb = Math.round(budget * (aggressive ? 1.5 : 1.3));
  return { newBudget: Math.max(nb, budget + 1), newTroas: nextTroas(troas, p.troasStep, p.troasCap), aggressive };
}

function streak(days, pred) { let n = 0; for (const d of days) { if (pred(d)) n++; else break; } return n; }
function kill(reason) { return { action: 'kill', severity: 'danger', reason, proposed: { status: 'PAUSED' } }; }

const CMP = { gte: (a, b) => a >= b, lte: (a, b) => a <= b, gt: (a, b) => a > b, lt: (a, b) => a < b, eq: (a, b) => a === b };
function humanMetrics(m) {
  return {
    today_roi: m.todayRoi ?? 0, overall_roi: m.overallRoi, spend: m.totalCost,
    days_running: m.daysRunning, utilisation_pct: m.pct, loss_streak: m.lossStreak,
    green_days: m.priorGreen, budget: m.budget, troas_pct: Math.round(m.troas * 100),
  };
}

const HANDLERS = {
  kill_spend_roi(m, p) {
    if (m.totalCost >= p.minSpend && m.overallRoi <= p.maxRoi)
      return kill(`Spent $${r2(m.totalCost)} at ${Math.round(m.overallRoi)}% ROI — kill it.`);
    return null;
  },
  kill_breakeven(m, p) {
    const floor = p.floorRoi ?? -Infinity;
    if (m.daysRunning >= p.minDays && m.overallRoi <= p.maxRoi && m.overallRoi > floor)
      return kill(`${m.daysRunning} days running, stuck at ${Math.round(m.overallRoi)}% ROI — no traction, kill it.`);
    return null;
  },
  close_loss_streak(m, p) {
    if (m.lossStreak >= p.days) return kill(`${m.lossStreak} losing days in a row — kill it.`);
    return null;
  },
  reduce_loss_streak(m, p) {
    if (m.lossStreak >= p.days)
      return { action: 'reduce', severity: 'warning',
        reason: `${m.lossStreak} losing days in a row — cut budget ${p.cutPct}% (min $1).`,
        proposed: { budget: Math.max(1, Math.round(m.budget * (1 - p.cutPct / 100))) } };
    return null;
  },
  raise_troas_weak(m, p) {
    if (!m.isTroas) return null; // can't tighten Target ROAS on a lowest-cost campaign
    const weak = (d) => Number(d.roi) > PROFITABLE && Number(d.roi) < p.maxRoi;
    const enough = m.completed.length >= p.days && m.completed.slice(0, p.days).every(weak);
    if (enough && m.utilisation >= p.minUtil && m.troas < p.cap)
      return { action: 'raise_troas', severity: 'warning',
        reason: `Spending ${m.pct}% but ROI weak (<${p.maxRoi}%) ${p.days} days running — tighten Target ROAS.`,
        proposed: { targetRoas: nextTroas(m.troas, p.step, p.cap) } };
    return null;
  },
  scale_roi_band(m, p) {
    if (!m.isTroas) return null; // scaling raises Target ROAS too — skip lowest-cost campaigns
    const todayGreen = m.todayRoi !== null && m.todayRoi > PROFITABLE;
    if (m.daysRunning >= 2 && todayGreen && m.priorGreen >= 1 && m.utilisation >= p.minUtil && m.todayRoi >= p.minRoi) {
      const { newBudget, newTroas, aggressive } = pushTarget(m.budget, m.troas, m.todayRoi, p);
      const troasMove = newTroas > m.troas ? ` and Target ROAS to ${Math.round(newTroas * 100)}%` : '';
      return { action: 'push', severity: 'success', mode: aggressive ? 'aggressive' : 'modest',
        reason: `Today ${Math.round(m.todayRoi)}% ROI, spending ${m.pct}% — ${aggressive ? 'aggressive ' : ''}scale to $${newBudget}${troasMove}.`,
        proposed: { budget: newBudget, targetRoas: newTroas } };
    }
    return null;
  },
  custom(m, p) {
    const conds = p.conditions || [];
    if (!conds.length) return null;
    const hv = humanMetrics(m);
    const ok = conds.every((c) => {
      const f = CMP[c.op]; const mv = hv[c.metric];
      return f && mv !== undefined && f(Number(mv), Number(c.value));
    });
    if (!ok) return null;
    const a = p.action || {};
    const why = p.explain || describeCustom(p);
    const v = Number(a.value);
    switch (a.type) {
      case 'kill': return kill(why);
      case 'reduce_budget_pct': return { action: 'reduce', severity: 'warning', reason: why, proposed: { budget: Math.max(1, Math.round(m.budget * (1 - v / 100))) } };
      case 'raise_budget_pct': return { action: 'push', severity: 'success', reason: why, proposed: { budget: Math.max(m.budget + 1, Math.round(m.budget * (1 + v / 100))) } };
      case 'set_budget': return { action: 'push', severity: 'success', reason: why, proposed: { budget: Math.round(v) } };
      case 'raise_troas_pct': return { action: 'raise_troas', severity: 'warning', reason: why, proposed: { targetRoas: Math.min(r2(m.troas + v / 100), TROAS_HARD_CAP) } };
      case 'set_troas_pct': return { action: 'raise_troas', severity: 'warning', reason: why, proposed: { targetRoas: Math.min(r2(v / 100), TROAS_HARD_CAP) } };
      case 'alert': return { action: 'monitor', severity: 'none', reason: why };
      default: return null;
    }
  },
};

function describeCustom(p) {
  const conds = (p.conditions || []).map((c) => {
    const meta = METRICS[c.metric] || { label: c.metric, unit: '' };
    return `${meta.label} ${OPS[c.op] || c.op} ${c.value}${meta.unit === '%' ? '%' : meta.unit === '$' ? '' : ''}`;
  }).join(' and ');
  const a = ACTIONS[p.action?.type];
  const actLabel = a ? a.label.replace('…', a.needsValue ? ` ${p.action.value}${a.unit === '%' ? '%' : ''}` : '') : p.action?.type;
  return `Custom: when ${conds} → ${actLabel}.`;
}

export function computeMetrics(campaign, dailyDesc) {
  const days = (dailyDesc || []).slice();
  const today = days[0] || null;
  const completed = days.slice(1);
  const budget = Number(campaign.budget) || 0;
  const troas = Number(campaign.targetRoas) || 0;
  const daysRunning = Number(campaign.daysRunning) || days.length;
  const todayRoi = today ? Number(today.roi) : null;
  const todayCost = today ? Number(today.cost) : 0;
  const utilisation = budget > 0 ? todayCost / budget : 0;
  const totalCost = sum(days, (d) => d.cost);
  const totalNet = sum(days, (d) => d.net_profit);
  const overallRoi = totalCost > 0 ? (totalNet / totalCost) * 100 : 0;
  const priorGreen = completed.filter((d) => Number(d.roi) > PROFITABLE).length;
  const lossStreak = streak(completed, (d) => Number(d.roi) < 0);
  // Only campaigns on Target-ROAS bidding (LOWEST_COST_WITH_MIN_ROAS) can take
  // Target-ROAS / scale actions. Legacy "lowest cost" campaigns are excluded.
  const bidStrategy = campaign.bidStrategy || '';
  const isTroas = bidStrategy ? /MIN_ROAS/i.test(bidStrategy) : Number(troas) > 0;
  return { days, today, completed, budget, troas, daysRunning, todayRoi, todayCost,
    utilisation, pct: Math.round(utilisation * 100), totalCost, overallRoi,
    priorGreen, greenRatio: completed.length ? priorGreen / completed.length : 0, lossStreak,
    bidStrategy, isTroas };
}

export function evaluateCampaign(campaign, dailyDesc, ctx = {}) {
  const rules = (ctx.rules && ctx.rules.length ? ctx.rules : DEFAULT_RULES)
    .filter((r) => r.enabled)
    .slice()
    .sort((a, b) => (a.priority ?? 999) - (b.priority ?? 999));

  const m = computeMetrics(campaign, dailyDesc);
  const proven = m.daysRunning >= 4 && m.completed.length >= 3 && m.greenRatio >= 0.7;
  const base = {
    campaignId: campaign.campaignId, adSetId: campaign.adSetId, name: campaign.name, proven,
    current: { budget: m.budget, targetRoas: m.troas, daysRunning: m.daysRunning,
      todayRoi: m.todayRoi, utilisation: m.utilisation, overallRoi: r2(m.overallRoi), totalCost: r2(m.totalCost) },
  };

  if (campaign.status && campaign.status.toUpperCase() !== 'ACTIVE')
    return { ...base, action: 'monitor', severity: 'none', reason: `Status is ${campaign.status}.` };

  for (const rule of rules) {
    const handler = HANDLERS[rule.type];
    if (!handler) continue;
    const hit = handler(m, rule.params || {});
    if (hit) return { ...base, ...hit, rule: rule.name, ruleId: rule.id };
  }

  const scale = rules.find((r) => r.type === 'scale_roi_band');
  const minRoi = scale?.params?.minRoi ?? 30;
  const minUtil = scale?.params?.minUtil ?? 0.8;
  let why;
  const tag = proven ? `Proven winner (${m.daysRunning}d), but ` : '';
  if (m.todayRoi !== null && m.todayRoi < 0) why = `Today trending negative (${Math.round(m.todayRoi)}%) — hold.`;
  else if (m.utilisation < minUtil) why = `${tag}only spending ${m.pct}% of budget — monitor, no raise.`;
  else if (m.todayRoi !== null && m.todayRoi < minRoi) why = `${tag}today's ROI ${Math.round(m.todayRoi)}% is below the ${minRoi}% scale bar — hold; scale on a strong day.`;
  else if (m.priorGreen < 1) why = 'Not yet a 2nd green day — monitor before scaling.';
  else why = 'Stable — no change needed.';
  return { ...base, action: 'monitor', severity: 'none', reason: why };
}

export function evaluateAll(items, ctx) {
  return items.map(({ campaign, dailyDesc }) => evaluateCampaign(campaign, dailyDesc, ctx));
}
