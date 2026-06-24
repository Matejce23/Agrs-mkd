// Per-user rules + bot settings + integration settings. File-backed for now
// (one JSON per user under config/state/). Postgres-ready: swap these functions
// for DB queries in Phase 2 and nothing else changes.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DEFAULT_RULES } from './ruleEngine.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// STATE_DIR should point at a Render persistent disk in production so per-user
// state (dedupe history, bot mode, audit log, telegram) survives deploys/restarts.
const STATE_DIR = process.env.STATE_DIR || join(__dirname, '..', 'config', 'state');

const DEFAULT_SETTINGS = {
  // Shared bot: each buyer connects by pressing Start. We store their chat id +
  // a unique start code that links the Telegram chat to this website account.
  telegram: { connected: false, chatId: '', code: '', username: '' },
  // The bot checks campaigns every hour at these minutes past the hour.
  // [14] => 09:14, 10:14, 11:14 ... (Europe/Skopje). This is only WHEN it runs;
  // it always follows the current rules.
  schedule: { minutes: [14], timezone: 'Europe/Skopje' },
  // Saved instructions for the "General" AI-creative template (per buyer). '' = use
  // the code default (DEFAULT_AI_CREATIVE_INSTRUCTIONS).
  aiCreativeInstructions: '',
};

function pathFor(username) { return join(STATE_DIR, `${username}.json`); }
function ensureDir() { if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true }); }

function defaults() {
  return {
    rules: JSON.parse(JSON.stringify(DEFAULT_RULES)),
    bot: { mode: 'off', emergencyStop: false }, // mode: off | test | live
    settings: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
    campaignState: {}, // per-campaign guards, e.g. { [campaignId]: { lastPushDate } }
    log: [],           // capped optimizer audit log, newest first
    launchLog: [],     // capped AI-launch batch log, newest first
    launchedKeywords: {}, // normalized keyword -> last launch ISO date (dedupe)
    prompts: [],       // user's Prompt Library entries {id,name,category,text,images:[dataUrl]}
    relaunchHistory: [], // AI Relaunch actions {name, mode, at, ok, newCampaignId?}
    launchHistory: [], // AI Launch history {launchNote, feeds, notesByFeed, launched, total, date, categoryCounts}
    expansionHistory: [], // AI Expansion history {sourceFbId, sourceName, feed, selections, total, at}
    warmArticles: [],  // manual-article launches captured for Auto Open Articles {articleUrl, agrsaid, feed, keyword, ts}
  };
}

function write(username, state) {
  ensureDir();
  writeFileSync(pathFor(username), JSON.stringify(state, null, 2));
  return state;
}

export function getState(username) {
  ensureDir();
  const f = pathFor(username);
  if (!existsSync(f)) return write(username, defaults());
  try {
    const s = JSON.parse(readFileSync(f, 'utf8'));
    const d = defaults();
    const bot = { ...d.bot, ...(s.bot || {}) };
    if (!s.bot?.mode && typeof s.bot?.enabled === 'boolean') bot.mode = s.bot.enabled ? 'live' : 'off'; // migrate
    delete bot.enabled;
    return {
      rules: s.rules || d.rules,
      bot,
      settings: {
        telegram: { ...d.settings.telegram, ...(s.settings?.telegram || {}) },
        schedule: { ...d.settings.schedule, ...(s.settings?.schedule || {}) },
        aiCreativeInstructions: s.settings?.aiCreativeInstructions ?? d.settings.aiCreativeInstructions,
      },
      campaignState: s.campaignState || {},
      log: Array.isArray(s.log) ? s.log : [],
      launchLog: Array.isArray(s.launchLog) ? s.launchLog : [],
      launchedKeywords: s.launchedKeywords || {},
      prompts: Array.isArray(s.prompts) ? s.prompts : [],
      relaunchHistory: Array.isArray(s.relaunchHistory) ? s.relaunchHistory : [],
      launchHistory: Array.isArray(s.launchHistory) ? s.launchHistory : [],
      expansionHistory: Array.isArray(s.expansionHistory) ? s.expansionHistory : [],
      warmArticles: Array.isArray(s.warmArticles) ? s.warmArticles : [],
    };
  } catch {
    return defaults();
  }
}

export function savePrompts(username, prompts) {
  const s = getState(username); s.prompts = Array.isArray(prompts) ? prompts : []; return write(username, s);
}

export function saveRules(username, rules) {
  const s = getState(username); s.rules = rules; return write(username, s);
}
export function saveBot(username, bot) {
  const s = getState(username); s.bot = { ...s.bot, ...bot }; return write(username, s);
}
export function saveSettings(username, settings) {
  const s = getState(username);
  s.settings = {
    telegram: { ...s.settings.telegram, ...(settings.telegram || {}) },
    schedule: { ...s.settings.schedule, ...(settings.schedule || {}) },
    aiCreativeInstructions: settings.aiCreativeInstructions ?? s.settings.aiCreativeInstructions,
  };
  return write(username, s);
}
export function resetRules(username) {
  return saveRules(username, defaults().rules);
}
export function saveCampaignState(username, campaignState) {
  const s = getState(username); s.campaignState = campaignState; return write(username, s);
}
export function appendLog(username, entry) {
  const s = getState(username);
  s.log = [entry, ...(s.log || [])].slice(0, 200); // newest first, capped
  return write(username, s);
}
export function getLog(username) { return getState(username).log || []; }
export function appendLaunchLog(username, entry) {
  const s = getState(username);
  s.launchLog = [entry, ...(s.launchLog || [])].slice(0, 100);
  return write(username, s);
}
export function getLaunchLog(username) { return getState(username).launchLog || []; }
export function appendRelaunchHistory(username, entries) {
  const s = getState(username);
  const list = Array.isArray(entries) ? entries : [entries];
  s.relaunchHistory = [...list, ...(s.relaunchHistory || [])].slice(0, 300);
  return write(username, s);
}
export function getRelaunchHistory(username) { return getState(username).relaunchHistory || []; }
export function appendLaunchHistory(username, entry) {
  const s = getState(username);
  const list = s.launchHistory || [];
  const top = list[0];
  // Same launch note as the latest row = same session → merge into it (accumulate counts, union feeds,
  // merge per-feed notes). A CHANGED launch note starts a NEW row.
  if (top && (top.launchNote || '') === (entry.launchNote || '')) {
    top.date = entry.date || top.date;
    top.launched = (top.launched || 0) + (entry.launched || 0);
    top.total = (top.total || 0) + (entry.total || 0);
    top.feeds = [...new Set([...(top.feeds || []), ...(entry.feeds || [])])];
    top.notesByFeed = { ...(top.notesByFeed || {}), ...(entry.notesByFeed || {}) };
    top.launches = (top.launches || 1) + 1;
    if (entry.launchTag) top.launchTags = [...new Set([...(top.launchTags || []), entry.launchTag])];   // each merged launch adds its tag
    if (entry.categoryCounts) {
      top.categoryCounts = top.categoryCounts || {};
      for (const [k, v] of Object.entries(entry.categoryCounts)) top.categoryCounts[k] = (top.categoryCounts[k] || 0) + (v || 0);
    }
  } else {
    list.unshift({ ...entry, id: `lh_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, launches: 1, launchTags: entry.launchTag ? [entry.launchTag] : [] });
  }
  s.launchHistory = list.slice(0, 500);
  return write(username, s);
}
export function getLaunchHistory(username) { return getState(username).launchHistory || []; }
export function getLaunchHistoryEntry(username, id) { return (getState(username).launchHistory || []).find((e) => e.id === id) || null; }
export function setLaunchEntryPerf(username, id, perf) {
  const s = getState(username);
  const e = (s.launchHistory || []).find((x) => x.id === id);
  if (!e) return null;
  e.perf = perf;
  return write(username, s);
}

// ---- AI Expansion history (per-buyer, persistent) ----
// One entry per "Expand" click on a source campaign: source info + per-type counts/values used. The UI
// always shows every expansion type (even 0) so you can see what's been done and what hasn't.
export function appendExpansionHistory(username, entry) {
  const s = getState(username);
  const list = s.expansionHistory || [];
  const run = { at: new Date().toISOString(), selections: entry.selections || {}, total: entry.total || 0 };
  // MERGE per source campaign: every Expand on the same campaign appends a dated run to ONE entry.
  const ex = list.find((x) => String(x.sourceFbId) === String(entry.sourceFbId));
  if (ex) {
    if (!Array.isArray(ex.runs)) ex.runs = ex.selections ? [{ at: ex.at, selections: ex.selections, total: ex.total || 0 }] : [];
    delete ex.selections;
    ex.runs.unshift(run);
    ex.total = ex.runs.reduce((sum, r) => sum + (r.total || 0), 0);
    ex.at = run.at;
    ex.sourceName = entry.sourceName || ex.sourceName;
    ex.feed = entry.feed || ex.feed;
    s.expansionHistory = [ex, ...list.filter((x) => x !== ex)];   // move to top
  } else {
    list.unshift({ id: `xp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, sourceFbId: String(entry.sourceFbId || ''), sourceName: entry.sourceName || '', feed: entry.feed || '', runs: [run], total: run.total, at: run.at });
    s.expansionHistory = list.slice(0, 500);
  }
  return write(username, s);
}
export function getExpansionHistory(username) { return getState(username).expansionHistory || []; }

// ---- Auto Open Articles: manual-article launch capture ----
// Record the live landing URL(s) of MANUAL-article campaigns at launch time, so Auto Open Articles
// can warm them directly (no per-campaign API lookup) — and so OLD reused articles, which won't be in
// a today-only /articles pull, are still covered. Each entry: { articleUrl, agrsaid, feed, keyword, ts }.
export function recordWarmArticles(username, entries) {
  const list = (Array.isArray(entries) ? entries : [entries]).filter((e) => e && e.articleUrl);
  if (!list.length) return getState(username);
  const s = getState(username);
  const now = new Date().toISOString();
  const stamped = list.map((e) => ({ articleUrl: e.articleUrl, agrsaid: e.agrsaid || '', feed: e.feed || '', keyword: e.keyword || '', ts: e.ts || now }));
  s.warmArticles = [...stamped, ...(s.warmArticles || [])].slice(0, 5000);   // newest first, capped
  write(username, s);
  console.log('[warm] %s captured %d manual article URL(s), total now %d', username, stamped.length, s.warmArticles.length);
  return s;
}
// Manual-article URLs captured within [from,to] (YYYY-MM-DD, inclusive). Omit range = all.
export function getWarmArticles(username, { from, to } = {}) {
  const all = getState(username).warmArticles || [];
  if (!from && !to) return all;
  const day = (iso) => (iso || '').slice(0, 10);
  return all.filter((e) => {
    const d = day(e.ts);
    if (from && d < from) return false;
    if (to && d > to) return false;
    return true;
  });
}
// Drop captured manual-article URLs within [from,to] (omit range = clear all).
export function clearWarmArticles(username, { from, to } = {}) {
  const s = getState(username);
  const before = (s.warmArticles || []).length;
  if (!from && !to) { s.warmArticles = []; }
  else {
    const day = (iso) => (iso || '').slice(0, 10);
    s.warmArticles = (s.warmArticles || []).filter((e) => {
      const d = day(e.ts);
      return (from && d < from) || (to && d > to);   // keep only OUTSIDE the range
    });
  }
  write(username, s);
  return { cleared: before - (s.warmArticles || []).length };
}
export function recordLaunchedKeywords(username, keywords) {
  const s = getState(username);
  const map = s.launchedKeywords || {};
  const now = new Date().toISOString();
  const added = [];
  for (const k of keywords) { const n = (k || '').trim().toLowerCase(); if (n) { map[n] = now; added.push(n); } }
  s.launchedKeywords = map;
  write(username, s);
  console.log('[dedupe] %s recorded %d keyword(s), total now %d. sample:', username, added.length, Object.keys(map).length, added.slice(0, 3));
  return s;
}
export function getLaunchedKeywords(username) {
  const set = new Set(Object.keys(getState(username).launchedKeywords || {}));
  console.log('[dedupe] %s loaded %d launched keyword(s) for preview', username, set.size);
  return set;
}
// Clear ALL launched-keyword history (the "remove duplicates" button) so everything launches again.
export function clearLaunchedKeywords(username) {
  const s = getState(username);
  const n = Object.keys(s.launchedKeywords || {}).length;
  s.launchedKeywords = {};
  write(username, s);
  console.log('[dedupe] %s cleared launched history (%d removed)', username, n);
  return { cleared: n };
}
// Un-record keywords (e.g. campaigns that failed/were skipped) so they can be retried.
export function removeLaunchedKeywords(username, keywords) {
  const s = getState(username);
  const map = s.launchedKeywords || {};
  let removed = 0;
  for (const k of keywords) { const n = (k || '').trim().toLowerCase(); if (n && map[n]) { delete map[n]; removed++; } }
  s.launchedKeywords = map;
  write(username, s);
  if (removed) console.log('[dedupe] %s un-recorded %d failed keyword(s)', username, removed);
  return s;
}
