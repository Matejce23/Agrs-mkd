// The bot engine loop. runForUser evaluates one buyer and, depending on mode,
// either reports (test) or executes real changes (live). startScheduler ticks
// every minute and fires runForUser at each buyer's scheduled minutes.

import { computeSuggestions, buildClient, formatReport, ymdInTz, TIMEZONE } from './optimizer.js';
import { getState, saveCampaignState, appendLog } from './rulesStore.js';
import { sendTelegram } from './telegram.js';
import { listUsers } from './store.js';

// Perform the real Skalio write(s) for one suggestion. Returns a short detail string.
export async function executeSuggestion(client, s) {
  const needsAdSet = s.action === 'reduce' || s.action === 'push' || s.action === 'raise_troas';
  if (needsAdSet && !s.adSetId) throw new Error('No adset id for this campaign');

  if (s.action === 'kill') {
    await client.setCampaignStatus({ campaignId: s.campaignId, status: 'PAUSED' });
    return 'paused';
  }
  if (s.action === 'reduce') {
    await client.updateBudget({ adSetId: s.adSetId, budgetDollars: s.proposed.budget });
    return `budget → $${s.proposed.budget}`;
  }
  if (s.action === 'raise_troas') {
    await client.updateTargetRoas({ adSetId: s.adSetId, targetRoas: s.proposed.targetRoas });
    return `Target ROAS → ${Math.round(s.proposed.targetRoas * 100)}%`;
  }
  if (s.action === 'push') {
    const parts = [];
    if (s.proposed.budget !== undefined) { await client.updateBudget({ adSetId: s.adSetId, budgetDollars: s.proposed.budget }); parts.push(`$${s.proposed.budget}`); }
    if (s.proposed.targetRoas !== undefined) { await client.updateTargetRoas({ adSetId: s.adSetId, targetRoas: s.proposed.targetRoas }); parts.push(`${Math.round(s.proposed.targetRoas * 100)}%`); }
    return `→ ${parts.join(' / ')}`;
  }
  throw new Error(`Unknown action ${s.action}`);
}

// Run one cycle for a buyer. opts: { trigger, modeOverride, force }
export async function runForUser(username, opts = {}) {
  const state = getState(username);
  const mode = opts.modeOverride || state.bot.mode || 'off';
  if (state.bot.emergencyStop && !opts.force) return { skipped: 'emergency stop' };
  if (mode === 'off' && !opts.force) return { skipped: 'off' };

  const result = await computeSuggestions(username);
  const actionable = result.suggestions.filter((s) => s.action !== 'monitor');
  let executed = null;

  if (mode === 'live') {
    const client = buildClient(username);
    const cs = { ...(state.campaignState || {}) };
    const today = ymdInTz(new Date());
    executed = [];
    for (const s of actionable) {
      // Guard: scale a campaign at most once per day.
      if (s.action === 'push' && cs[s.campaignId]?.lastPushDate === today) {
        executed.push({ name: s.name, action: s.action, ok: false, skipped: 'already scaled today' });
        continue;
      }
      try {
        const detail = await executeSuggestion(client, s);
        executed.push({ name: s.name, action: s.action, ok: true, detail });
        if (s.action === 'push') cs[s.campaignId] = { ...(cs[s.campaignId] || {}), lastPushDate: today };
      } catch (e) {
        executed.push({ name: s.name, action: s.action, ok: false, error: e.message });
      }
    }
    saveCampaignState(username, cs);
  }

  const report = formatReport(result, actionable, { mode, executed });
  const tg = state.settings.telegram;
  let sentToTelegram = false;
  if (tg.connected && tg.chatId) {
    try { await sendTelegram(tg.chatId, report); sentToTelegram = true; }
    catch (e) { console.warn('[runForUser telegram]', e.message); }
  }

  appendLog(username, {
    ts: new Date().toISOString(), mode, trigger: opts.trigger || 'manual',
    counts: result.counts, actionable: actionable.length,
    executed: executed ? executed.map((e) => ({ name: e.name, action: e.action, ok: e.ok, detail: e.detail, error: e.error, skipped: e.skipped })) : null,
    sentToTelegram,
  });

  return { counts: result.counts, actionable: actionable.length, total: result.suggestions.length, mode, executed, sentToTelegram, report };
}

// Minute-resolution scheduler. Fires each buyer's run at their schedule minutes.
export function startScheduler() {
  const ran = new Map(); // username -> last fired "YYYY-MM-DDTHH:MM" key (per their tz)
  const tick = async () => {
    let users = [];
    try { users = listUsers(); } catch { /* no users yet */ }
    for (const username of users) {
      try {
        const state = getState(username);
        if (state.bot.emergencyStop) continue;
        const mode = state.bot.mode || 'off';
        if (mode === 'off') continue;

        const tz = state.settings?.schedule?.timezone || TIMEZONE;
        const now = new Date();
        const hour = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', hour12: false }).format(now);
        const minute = Number(new Intl.DateTimeFormat('en-US', { timeZone: tz, minute: '2-digit' }).format(now));
        const minutes = state.settings?.schedule?.minutes || [];
        if (!minutes.includes(minute)) continue;

        const key = `${ymdInTz(now, tz)}T${hour}:${minute}`;
        if (ran.get(username) === key) continue; // already fired this minute
        ran.set(username, key);

        console.log(`[scheduler] ${username} (${mode}) @ ${key}`);
        await runForUser(username, { trigger: 'schedule' });
      } catch (e) {
        console.warn('[scheduler]', username, e.message);
      }
    }
  };
  setInterval(tick, 60 * 1000);
  console.log('Scheduler started — checking every minute.');
}
