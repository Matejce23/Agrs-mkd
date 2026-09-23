// Shared evaluation + reporting used by both the HTTP API and the scheduler.
// Pure reads (computeSuggestions) and report formatting live here so there is
// exactly one implementation of "what would the bot do".

import { getUserByUsername, getPublicTokenPool, getOldApiTokenPool } from './store.js';
import { getState } from './rulesStore.js';
import { SkalioClient } from './skalioClient.js';
import { evaluateCampaign } from './ruleEngine.js';

const HISTORY_DAYS = Number(process.env.HISTORY_DAYS || 8);
export const TIMEZONE = process.env.BOT_TIMEZONE || 'Europe/Skopje';

export function ymdInTz(date, tz = TIMEZONE) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
}
export function dateRange(days = HISTORY_DAYS) {
  const end = new Date();
  const start = new Date(end.getTime() - (days - 1) * 86400000);
  return { startDate: ymdInTz(start), endDate: ymdInTz(end) };
}

export function buildClient(username) {
  const user = getUserByUsername(username);
  if (!user) { const e = new Error('User not found'); e.status = 404; throw e; }
  const hasOld = user.skalioToken && !user.skalioToken.startsWith('PASTE_');
  const publicToken = user.skalioPublicToken || process.env.SKALIO_PUBLIC_TOKEN || '';
  // Which one won matters when Skalio says 401: a buyer with no skalioPublicToken silently falls back to
  // the shared env token, so the dashboard can show a healthy token while this server sends another.
  const publicTokenSource = user.skalioPublicToken ? 'users.json' : (process.env.SKALIO_PUBLIC_TOKEN ? 'env SKALIO_PUBLIC_TOKEN (fallback)' : 'none');
  const hasNew = publicToken && !publicToken.startsWith('PASTE_');
  // We're shifting to the New (public) API. A buyer with ONLY a skl_live_ token is valid —
  // build a public-only client (token:'') instead of throwing. Old-API calls on such a client
  // fail gracefully and callers degrade (empty presets, etc.) rather than erroring the dashboard.
  if (!hasOld && !hasNew) { const e = new Error('No Skalio token configured for this user'); e.status = 400; throw e; }
  return new SkalioClient({
    token: hasOld ? user.skalioToken : '',
    publicToken,
    publicTokenSource,
    buyerCode: user.buyerCode,
    adAccountIds: user.adAccountIds,
    readTokenPool: getPublicTokenPool(),   // shared pool for preview reads (Ad Spy only)
    articleTokenPool: getOldApiTokenPool(), // shared OLD-API pool for article search (mat/tale/ap)
  });
}

export function tally(list) {
  const c = { push: 0, raise_troas: 0, reduce: 0, kill: 0, monitor: 0 };
  for (const s of list) c[s.action] = (c[s.action] || 0) + 1;
  return c;
}

export async function computeSuggestions(username) {
  const client = buildClient(username);
  const range = dateRange();
  const state = getState(username);

  const campaigns = await client.getCampaigns(range);
  const active = campaigns.filter((c) => (c.status || '').toUpperCase() === 'ACTIVE');

  const suggestions = [];
  for (const c of active) {
    let daily = [];
    try { daily = await client.getDailyHistory({ campaignId: c.campaignId, ...range }); }
    catch (e) { console.warn(`[daily] ${c.campaignId}: ${e.message}`); }
    suggestions.push(evaluateCampaign(c, daily, { now: new Date(), timezone: TIMEZONE, rules: state.rules }));
  }
  const order = { kill: 0, reduce: 1, raise_troas: 2, push: 3, monitor: 4 };
  suggestions.sort((a, b) => (order[a.action] ?? 9) - (order[b.action] ?? 9));
  return { generatedAt: new Date().toISOString(), range, counts: tally(suggestions), suggestions };
}

const ACTION_WORD = { kill: 'KILL', reduce: 'REDUCE budget', raise_troas: 'RAISE Target ROAS', push: 'SCALE' };
function proposedText(s) {
  const p = s.proposed || {};
  const parts = [];
  if (p.budget !== undefined) parts.push(`$${p.budget}`);
  if (p.targetRoas !== undefined) parts.push(`${Math.round(p.targetRoas * 100)}%`);
  if (p.status) parts.push('pause');
  return parts.length ? `→ ${parts.join(' / ')}` : '';
}

export function formatReport(result, actionable, opts = {}) {
  const c = result.counts;
  const live = opts.mode === 'live';
  const lines = [
    live ? '🤖 Skalio bot — LIVE run (changes applied)' : '🧪 Skalio bot — test run (no changes made)',
    new Date(result.generatedAt).toLocaleString(),
    `Kill ${c.kill} · Reduce ${c.reduce} · Scale ${c.push} · Raise tROAS ${c.raise_troas} · Hold ${c.monitor}`,
    '',
  ];
  if (!actionable.length) { lines.push('No actions — all active campaigns are stable.'); return lines.join('\n'); }

  if (live && opts.executed) {
    for (const e of opts.executed) {
      const mark = e.ok ? '✅' : (e.skipped ? '⏭️' : '❌');
      lines.push(`${mark} ${ACTION_WORD[e.action] || e.action}: ${e.name} ${e.detail || ''}`.trim());
      if (e.skipped) lines.push(`   skipped: ${e.skipped}`);
      if (!e.ok && e.error) lines.push(`   error: ${e.error}`);
    }
  } else {
    for (const s of actionable.slice(0, 40)) {
      lines.push(`• ${ACTION_WORD[s.action] || s.action}: ${s.name} ${proposedText(s)}`.trim());
      lines.push(`   ${s.reason}`);
    }
    if (actionable.length > 40) lines.push(`…and ${actionable.length - 40} more.`);
  }
  return lines.join('\n');
}
