import 'dotenv/config';
import express from 'express';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

import { verifyCredentials, getUserByUsername } from './store.js';
import { issueSession, requireAuth, siteAllowed, UNAVAILABLE } from './auth.js';
import { RULE_TYPES, METRICS, OPS, ACTIONS } from './ruleEngine.js';
import { getState, saveRules, saveBot, resetRules, saveSettings, getLog, appendLaunchLog, getLaunchLog, recordLaunchedKeywords, removeLaunchedKeywords, clearLaunchedKeywords, getLaunchedKeywords, appendRelaunchHistory, getRelaunchHistory, appendLaunchHistory, getLaunchHistory, getLaunchHistoryEntry, setLaunchEntryPerf, recordWarmArticles, clearWarmArticles, appendExpansionHistory, getExpansionHistory } from './rulesStore.js';
import { getLaunchPerformance } from './launchPerf.js';
import { gatherWarmUrls } from './autoOpen.js';
import { getPromptStore, savePromptStore } from './promptStore.js';
import { resolvePromptRefs } from './promptRefs.js';
import { listGreenCampaigns, relaunchCampaign } from './relaunch.js';
import { listExpandableCampaigns, getCountryBreakdown, probeCampaign, EXP_LOG } from './expansion.js';
import { buildExpansionTasks, countExpansionTasks, buildVideoLaunchTask } from './expansionRun.js';
import { renderVideoForTask } from './videoExpand.js';
import { botConfigured, deepLink, sendTelegram, findChat } from './telegram.js';
import { computeSuggestions, buildClient, TIMEZONE } from './optimizer.js';
import { runForUser, startScheduler } from './botRunner.js';
import { previewBatch, launchLanguage, launchLanguageSet } from './launchRunner.js';
import { geoForKeyword } from './geoAI.js';
import { enqueueLaunch, getActiveJob } from './launchJobs.js';
import { DEFAULT_FEEDS, VISYMO_FEED_ID, VISYMO_PRESET_MARKER, missingFeedConfig } from './launchConfig.js';
import { CATEGORY_PRESET_MATCH, CATEGORY_LABEL, GEO_TEMPLATES, classifyCategory } from './launchClassify.js';
import { DEFAULT_AI_CREATIVE_INSTRUCTIONS } from './launchConfig.js';
import { pingFacebook } from './skalioClient.js';
import { buildUsageReport, startTokenSampler } from './tokenMonitor.js';
import { installBoundedDispatcher, startOutboundLogger } from './httpClient.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Admins who can see the live token-usage dashboard (mat by default). Comma-separated usernames.
const ADMIN_USERS = (process.env.ADMIN_USERS || 'mat').split(',').map((s) => s.trim()).filter(Boolean);
// AI Expansion is in test — restricted to these users until enabled for everyone.
// AI Expansion is open to everyone. Set EXPANSION_USERS in the env to restrict it to a list again.
const EXPANSION_USERS = (process.env.EXPANSION_USERS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const canExpand = (sub) => EXPANSION_USERS.length === 0 || EXPANSION_USERS.includes(String(sub || '').toLowerCase());
// Video Expansion is the only sub-option still restricted (paid renders in test). Override via VIDEO_USERS.
const VIDEO_USERS = (process.env.VIDEO_USERS || 'mat,tale').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const canVideo = (sub) => VIDEO_USERS.includes(String(sub || '').toLowerCase());
const app = express();
app.use(express.json({ limit: '25mb' })); // large AI-launch batches (items + fix creatives)

// ---- auth ----
// The "site is down" page shown to anyone not on the SITE_USERS allow-list. Plain, unbranded, real 503.
const UNAVAILABLE_HTML = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>503 Service Unavailable</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;color:#222;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
main{text-align:center;padding:24px}h1{font-size:28px;font-weight:600;margin:0 0 10px}p{margin:0;color:#666;font-size:15px}</style></head>
<body><main><h1>503 Service Unavailable</h1><p>The server is temporarily unable to handle your request. Please try again later.</p></main></body></html>`;
app.get('/unavailable', (req, res) => res.status(503).set('Cache-Control', 'no-store').type('html').send(UNAVAILABLE_HTML));

app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  // Not on the allow-list -> "site down", whatever the password (a wrong-password message would show it works).
  if (!siteAllowed(username)) return res.status(503).json(UNAVAILABLE);
  const user = verifyCredentials(username, password);
  if (!user) return res.status(401).json({ error: 'Invalid username or password' });
  res.json({ token: issueSession(user), user });
});

app.get('/api/me', requireAuth, (req, res) => {
  res.json({ username: req.user.sub, displayName: req.user.name, isAdmin: ADMIN_USERS.includes(req.user.sub) });
});

// Live token-usage / pool-health dashboard — ADMIN (mat) only. Reads in-memory rate-limiter state;
// makes NO Skalio API calls, so polling it adds zero load to the API.
app.get('/api/admin/token-usage', requireAuth, (req, res) => {
  if (!ADMIN_USERS.includes(req.user.sub)) return res.status(403).json({ error: 'forbidden' });
  res.json(buildUsageReport());
});

// ---- suggestions (read-only) ----
app.get('/api/suggestions', requireAuth, async (req, res) => {
  try { res.json(await computeSuggestions(req.user.sub)); }
  catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

// ---- manual test run: dry-run, reports to Telegram, NO API writes ----
app.post('/api/bot/test-run', requireAuth, async (req, res) => {
  try {
    const r = await runForUser(req.user.sub, { modeOverride: 'test', force: true, trigger: 'manual' });
    res.json({ counts: r.counts, actionable: r.actionable, total: r.total, sentToTelegram: r.sentToTelegram, report: r.report });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

// ---- audit log (recent bot activity) ----
app.get('/api/bot/log', requireAuth, (req, res) => {
  res.json({ log: getLog(req.user.sub).slice(0, 30) });
});

// ---- rules ----
app.get('/api/rules', requireAuth, (req, res) => {
  const state = getState(req.user.sub);
  res.json({ rules: state.rules, bot: state.bot, ruleTypes: RULE_TYPES, vocab: { metrics: METRICS, ops: OPS, actions: ACTIONS } });
});

app.put('/api/rules', requireAuth, (req, res) => {
  const rules = req.body?.rules;
  if (!Array.isArray(rules)) return res.status(400).json({ error: 'rules must be an array' });
  res.json(saveRules(req.user.sub, rules));
});

app.post('/api/rules/reset', requireAuth, (req, res) => {
  res.json(resetRules(req.user.sub));
});

// ---- bot mode (off | test | live) + emergency stop ----
app.put('/api/bot-settings', requireAuth, (req, res) => {
  const { mode, emergencyStop } = req.body || {};
  const patch = {};
  if (mode !== undefined) patch.mode = mode;
  if (emergencyStop !== undefined) patch.emergencyStop = emergencyStop;
  res.json(saveBot(req.user.sub, patch));
});

// ---- settings (telegram + check schedule) ----
app.get('/api/settings', requireAuth, (req, res) => {
  const state = getState(req.user.sub);
  let tg = state.settings.telegram;
  if (!tg.code) {
    const code = `u${randomBytes(5).toString('hex')}`;
    tg = saveSettings(req.user.sub, { telegram: { ...tg, code } }).settings.telegram;
  }
  res.json({
    schedule: state.settings.schedule,
    telegram: {
      connected: tg.connected, chatId: tg.chatId, username: tg.username || '',
      botConfigured: botConfigured(),
      link: botConfigured() ? deepLink(tg.code) : '',
    },
  });
});

app.put('/api/settings', requireAuth, (req, res) => {
  const saved = saveSettings(req.user.sub, { schedule: (req.body || {}).schedule }).settings;
  res.json({ schedule: saved.schedule });
});

app.post('/api/settings/telegram-connect', requireAuth, async (req, res) => {
  if (!botConfigured()) return res.status(400).json({ error: 'No team bot configured on the server.' });
  const tg = getState(req.user.sub).settings.telegram;
  const username = (req.body?.username || tg.username || '').replace(/^@/, '').trim();
  try {
    const chatId = await findChat({ code: tg.code, username });
    if (!chatId) return res.status(404).json({ error: 'No message found yet. In Telegram, open the bot and send /start (or press Start), then click Finish connecting. If you added a username, make sure it matches your Telegram @username.' });
    saveSettings(req.user.sub, { telegram: { connected: true, chatId, code: tg.code, username } });
    await sendTelegram(chatId, '✅ Connected to Skalio Optimizer. You will get campaign updates here.');
    res.json({ connected: true, chatId });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

app.post('/api/settings/telegram-test', requireAuth, async (req, res) => {
  const { telegram } = getState(req.user.sub).settings;
  if (!telegram.connected || !telegram.chatId) return res.status(400).json({ error: 'Connect Telegram first.' });
  try {
    await sendTelegram(telegram.chatId, '🔔 Test from Skalio Optimizer — alerts are working.');
    res.json({ ok: true });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

app.post('/api/settings/telegram-disconnect', requireAuth, (req, res) => {
  const { code } = getState(req.user.sub).settings.telegram;
  saveSettings(req.user.sub, { telegram: { connected: false, chatId: '', code } });
  res.json({ connected: false });
});

// ---- AI Launch (bulk from competitor) ----
// Auto presets are PER FEED and PER BID-STRATEGY. A preset matches a (feed, category, strategy) when its
// name, with spaces/dashes stripped, STARTS with the feed marker AND contains the strategy token AND a
// category fragment. The strategy token is "troas100" (Target ROAS) or "lc" (Lowest Cost):
//   Target ROAS:  "MM -5$ - Troas100 - Housing - Schedule"     (marker "mm", token "troas100")
//   Lowest Cost:  "MM -1$ - LC - Housing - Schedule"           (marker "mm", token "lc")
// The two token sets are mutually exclusive (a Troas100 name never contains "lc" and vice versa), so the
// Bid Strategy selector cleanly switches which preset set is used without colliding.
const normName = (s) => (s || '').toLowerCase().replace(/[\s\-_.]/g, '');
// Strategy token must be a STANDALONE segment (not a substring) so the short "lc" can't accidentally hit
// an unrelated preset (e.g. "MM Calculator …" contains "lc" inside "calc"). We split the name on
// spaces/dashes/underscores/dots and require an exact token match.
const nameTokens = (s) => (s || '').toLowerCase().replace(/[\s\-_.]+/g, ' ').trim().split(' ');
const FEED_MARKER = { mine: 'mm', tarzo: 'tz', predicto: 'prd', [VISYMO_FEED_ID]: VISYMO_PRESET_MARKER };
const strategyToken = (strategy) => (strategy === 'lc' ? 'lc' : 'troas100');
function matchPreset(presets, feed, cat, strategy = 'troas') {
  const marker = FEED_MARKER[feed];
  if (!marker) return null;
  const token = strategyToken(strategy);
  const words = (CATEGORY_PRESET_MATCH[cat] || []).map(normName);
  return presets.find((x) => {
    const n = normName(x.name);
    return n.startsWith(marker) && nameTokens(x.name).includes(token) && words.some((w) => n.includes(w));
  }) || null;
}

// Per-feed preset map: { mine: {none,credit,employment,housing}, tarzo: {...} }. Auto mode matches each
// feed's own MM/TZ Troas100 [category] preset by name — a missing one stays null and that feed HARD-SKIPS
// at launch (no fallback). Static mode applies one explicitly-chosen preset to every feed+category.
const PRESET_FEEDS = ['mine', 'tarzo', 'predicto', VISYMO_FEED_ID];
const blankCats = () => ({ none: null, credit: null, employment: null, housing: null });
async function buildPresetMap({ client, user, presetMode, presetId, bidStrategyByFeed = {} }) {
  const map = {}; for (const f of PRESET_FEEDS) map[f] = blankCats();
  const stratFor = (feed) => (bidStrategyByFeed[feed] === 'lc' ? 'lc' : 'troas');   // per-feed Bid Strategy (default troas)
  let presets = [];
  // listPresets uses the public API when there's no old-api token, so don't gate on skalioUserId.
  try { presets = await client.listPresets(user?.skalioUserId, 'ai'); } catch (e) { console.warn('[presets]', e.message); }

  if (presetMode === 'auto') {
    for (const feed of PRESET_FEEDS) for (const cat of Object.keys(blankCats())) {
      const p = matchPreset(presets, feed, cat, stratFor(feed));
      if (p) map[feed][cat] = { presetId: p.id, presetData: p.feeds };
    }
    return map;
  }
  // static: one chosen preset applied to every feed+category (must be one they own).
  let chosen = null;
  if (presetId) { const p = presets.find((x) => x.id === presetId); if (p) chosen = { presetId: p.id, presetData: p.feeds }; }
  for (const feed of PRESET_FEEDS) for (const cat of Object.keys(blankCats())) map[feed][cat] = chosen;
  return map;
}

async function resolveCreatives({ client, user, creativeMode, creativePresetId }) {
  // 'general' is our synthetic reference-template option; its creatives are built
  // per-item from the campaign images, not from a Skalio preset.
  if (creativeMode !== 'ai' || !creativePresetId || creativePresetId === 'general' || creativePresetId === 'prompts' || !user?.skalioUserId) return [];
  try {
    const presets = await client.listPresets(user.skalioUserId, 'ai-creative');
    return presets.find((x) => x.id === creativePresetId)?.feeds?.creatives || [];
  } catch { return []; }
}

// --- Shared facets cache (competitor + language dropdowns) ---
// Skalio's grouped public /ads-spy facets take 90s+ and frequently time out for skl_live-only buyers,
// leaving the competitor/language dropdowns empty. Facets are GLOBAL catalog data (same for everyone),
// so we cache one shared copy: a fresh hit is instant; a stale hit serves immediately and refreshes in
// the background; and a boot/interval warmer fills it via a shared OLD-API buyer (mat) whose facets
// endpoint is fast and reliable — so New-API-only buyers always get a populated dropdown from cache.
const FACETS_TTL_MS = Number(process.env.FACETS_CACHE_TTL_MS) || 20 * 60 * 1000;
let FACETS_CACHE = { at: 0, data: null };   // { feedProviders:[{name,count}], languages:[{name,count}] }
let FACETS_INFLIGHT = null;
const ymdTZ = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);

async function refreshFacets(client) {
  if (FACETS_INFLIGHT) return FACETS_INFLIGHT;   // dedupe concurrent refreshes (the call is slow)
  FACETS_INFLIGHT = (async () => {
    try {
      // 2-day window: fewer rows to group = faster + far less likely to time out (counts are only for the dropdown).
      const end = new Date(); const start = new Date(end.getTime() - 2 * 86400000);
      const f = await client.adSpyFacets({ date: `${ymdTZ(start)},${ymdTZ(end)}` });
      const data = {
        feedProviders: (f.feedProviders?.items || []).map((x) => ({ name: x.name, count: x.count })),
        languages: (f.languages?.items || []).map((x) => ({ name: x.name, count: x.count })),
      };
      if (data.feedProviders.length || data.languages.length) FACETS_CACHE = { at: Date.now(), data };   // never cache an empty (failed) result
      return FACETS_CACHE.data;
    } catch (e) { console.warn('[facets refresh]', e.message); return FACETS_CACHE.data; }
    finally { FACETS_INFLIGHT = null; }
  })();
  return FACETS_INFLIGHT;
}

// Serve facets: fresh from cache; else stale-now + background refresh; else (cold) wait for one fetch.
async function getFacets(client) {
  const fresh = FACETS_CACHE.data && (Date.now() - FACETS_CACHE.at < FACETS_TTL_MS);
  if (fresh) return FACETS_CACHE.data;
  if (FACETS_CACHE.data) { refreshFacets(client).catch(() => {}); return FACETS_CACHE.data; }   // stale-while-revalidate
  try { await refreshFacets(client); } catch { /* */ }
  return FACETS_CACHE.data || { feedProviders: [], languages: [] };
}

// Keep the shared cache warm via mat's OLD-API facets (fast + reliable) so New-API-only buyers never
// hit a cold/slow fetch. Fire shortly after boot, then on an interval.
const FACETS_WARM_USER = process.env.SHARED_OLDAPI_USER || 'mat';
async function warmFacets() {
  try { await refreshFacets(buildClient(FACETS_WARM_USER)); } catch (e) { console.warn('[facets warm]', e.message); }
}
setTimeout(warmFacets, 5000);
setInterval(warmFacets, Math.max(60000, FACETS_TTL_MS - 60000));

app.get('/api/launch/options', requireAuth, async (req, res) => {
  try {
    const client = buildClient(req.user.sub);
    const ymd = ymdTZ;
    // Facets feed only the filter-dropdown counts — never let a slow/failed facets call 502 the whole
    // launch screen. Served from the shared cache (warmed via mat's fast OLD-API), so New-API-only
    // buyers get a populated dropdown even when their own public facets call would time out.
    const facetsData = await getFacets(client);
    let channels = {};
    try { channels = await client.freeChannelsCount(); } catch (e) { console.warn('[channels]', e.message); }
    // Channel counts are the same for every buyer (shared/public info). New-API-only buyers have no
    // old-api token, so fall back to a shared buyer's old-api token (mat) to fetch them.
    if (!channels || !Object.keys(channels).length) {
      const sharedUser = process.env.SHARED_OLDAPI_USER || 'mat';
      try { channels = await buildClient(sharedUser).freeChannelsCount(); } catch (e) { console.warn('[channels shared]', e.message); }
    }
    const LAUNCH_FEEDS = ['predicto', 'mine', 'tarzo', VISYMO_FEED_ID]; // publishable feeds
    // Per-feed preset coverage, computed for BOTH bid strategies. A category counts as covered only when
    // ALL feeds (MM/TZ/PRD) have a matching preset for that strategy, since launches are split per feed
    // and each feed needs its own preset. presetCoverage = Troas100 (back-compat); presetCoverageLC = LC.
    const user = getUserByUsername(req.user.sub);
    const cats = ['none', 'credit', 'employment', 'housing'];
    const presetCoverage = { none: false, credit: false, employment: false, housing: false };       // Troas100, all feeds (back-compat)
    const presetCoverageLC = { none: false, credit: false, employment: false, housing: false };     // LC, all feeds (back-compat)
    // Per-feed, per-strategy coverage so the UI can show the right ✓/✗ when each feed has its own Bid Strategy.
    const presetCoverageByFeed = {};
    for (const feed of PRESET_FEEDS) presetCoverageByFeed[feed] = { troas: {}, lc: {} };
    try {
      const presets = await client.listPresets(user?.skalioUserId, 'ai');
      for (const cat of cats) {
        presetCoverage[cat] = PRESET_FEEDS.every((feed) => !!matchPreset(presets, feed, cat, 'troas'));
        presetCoverageLC[cat] = PRESET_FEEDS.every((feed) => !!matchPreset(presets, feed, cat, 'lc'));
        for (const feed of PRESET_FEEDS) {
          presetCoverageByFeed[feed].troas[cat] = !!matchPreset(presets, feed, cat, 'troas');
          presetCoverageByFeed[feed].lc[cat] = !!matchPreset(presets, feed, cat, 'lc');
        }
      }
    } catch (e) { console.warn('[preset-coverage]', e.message); }
    res.json({
      feedProviders: facetsData.feedProviders || [],
      languages: facetsData.languages || [],
      feeds: LAUNCH_FEEDS.map((name) => ({ name, channels: Number(channels?.[name] ?? channels?.data?.[name] ?? 0) })),
      presetCoverage,
      presetCoverageLC,
      presetCoverageByFeed,
      // fixed geo templates (country-code lists) so the Custom geo builder can offer them
      geoTemplates: Object.fromEntries(Object.entries(GEO_TEMPLATES).filter(([, v]) => Array.isArray(v))),
    });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

// Feed discovery. Skalio's `feed` field is not a fixed enum — it's whatever feeds THIS token can
// publish to — so the only authoritative source for a new feed's id + domains is the account itself.
// GET /api/launch/feeds                 -> the feeds this buyer can launch on
// GET /api/launch/feeds?domains=<feed>  -> valid landing domains for that feed
app.get('/api/launch/feeds', requireAuth, async (req, res) => {
  try {
    const client = buildClient(req.user.sub);
    const feed = (req.query.domains || '').toString().trim();
    res.json(feed ? { feed, domains: await client.listFeedDomains(feed) } : { feeds: await client.listFeeds() });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

app.get('/api/launch/presets', requireAuth, async (req, res) => {
  const user = getUserByUsername(req.user.sub);
  // listPresets uses the public API for New-API-only buyers; never 502 the dashboard — the launch
  // still works with the default preset, so degrade to an empty list on any failure.
  try {
    const client = buildClient(req.user.sub);
    const presets = await client.listPresets(user?.skalioUserId, 'ai');
    res.json({ presets: presets.map((p) => ({ id: p.id, name: p.name })) });
  } catch (e) { console.warn('[launch/presets]', e.message); res.json({ presets: [] }); }
});

app.get('/api/launch/creative-presets', requireAuth, async (req, res) => {
  const user = getUserByUsername(req.user.sub);
  try {
    const client = buildClient(req.user.sub);
    const presets = await client.listPresets(user?.skalioUserId, 'ai-creative');
    res.json({ presets: presets.map((p) => ({ id: p.id, name: p.name })) });
  } catch (e) { console.warn('[launch/creative-presets]', e.message); res.json({ presets: [] }); }
});

// Live API status for the launch screen — NO outbound health pings.
// Health pings (pingOldApi/pingNewApi/pingFacebook) were raw fetches the status bar polled constantly
// for every open tab; when one hung, its socket was abandoned, and those leaked sockets eventually
// exhausted the outbound connection pool until every Skalio call timed out (fixed only by a restart).
// So we DROPPED the pings entirely: this endpoint returns static "up" without touching Skalio/Facebook.
// Real health is observable through actual preview/launch behaviour + the Token Monitor.
app.get('/api/launch/status', requireAuth, (req, res) => {
  const ok = { ok: true, static: true };
  res.json({ skalioOld: ok, skalioNew: ok, facebook: ok, checkedAt: new Date().toISOString() });
});

// Preview runs as a BACKGROUND job: scanning 100-200 keywords (one ad-spy call each + optional
// vision scans) can take minutes and would blow the proxy timeout if done in the request. Returns
// instantly; the UI polls GET /api/launch/preview/status, which streams partial items + progress
// and SURVIVES a page refresh (the job lives here, keyed per user).
const previewJobs = new Map();   // username -> preview job

app.post('/api/launch/preview', requireAuth, async (req, res) => {
  const username = req.user.sub;
  const params = req.body || {};
  if (!Array.isArray(params.feeds) || !params.feeds.length) return res.status(400).json({ error: 'Select at least one feed to publish.' });
  let client;
  try { client = buildClient(username); } catch (e) { return res.status(e.status || 500).json({ error: e.message }); }
  // Pressing Preview force-refreshes this buyer's presets cache, so a just-created MM/TZ/PRD preset is
  // picked up by the next preset-coverage check and the launch — without waiting out the cache TTL.
  try { client.bustPresetsCache(getUserByUsername(username)?.skalioUserId); } catch { /* */ }
  const launched = getLaunchedKeywords(username);
  const total = Math.max(1, Math.min(Number(params.quantity) || 1, 200));

  const job = {
    status: 'running', phase: 'scanning', total, found: 0, scanned: 0,
    articlesDone: 0, articlesTotal: 0,
    items: [], stats: {}, blocked: [], duplicates: [], categoryCounts: null,
    perCampaignDaily: 0, totalDailyBudget: 0, error: null,
    startedAt: new Date().toISOString(), finishedAt: null,
  };
  previewJobs.set(username, job);

  (async () => {
    try {
      const r = await previewBatch(client, params, {
        launched,
        onProgress: (items, stats) => { job.items = items; job.stats = stats; job.found = items.length; job.scanned = stats?.scanned || 0; },
        onPhase: (phase, articlesTotal) => { job.phase = phase; if (phase === 'articles') { job.articlesTotal = articlesTotal || 0; job.articlesDone = 0; } },
        onArticleTick: (doneCount) => { job.articlesDone = doneCount; },
      });
      Object.assign(job, {
        items: r.items, stats: r.stats, blocked: r.blocked, duplicates: r.duplicates,
        categoryCounts: r.categoryCounts, perCampaignDaily: r.perCampaignDaily, totalDailyBudget: r.totalDailyBudget,
        found: r.items.length, status: 'done', phase: 'done', finishedAt: new Date().toISOString(),
      });
    } catch (e) {
      job.status = 'error'; job.error = e.message; job.finishedAt = new Date().toISOString();
    }
    // keep the finished job around briefly so the UI can read the final result, then drop it
    setTimeout(() => { if (previewJobs.get(username) === job) previewJobs.delete(username); }, 300000).unref?.();
  })();

  res.json({ started: true, total });
});

app.get('/api/launch/preview/status', requireAuth, (req, res) => {
  res.json({ job: previewJobs.get(req.user.sub) || null });
});

app.post('/api/launch/run', requireAuth, async (req, res) => {
  try {
    const client = buildClient(req.user.sub);
    const user = getUserByUsername(req.user.sub);
    const body = req.body || {};
    const items = body.items || [];
    if (!items.length) return res.status(400).json({ error: 'No campaigns to launch.' });

    const customPreset = body.presetMode === 'custom';
    // Refuse rather than launch a feed whose account-specific config is still blank — a missing
    // domain or pixel would silently send real spend to the wrong place.
    for (const f of (body.feeds || DEFAULT_FEEDS)) {
      const miss = missingFeedConfig(f, { customPreset });
      if (miss.length) {
        return res.status(400).json({ error: `${f} is not configured yet — fill in ${miss.join(' and ')} in server/launchConfig.js. Use GET /api/launch/feeds to look up the feed id and its domains.` });
      }
    }
    // Per-feed Bid Strategy: { mine:'troas'|'lc', tarzo:..., predicto:... } — drives Auto preset selection per feed.
    const bidStrategyByFeed = (body.bidStrategyByFeed && typeof body.bidStrategyByFeed === 'object') ? body.bidStrategyByFeed : {};
    const presetForCategory = customPreset ? {} : await buildPresetMap({ client, user, presetMode: body.presetMode || 'auto', presetId: body.presetId, bidStrategyByFeed });
    const creatives = await resolveCreatives({ client, user, creativeMode: body.creativeMode, creativePresetId: body.creativePresetId });

    // Prompts used as IMAGE REFERENCE: each chosen prompt's preview image goes to the AI as the reference
    // (uploaded to the Skalio file manager once, then reused forever). Resolved before anything is
    // recorded, so a failure here launches nothing.
    let creativeRefImages;
    if (body.creativeMode === 'ai' && body.creativePreset === 'prompts' && body.promptUse === 'reference') {
      const { refs, failed } = await resolvePromptRefs(client, body.creativePromptIds);
      if (failed.length) console.warn(`[prompt refs] ${failed.length} skipped: ${failed.map((f) => `${f.name || f.id} (${f.error})`).join('; ')}`);
      if (!refs.length) {
        return res.status(400).json({ error: `None of the chosen prompts could be used as a reference image${failed.length ? ` — ${failed.map((f) => `${f.name || f.id}: ${f.error}`).join('; ')}` : ' — choose at least one prompt'}.` });
      }
      creativeRefImages = refs.map((r) => ({ url: r.url, instructions: r.instructions }));   // per-prompt instructions (plain vs photo background)
      console.log(`[prompt refs] ${refs.map((r) => `${r.name || r.id}=${r.kind}-bg`).join(', ')}`);
    }

    // Per-feed launch counts: each feed launches only the FIRST N previewed keywords (top-N by rank).
    // A keyword at index i launches to feed f only when i < launchCountByFeed[f] (no/blank cap = all).
    // ALL items are still recorded as launched below (dedupe), even ones a feed didn't take — so nothing
    // re-surfaces in a future preview regardless of the per-feed counts.
    const feedsSel = body.feeds || DEFAULT_FEEDS;
    const launchCountByFeed = (body.launchCountByFeed && typeof body.launchCountByFeed === 'object') ? body.launchCountByFeed : {};
    items.forEach((it, i) => {
      it.launchFeeds = feedsSel.filter((f) => {
        const cap = Number(launchCountByFeed[f]);
        return Number.isFinite(cap) ? i < cap : true;   // blank/invalid cap = launch all
      });
    });

    // Record dedupe UPFRONT so a refresh immediately shows different campaigns and a
    // second batch can't re-launch these. Failed/skipped ones are un-recorded as they go.
    // CSV launches pass skipDedupe (the rows are deliberate, pre-reviewed) — don't touch dedupe.
    const skipDedupe = !!body.skipDedupe;
    if (!skipDedupe) recordLaunchedKeywords(req.user.sub, items.map((x) => x.sourceKey || x.keyword));   // dedupe by stable source key, not the editable keyword

    const username = req.user.sub;
    // Clear the finished preview job so the just-launched items don't resurrect when you navigate back to
    // AI launch (the job otherwise lingers ~5 min). CSV launches don't use a preview, so leave theirs.
    if (!skipDedupe) { try { previewJobs.delete(username); } catch { /* */ } }
    // Unique launch tag — written into EVERY launched feed's campaign note so we can later find exactly
    // this launch's campaigns via campaign-logs `search` (the ai-campaigns response times out, so we can't
    // rely on processIds). The user's visible per-feed notes (for History display) stay clean.
    // Compact, opaque tracking tag written into each campaign note (searched later via campaign-logs).
    // Uniqueness = base36 ms timestamp + 2 random chars; the short "agx" prefix is just a recognizable
    // marker (the FULL string is what we search, so it never collides with real note/keyword text).
    // e.g. "agxmqo93wnuab" (~13 chars) vs the old "agrslnch-…" (~21).
    const launchTag = `agx${Date.now().toString(36)}${Math.random().toString(36).slice(2, 4)}`;
    const displayNotesByFeed = (body.notesByFeed && typeof body.notesByFeed === 'object') ? body.notesByFeed : {};
    const launchFeeds = body.feeds || DEFAULT_FEEDS;
    const taggedNotesByFeed = {};
    for (const f of launchFeeds) taggedNotesByFeed[f] = `${(displayNotesByFeed[f] || '').trim()} ${launchTag}`.trim();

    // Record Launch History RIGHT NOW (on click), NOT when the job finishes. Recording on done was
    // unreliable: adding a second batch to a running job overwrites the job's onDone hook, so only the
    // last batch was ever recorded (and it absorbed the combined count) — earlier batches were lost.
    // Recording here means every click is its own entry with its own note. Counts are computed from the
    // items we're about to launch (campaigns = per-item feeds × languages); launched is optimistic.
    try {
      const langCount = Math.max(1, launchLanguageSet(body.language, body.extraLanguages).length);
      const feedsSelLocal = body.feeds || DEFAULT_FEEDS;
      const expectedTotal = items.reduce((s, it) => s + (Array.isArray(it.launchFeeds) ? it.launchFeeds.length : feedsSelLocal.length), 0) * langCount;
      const categoryCounts = items.reduce((acc, it) => { const c = it.category || 'none'; acc[c] = (acc[c] || 0) + 1; return acc; }, {});
      appendLaunchHistory(username, {
        date: new Date().toISOString(),
        launchNote: (body.launchNote || '').toString().slice(0, 2000),
        feeds: launchFeeds,
        notesByFeed: displayNotesByFeed,   // CLEAN notes for display (tag is only in the sent campaign note)
        launchTag,                         // breadcrumb to find this launch's campaigns later (Get Data)
        launched: expectedTotal, total: expectedTotal, categoryCounts,
        source: body.skipDedupe ? 'csv' : 'preview',
      });
    } catch (e) { console.warn('[launch history]', e.message); }

    const ctx = {
      opts: {
        buyer: user.buyerCode, notes: body.notes,
        notesByFeed: taggedNotesByFeed,   // per-feed campaign notes WITH the launch tag appended (sent to Skalio)
        keywordProvider: body.keywordProvider, textTemplate: body.textTemplate,
        creativeMode: body.creativeMode || 'manual', creatives, articleMode: body.articleMode || 'ai',
        articleModeByFeed: body.articleModeByFeed || null,   // per-feed AI/manual article (overrides articleMode)
        creativePreset: body.creativePreset, introText: body.introText, aspectRatio: body.aspectRatio,
        creativePrompts: Array.isArray(body.creativePrompts) ? body.creativePrompts : undefined,   // prompts-mode: chosen prompt instructions
        creativeRefImages,                                                    // prompts-mode (reference): file-manager URLs of the chosen previews
        cta: typeof body.cta === 'string' ? body.cta.trim().slice(0, 40) : '', // image button label ("Learn More" / "Read More" / custom)
        customPreset,                                                          // Custom Preset: no-preset launch (per-feed bid/budget + hardcoded fields)
        customByFeed: customPreset && body.customByFeed && typeof body.customByFeed === 'object' ? body.customByFeed : undefined,

        textSource: body.textSource === 'keyword' ? 'keyword' : 'reference',   // AI-creative text source (default reference)
        apiVersion: body.apiVersion === 'v1' ? 'v1' : 'v2',                     // V1 = public API, V2 = internal (default)
        creativeInstructions: body.creativeInstructions || getState(req.user.sub).settings.aiCreativeInstructions || '',
        tarzoDomain: body.tarzoDomain,   // selected Tarzo landing domain ('' / 'auto' = rotate)
        mineDomain: body.mineDomain, predictoDomain: body.predictoDomain,   // 'auto' = rotate per feed
        mineStyle: body.mineStyle, mineAdsCategory: body.mineAdsCategory,   // Mine landing style + ads category
        geoMode: body.geoMode,   // UI geo selection — a fixed template is authoritative for the scrape language
        customGeo: Array.isArray(body.customGeo) ? body.customGeo : undefined,   // Custom geo country codes (needed for CSV, which has no preview to bake them into items)
      },
      presetFor: presetForCategory, language: launchLanguage(body.language), feeds: body.feeds || DEFAULT_FEEDS,
      // Target launch languages = scrape language + "Also launch in" extras (deduped, normalized).
      // Empty extras = single-language launch (unchanged). Each campaign launches once per language.
      languages: launchLanguageSet(body.language, body.extraLanguages),
    };
    const hooks = {
      onFailed: (kw) => { if (skipDedupe) return; try { removeLaunchedKeywords(username, [kw]); } catch { /* */ } },
      // Capture manual-article landing URLs as they launch (for Auto Open Articles warm-up).
      onWarmArticles: (list) => { try { recordWarmArticles(username, list); } catch { /* */ } },
      onDone: (job) => {
        appendLaunchLog(username, {
          ts: new Date().toISOString(),
          filters: { feedProvider: body.feedProvider, language: body.language, mediaType: body.mediaType || 'both' },
          launched: job.launched, total: job.total, categoryCounts: job.categoryCounts,
          results: (job.results || []).map((x) => ({ keyword: x.keyword, category: x.category, ok: x.ok, error: x.error || x.skipped })),
        });
        // NOTE: Launch History is now recorded UP FRONT (on click, above), not here — so adding a second
        // batch to a running job no longer overwrites/loses the first batch's history entry.
        const tg = getState(username).settings.telegram;
        if (tg.connected && tg.chatId) { sendTelegram(tg.chatId, launchReport(job, body)).catch((e) => console.warn('[launch tg]', e.message)); }
      },
    };

    // fire-and-return: enqueue runs in the background; UI polls /job/active
    enqueueLaunch(username, client, items, ctx, hooks, undefined, { concurrency: body.concurrency });
    const tg = getState(username).settings.telegram;
    if (tg.connected && tg.chatId) { sendTelegram(tg.chatId, `🚀 Launch started: ${items.length} campaign(s)…`).catch(() => {}); }
    res.json({ started: true, total: items.length, job: getActiveJob(username) });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

// Skip campaign(s): record the keyword(s) as launched so they're treated as duplicates and
// won't reappear on a refresh — without launching anything.
// Per-card geo: a preview card switched to "AI target (from keyword)" asks for its own countries.
// Same model + cache the preview uses when AI geo is chosen launch-wide.
app.post('/api/launch/geo-ai', requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const keyword = String(b.keyword || '').trim();
    if (!keyword) return res.status(400).json({ error: 'keyword required' });
    const language = launchLanguage(b.language).split(' - ')[0];
    const countries = await geoForKeyword(keyword, { language, category: b.category || 'none' });
    res.json({ countries });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

app.post('/api/launch/skip', requireAuth, (req, res) => {
  const b = req.body || {};
  const keywords = Array.isArray(b.keywords) ? b.keywords : (b.keyword ? [b.keyword] : []);
  if (keywords.length) recordLaunchedKeywords(req.user.sub, keywords);
  res.json({ ok: true, skipped: keywords.length });
});

// Saved "General" AI-creative instructions, per buyer (server-side so they follow the
// login across machines). Empty stored value -> the code default.
app.get('/api/launch/ai-instructions', requireAuth, (req, res) => {
  const saved = getState(req.user.sub).settings.aiCreativeInstructions;
  res.json({ instructions: saved || DEFAULT_AI_CREATIVE_INSTRUCTIONS, isDefault: !saved });
});
app.put('/api/launch/ai-instructions', requireAuth, (req, res) => {
  const instructions = typeof req.body?.instructions === 'string' ? req.body.instructions : '';
  saveSettings(req.user.sub, { aiCreativeInstructions: instructions });
  res.json({ ok: true });
});

// ---- Prompt Library (GLOBAL, shared by all users) ----
// One shared store: every buyer reads/edits the same prompts + categories. Seed images are
// /prompts/.. URLs; user-added images are base64 data URLs. Saves are last-write-wins.
const MAX_PROMPT_IMG = 2;
function cleanPrompt(body = {}) {
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const category = (typeof body.category === 'string' && body.category.trim()) ? body.category.trim() : 'General';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  // Accept base64 data URLs (uploads) AND /prompts/.. seed URLs (so editing a seed keeps its image).
  let images = Array.isArray(body.images) ? body.images.filter((u) => typeof u === 'string' && (u.startsWith('data:image') || u.startsWith('/prompts/'))) : [];
  images = images.slice(0, MAX_PROMPT_IMG);
  return { text, category, name, images };
}
app.get('/api/prompts', requireAuth, (req, res) => {
  res.json(getPromptStore());
});
app.post('/api/prompts', requireAuth, (req, res) => {
  const p = cleanPrompt(req.body);
  if (!p.text) return res.status(400).json({ error: 'Prompt text is required.' });
  if (p.images.length < 1) return res.status(400).json({ error: 'At least 1 image is required (max 2).' });
  const store = getPromptStore();
  const entry = { id: `p_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, ...p, createdAt: new Date().toISOString() };
  const categories = [...new Set([...store.categories, p.category])].sort((a, b) => a.localeCompare(b));
  const saved = savePromptStore({ prompts: [...store.prompts, entry], categories });   // newest at the bottom
  res.json({ ok: true, prompt: entry, ...saved });
});
app.put('/api/prompts/:id', requireAuth, (req, res) => {
  const store = getPromptStore();
  const i = store.prompts.findIndex((x) => x.id === req.params.id);
  if (i === -1) return res.status(404).json({ error: 'Prompt not found.' });
  const p = cleanPrompt({ ...store.prompts[i], ...req.body });
  if (!p.text) return res.status(400).json({ error: 'Prompt text is required.' });
  if (p.images.length < 1) return res.status(400).json({ error: 'At least 1 image is required (max 2).' });
  const prompts = store.prompts.slice();
  prompts[i] = { ...store.prompts[i], ...p };
  const categories = [...new Set([...store.categories, p.category])].sort((a, b) => a.localeCompare(b));
  const saved = savePromptStore({ prompts, categories });
  res.json({ ok: true, prompt: prompts[i], ...saved });
});
app.delete('/api/prompts/:id', requireAuth, (req, res) => {
  const store = getPromptStore();
  const saved = savePromptStore({ prompts: store.prompts.filter((x) => x.id !== req.params.id), categories: store.categories });
  res.json({ ok: true, ...saved });
});
// Add a category up-front (so it shows as a filter even with 0 prompts yet).
app.post('/api/prompts/category', requireAuth, (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name) return res.status(400).json({ error: 'Category name is required.' });
  const store = getPromptStore();
  const categories = [...new Set([...store.categories, name])].sort((a, b) => a.localeCompare(b));
  const saved = savePromptStore({ prompts: store.prompts, categories });
  res.json({ ok: true, ...saved });
});
// Rename a category — also re-tags every prompt currently in it.
app.put('/api/prompts/category', requireAuth, (req, res) => {
  const from = typeof req.body?.from === 'string' ? req.body.from.trim() : '';
  const to = typeof req.body?.to === 'string' ? req.body.to.trim() : '';
  if (!from || !to) return res.status(400).json({ error: 'Both from and to are required.' });
  const store = getPromptStore();
  const prompts = store.prompts.map((p) => ((p.category || 'General') === from ? { ...p, category: to } : p));
  const categories = [...new Set(store.categories.map((c) => (c === from ? to : c)).concat(to))].sort((a, b) => a.localeCompare(b));
  const saved = savePromptStore({ prompts, categories });
  res.json({ ok: true, ...saved });
});
// Delete a category — prompts in it fall back to "General".
app.delete('/api/prompts/category/:name', requireAuth, (req, res) => {
  const name = req.params.name;
  const store = getPromptStore();
  const prompts = store.prompts.map((p) => ((p.category || 'General') === name ? { ...p, category: 'General' } : p));
  const categories = store.categories.filter((c) => c !== name);
  const saved = savePromptStore({ prompts, categories });
  res.json({ ok: true, ...saved });
});

// ---- AI Relaunch (New/public API only) ----
const relaunchJobs = new Map();   // username -> { status, total, done, results, startedAt, finishedAt }
// List green, Target-ROAS, 2+ day campaigns with their last-7-day + per-day data.
app.get('/api/relaunch/campaigns', requireAuth, async (req, res) => {
  try {
    const client = buildClient(req.user.sub);
    const lookbackDays = Math.min(365, Math.max(1, Number(req.query.days) || 30));
    console.log(`[relaunch] list request user=${req.user.sub} days=${lookbackDays}`);
    const campaigns = await listGreenCampaigns(client, { lookbackDays });
    console.log(`[relaunch] list done user=${req.user.sub} days=${lookbackDays} → ${campaigns.length} campaigns (ROI>=2%)`);
    res.json({ campaigns });
  } catch (e) { console.error(`[relaunch] list FAILED user=${req.user.sub}: ${e?.message}`); res.status(e.status || 502).json({ error: e.message }); }
});
// Run the selected relaunch actions as a BACKGROUND job (each duplicate clones ad sets/ads on
// Meta and can take a while — doing it inside the HTTP request hit the proxy timeout). Returns
// instantly; the UI polls GET /api/relaunch/status. body: { actions: [{ campaignId, name, mode }] }
app.post('/api/relaunch/run', requireAuth, async (req, res) => {
  const username = req.user.sub;
  const actions = Array.isArray(req.body?.actions) ? req.body.actions : [];
  const startTime = typeof req.body?.startTime === 'string' && req.body.startTime ? req.body.startTime : undefined;
  if (!actions.length) return res.status(400).json({ error: 'No campaigns selected.' });
  const existing = relaunchJobs.get(username);
  if (existing && existing.status === 'running') return res.status(409).json({ error: 'A relaunch is already running.' });
  let client;
  try { client = buildClient(username); } catch (e) { return res.status(500).json({ error: e.message }); }

  const job = { status: 'running', total: actions.length, done: 0, results: [], startedAt: new Date().toISOString(), finishedAt: null };
  relaunchJobs.set(username, job);

  (async () => {
    for (const a of actions) {
      const mode = a.mode === 'disable_relaunch' ? 'disable_relaunch' : 'relaunch';
      const base = { name: a.name || '', mode, campaignId: a.campaignId, at: new Date().toISOString() };
      try {
        const r = await relaunchCampaign(client, { campaignId: a.campaignId, name: a.name, disable: mode === 'disable_relaunch' }, { activate: true, startTime });
        job.results.push({ ...base, ok: true, newCampaignId: r.newCampaignId, newCampaignName: r.newCampaignName });
      } catch (e) {
        job.results.push({ ...base, ok: false, error: e.message });
      }
      job.done += 1;
    }
    job.status = 'done'; job.finishedAt = new Date().toISOString();
    try { appendRelaunchHistory(username, job.results); } catch { /* */ }
    // keep the finished job around briefly for the UI, then drop it
    setTimeout(() => { if (relaunchJobs.get(username) === job) relaunchJobs.delete(username); }, 120000).unref?.();
  })();

  res.json({ started: true, total: actions.length });
});
app.get('/api/relaunch/status', requireAuth, (req, res) => {
  const job = relaunchJobs.get(req.user.sub);
  res.json({ job: job || null });
});
app.get('/api/relaunch/history', requireAuth, (req, res) => {
  res.json({ history: getRelaunchHistory(req.user.sub) });
});

// ---- Auto Open Articles (warm the RSOC widget) ----
// Gathering URLs clone-templates every COMPLETED campaign in the range (can be 100s of reads, ~1-2
// min), so it runs as a BACKGROUND job: POST starts it, the UI polls status, then opens the URLs in
// real browser tabs (N at a time, auto-closing after a dwell) so each page's JS fires Google's widget.
const autoOpenJobs = new Map();   // username -> { status, urls, counts, error, startedAt, finishedAt }
const todayYmd = () => new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());

app.post('/api/auto-open/run', requireAuth, async (req, res) => {
  const username = req.user.sub;
  const b = req.body || {};
  const today = todayYmd();
  const from = (typeof b.from === 'string' && b.from) ? b.from : today;
  const to = (typeof b.to === 'string' && b.to) ? b.to : (from > today ? from : today);
  const existing = autoOpenJobs.get(username);
  if (existing && existing.status === 'running') return res.status(409).json({ error: 'Auto Open is already running.' });
  let client;
  try { client = buildClient(username); } catch (e) { return res.status(e.status || 500).json({ error: e.message }); }

  const job = { status: 'running', from, to, urls: [], counts: null, error: null, startedAt: new Date().toISOString(), finishedAt: null };
  autoOpenJobs.set(username, job);
  (async () => {
    try {
      const { urls, counts } = await gatherWarmUrls(client, username, { from, to });
      Object.assign(job, { urls, counts, status: 'done', finishedAt: new Date().toISOString() });
    } catch (e) {
      Object.assign(job, { status: 'error', error: e.message, finishedAt: new Date().toISOString() });
    }
    setTimeout(() => { if (autoOpenJobs.get(username) === job) autoOpenJobs.delete(username); }, 600000).unref?.();
  })();
  res.json({ started: true, from, to });
});

app.get('/api/auto-open/status', requireAuth, (req, res) => {
  res.json({ job: autoOpenJobs.get(req.user.sub) || null });
});

// Clear captured manual-article URLs (optional housekeeping; the warm-up doesn't require it).
app.post('/api/auto-open/clear', requireAuth, (req, res) => {
  const b = req.body || {};
  const range = (b.from || b.to) ? { from: b.from, to: b.to } : {};
  res.json(clearWarmArticles(req.user.sub, range));
});

// ---- Launch from a CSV (no ad-spy scan) ----
// Two modes:
//   fresh    — rows are { keyword, headline } fresh main keywords -> AI-article items (articleMode ai).
//   existing — rows are { keyword (exact article keyword), headline } -> resolve each to an EXISTING
//              article in the chosen feed via the SAME manual-article search the preview uses, and
//              attach it as a manual article. Returns loaded/notFound so the UI can show readiness.
// Builds the SAME `items` shape the preview produces, so the unchanged /api/launch/run path launches them.
const LANG_LONG = { EN: 'English', ES: 'Spanish', DE: 'German', FR: 'French', IT: 'Italian', PT: 'Portuguese' };
app.post('/api/launch/csv/prepare', requireAuth, async (req, res) => {
  try {
    const b = req.body || {};
    const mode = b.mode === 'existing' ? 'existing' : 'fresh';
    const feed = b.feed;
    const language = LANG_LONG[(b.language || 'EN').toUpperCase()] || (b.language || 'English');
    // "full" format (mat/tale, fresh only): each row may also carry pills | lang | geo overrides.
    const pillsOf = (v) => String(v || '').split('|').map((s) => s.trim()).filter(Boolean);
    const geoOf = (v) => String(v || '').split(',').map((s) => s.trim().toUpperCase()).filter((s) => /^[A-Z]{2}$/.test(s));
    const langOf = (v) => { const c = String(v || '').trim().toUpperCase(); return /^[A-Z]{2}$/.test(c) ? c : ''; };
    const rows = (Array.isArray(b.rows) ? b.rows : []).map((r) => ({
      keyword: String(r.keyword || '').trim(), headline: String(r.headline || '').trim(),
      pills: pillsOf(r.pills), csvLang: langOf(r.lang), csvGeo: geoOf(r.geo),
    })).filter((r) => r.keyword);
    if (!rows.length) return res.status(400).json({ error: 'No valid rows (need keyword;headline).' });
    if (mode === 'existing' && !feed) return res.status(400).json({ error: 'Select which feed the articles belong to.' });

    // Item shape mirrors a preview item (no images — creative comes from the chosen prompts).
    const mkItem = (keyword, headline, extra = {}) => ({
      keyword, sourceKey: keyword, bannerHeadline: headline || keyword,
      category: classifyCategory(keyword),
      competitors: 0, geo: [], images: [], fixCreatives: [], imageReview: [], imageCount: 0, fixedCount: 0,
      headline: '', primaryText: '', adHeadline: '', adPrimaryText: '',
      articleByFeed: null, articleModeByFeed: {}, ...extra,
    });

    // Special-category tally, so the modal can warn BEFORE launching that a category present in the
    // CSV has no matching preset — those rows are hard-skipped by launchOne (Auto preset mode), which
    // otherwise looks like "the CSV silently ignored my special categories".
    const tallyCategories = (list) => list.reduce((acc, it) => {
      const c = it.category || 'none'; acc[c] = (acc[c] || 0) + 1; return acc;
    }, { none: 0, credit: 0, employment: 0, housing: 0 });

    if (mode === 'fresh') {
      // Attach per-row overrides (pills/lang/geo) when present — the runner reads item.pills/csvLang/csvGeo.
      const items = rows.map((r) => mkItem(r.keyword, r.headline, {
        ...(r.pills.length ? { pills: r.pills } : {}),
        ...(r.csvLang ? { csvLang: r.csvLang } : {}),
        ...(r.csvGeo.length ? { csvGeo: r.csvGeo } : {}),
      }));
      return res.json({ mode, items, total: items.length, loaded: items.length, notFound: [], categoryCounts: tallyCategories(items) });
    }

    // existing: resolve each keyword to an article in the feed (sequential — gentle on the old API).
    const client = buildClient(req.user.sub);
    const items = []; const notFound = [];
    for (const r of rows) {
      let art = null;
      try {
        const results = (await client.searchArticles({ search: r.keyword, feed, language, limit: 10 })) || [];
        const exact = results.find((x) => (x.mainKeyword || '').trim().toLowerCase() === r.keyword.toLowerCase() || (x.headline || '').trim().toLowerCase() === r.keyword.toLowerCase());
        const a = exact || results[0];
        if (a) art = { articleId: a.articleId, articleName: a.headline, ...(a.articleUrl ? { articleUrl: a.articleUrl } : {}) };
      } catch { /* treated as not found */ }
      if (art && art.articleId) items.push(mkItem(r.keyword, r.headline, { articleByFeed: { [feed]: art }, articleModeByFeed: { [feed]: 'manual' } }));
      else notFound.push(r.keyword);
    }
    return res.json({ mode, feed, items, total: rows.length, loaded: items.length, notFound, categoryCounts: tallyCategories(items) });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

// ---- AI EXPANSION (mat/tale only, in test) ----
// Phase 1: source-campaign list + country breakdown + a probe that logs the API shapes we need for
// Phase 2. All responses are also logged ([expansion] …) so we can confirm every call from Render.
const expansionGate = (req, res, next) => canExpand(req.user.sub) ? next() : res.status(403).json({ error: 'forbidden' });

app.get('/api/expansion/campaigns', requireAuth, expansionGate, async (req, res) => {
  try {
    const client = buildClient(req.user.sub);
    // All three come from the UI filter row. Parsed so an explicit 0 is honoured (a plain `||` would
    // silently fall back to the default and make "0 days" / "0% ROI" impossible to select).
    const numOr = (v, dflt) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : dflt);
    const minDays = numOr(req.query.minDays, 2);
    const minRoi = numOr(req.query.minRoi, 0.20);   // ratio (0.20 = 20%); the UI sends percent/100
    const minCost = numOr(req.query.minCost, 0);
    const campaigns = await listExpandableCampaigns(client, { minDays, minRoi, minCost });
    // Auto-probe the TOP campaign (clone-template only — fast) so opening the screen surfaces the recon log.
    if (campaigns[0]) { try { await probeCampaign(client, { fbId: campaigns[0].fbId, uuid: campaigns[0].uuid, name: campaigns[0].name }); } catch (e) { EXP_LOG('auto-probe failed:', e?.message || e); } }
    res.json({ campaigns });
  } catch (e) { EXP_LOG('campaigns endpoint FAILED:', e?.message || e); res.status(e.status || 502).json({ error: e.message }); }
});

app.post('/api/expansion/breakdown', requireAuth, expansionGate, async (req, res) => {
  try {
    const b = req.body || {};
    const client = buildClient(req.user.sub);
    const r = await getCountryBreakdown(client, { fbId: b.fbId, startDate: b.startDate });
    res.json({ countries: r.countries || [], pending: !!r.pending });
  } catch (e) { EXP_LOG('breakdown endpoint FAILED:', e?.message || e); res.status(e.status || 502).json({ error: e.message }); }
});

app.post('/api/expansion/probe', requireAuth, expansionGate, async (req, res) => {
  try {
    const b = req.body || {};
    const client = buildClient(req.user.sub);
    await probeCampaign(client, { fbId: b.fbId, uuid: b.uuid, name: b.name });
    res.json({ ok: true, note: 'Probe logged to Render ([expansion] …).' });
  } catch (e) { EXP_LOG('probe endpoint FAILED:', e?.message || e); res.status(e.status || 502).json({ error: e.message }); }
});

// Source-campaign details for the Expand panel: original main keyword, related keywords, language.
app.post('/api/expansion/details', requireAuth, expansionGate, async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.fbId) return res.status(400).json({ error: 'fbId required' });
    const client = buildClient(req.user.sub);
    const tpl = await client.getCloneTemplate(b.fbId);
    res.json({
      mainKeyword: tpl?.mainKeyword || tpl?.vertical || (Array.isArray(tpl?.keywords) ? tpl.keywords[0] : '') || '',
      keywords: Array.isArray(tpl?.keywords) ? tpl.keywords : [],
      language: tpl?.language || '',
      articleTitle: tpl?.articleTitle || '',
    });
  } catch (e) { EXP_LOG('details endpoint FAILED:', e?.message || e); res.status(e.status || 502).json({ error: e.message }); }
});

// Fire expansions for ONE source campaign onto the SHARED launch queue (merges with any running launch).
app.post('/api/expansion/run', requireAuth, expansionGate, async (req, res) => {
  try {
    const b = req.body || {};
    const fbId = b.fbId;
    const username = req.user.sub;
    const selections = b.selections || {};
    // Video Expansion is gated: silently drop any video selection from a non-video user.
    if (selections.video && !canVideo(username)) delete selections.video;
    if (!fbId) return res.status(400).json({ error: 'fbId required' });
    const count = countExpansionTasks(selections);
    if (!count) return res.status(400).json({ error: 'No expansions selected.' });
    const client = buildClient(username);
    EXP_LOG('RUN fbId=', fbId, 'plannedCount=', count, 'selections=', JSON.stringify(selections));
    let tpl;
    try { tpl = await client.getCloneTemplate(fbId); }
    catch (e) { EXP_LOG('clone-template FAILED:', e?.message); return res.status(502).json({ error: 'Could not load campaign template: ' + e.message }); }
    // AI-regeneration expansions (creative/article/language/keyword-ai/angle) use one of the buyer's own
    // presets (so they inherit the correct budget/bid/pixel/placements). Match it by the campaign's feed +
    // its special category (from the clone) + the chosen bid strategy (Troas100 / LC) — same as AI launch.
    const sc = String(Array.isArray(tpl.specialCategory) ? tpl.specialCategory[0] : (tpl.specialCategory || '')).toUpperCase();
    const aiCat = sc.includes('EMPLOY') ? 'employment' : sc.includes('HOUS') ? 'housing' : (sc.includes('CREDIT') || sc.includes('FINANC')) ? 'credit' : 'none';
    const aiStrategy = (selections.bid?.strategy === 'target_roas') ? 'troas' : 'lc';
    let aiPresetId = null;
    try {
      const presets = await client.listPresets(getUserByUsername(username)?.skalioUserId, 'ai');
      aiPresetId = matchPreset(presets, tpl.feed, aiCat, aiStrategy)?.id || null;
    } catch (e) { EXP_LOG('AI preset lookup failed:', e?.message); }
    EXP_LOG(`AI preset: feed=${tpl.feed} cat=${aiCat} strat=${aiStrategy} → ${aiPresetId || 'NONE (falls back to manual config)'}`);
    const tasks = buildExpansionTasks({ ...tpl, fb_campaign_name: b.name || tpl.fb_campaign_name }, selections, aiPresetId);
    EXP_LOG('built tasks=', tasks.length, 'kinds=', JSON.stringify(tasks.map((t) => t.kind)));
    if (!tasks.length) return res.status(400).json({ error: 'No expansions selected.' });
    const ctx = { opts: { buyer: getUserByUsername(username)?.buyerCode }, feeds: ['_'], languages: ['_'], language: '_' };
    enqueueLaunch(username, client, tasks, ctx, {});
    try {
      appendExpansionHistory(username, {
        sourceFbId: String(fbId), sourceName: b.name || tpl.fb_campaign_name || '', feed: b.feed || tpl.feed || '',
        selections, total: tasks.length,
      });
    } catch (e) { EXP_LOG('expansion history FAILED:', e?.message); }
    res.json({ started: true, total: tasks.length, job: getActiveJob(username) });
  } catch (e) { EXP_LOG('run endpoint FAILED:', e?.message || e); res.status(e.status || 502).json({ error: e.message }); }
});

app.get('/api/expansion/history', requireAuth, expansionGate, (req, res) => {
  res.json({ history: getExpansionHistory(req.user.sub) });
});

// ---- VIDEO EXPANSION PREVIEW (mat/tale) ----
// Two-step: render a preview video (async, no launch) → user approves → launch the already-rendered mp4.
// In-memory preview store: previewId -> { status:'rendering'|'done'|'error', videoUrl, error, at }.
const videoPreviews = new Map();
setInterval(() => { const cut = Date.now() - 30 * 60 * 1000; for (const [k, v] of videoPreviews) if (v.at < cut) videoPreviews.delete(k); }, 5 * 60 * 1000).unref?.();

// Resolve the AI preset id for a clone-template + bid strategy (shared by /run and video launch).
async function resolveAiPreset(client, username, tpl, bidStrategy) {
  const sc = String(Array.isArray(tpl.specialCategory) ? tpl.specialCategory[0] : (tpl.specialCategory || '')).toUpperCase();
  const cat = sc.includes('EMPLOY') ? 'employment' : sc.includes('HOUS') ? 'housing' : (sc.includes('CREDIT') || sc.includes('FINANC')) ? 'credit' : 'none';
  const strat = bidStrategy === 'target_roas' ? 'troas' : 'lc';
  try {
    const presets = await client.listPresets(getUserByUsername(username)?.skalioUserId, 'ai');
    return matchPreset(presets, tpl.feed, cat, strat)?.id || null;
  } catch (e) { EXP_LOG('AI preset lookup failed:', e?.message); return null; }
}

// Start rendering a preview. Returns a previewId immediately; the frontend polls GET for the URL.
app.post('/api/expansion/video-preview', requireAuth, expansionGate, async (req, res) => {
  try {
    if (!canVideo(req.user.sub)) return res.status(403).json({ error: 'forbidden' });
    const b = req.body || {};
    if (!b.fbId) return res.status(400).json({ error: 'fbId required' });
    const username = req.user.sub;
    const client = buildClient(username);
    let tpl;
    try { tpl = await client.getCloneTemplate(b.fbId); }
    catch (e) { return res.status(502).json({ error: 'Could not load campaign template: ' + e.message }); }
    const previewId = `${username}:${b.fbId}:${Date.now()}`;
    videoPreviews.set(previewId, { status: 'rendering', at: Date.now() });
    // Fire-and-forget render; result lands in the map.
    (async () => {
      try {
        // clone-template often returns mainKeyword:null (topic lives in keywords/vertical) — derive it so the
        // script is about the ACTUAL campaign topic. The ARTICLE TITLE carries the exact angle → pass it too.
        const kw = tpl.mainKeyword || tpl.vertical || (Array.isArray(tpl.keywords) ? tpl.keywords.find(Boolean) : '') || '';
        const articleTitle = tpl.articleTitle || tpl.articleName || '';
        EXP_LOG(`video preview render: kw="${kw}" article="${articleTitle}" lang="${tpl.language}" prompt="${String(b.prompt || '').trim()}"`);
        const { fileUrl } = await renderVideoForTask(client, {
          mainKeyword: kw, articleTitle, prompt: String(b.prompt || '').trim(),
          language: tpl.language, templateKey: b.templateKey || 'ken-burns', vertical: tpl.vertical || 'general',
        });
        videoPreviews.set(previewId, { status: 'done', videoUrl: fileUrl, at: Date.now() });
        EXP_LOG(`video preview done ${previewId} → ${fileUrl}`);
      } catch (e) {
        videoPreviews.set(previewId, { status: 'error', error: e?.message || 'render failed', at: Date.now() });
        EXP_LOG(`video preview FAILED ${previewId}: ${e?.message}`);
      }
    })();
    res.json({ previewId });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

app.get('/api/expansion/video-preview', requireAuth, expansionGate, (req, res) => {
  const p = videoPreviews.get(String(req.query.id || ''));
  if (!p) return res.status(404).json({ error: 'preview not found' });
  res.json({ status: p.status, videoUrl: p.videoUrl || null, error: p.error || null });
});

// Launch an already-rendered preview video as a campaign (no re-render).
app.post('/api/expansion/video-launch', requireAuth, expansionGate, async (req, res) => {
  try {
    if (!canVideo(req.user.sub)) return res.status(403).json({ error: 'forbidden' });
    const b = req.body || {};
    if (!b.fbId || !b.videoUrl) return res.status(400).json({ error: 'fbId and videoUrl required' });
    const username = req.user.sub;
    const client = buildClient(username);
    let tpl;
    try { tpl = await client.getCloneTemplate(b.fbId); }
    catch (e) { return res.status(502).json({ error: 'Could not load campaign template: ' + e.message }); }
    const sel = { bid: b.bid || { strategy: 'lowest_cost' }, budget: Number(b.budget) || 1 };
    const aiPresetId = await resolveAiPreset(client, username, tpl, sel.bid?.strategy);
    EXP_LOG(`video-launch fbId=${b.fbId} preset=${aiPresetId || 'none'} url=${b.videoUrl}`);
    const task = buildVideoLaunchTask({ ...tpl, fb_campaign_name: b.name || tpl.fb_campaign_name }, b.videoUrl, sel, aiPresetId);
    const ctx = { opts: { buyer: getUserByUsername(username)?.buyerCode }, feeds: ['_'], languages: ['_'], language: '_' };
    enqueueLaunch(username, client, [task], ctx, {});
    try {
      appendExpansionHistory(username, {
        sourceFbId: String(b.fbId), sourceName: b.name || tpl.fb_campaign_name || '', feed: b.feed || tpl.feed || '',
        selections: { video: { templates: [b.templateKey || 'ken-burns'], prompt: String(b.prompt || '').trim() } }, total: 1,
      });
    } catch (e) { EXP_LOG('expansion history FAILED:', e?.message); }
    res.json({ started: true, total: 1, job: getActiveJob(username) });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

// Manual article search for the per-feed card fields. Full results (no tight limit)
// since only a handful of campaigns get hand-corrected.
app.get('/api/launch/articles/search', requireAuth, async (req, res) => {
  try {
    const client = buildClient(req.user.sub);
    const { search = '', feed = 'predicto', language = 'English' } = req.query;
    const rows = await client.searchArticles({ search, feed, language, limit: 50 });
    res.json({ articles: rows });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
});

app.get('/api/launch/job/active', requireAuth, (req, res) => {
  res.json({ job: getActiveJob(req.user.sub) });
});

app.post('/api/launch/dedupe/clear', requireAuth, (req, res) => {
  res.json(clearLaunchedKeywords(req.user.sub));
});

app.get('/api/launch/log', requireAuth, (req, res) => {
  res.json({ log: getLaunchLog(req.user.sub).slice(0, 20) });
});

// Launch History — per-buyer, persistent. One entry per launch (launch note, feeds, campaign notes, count, date).
app.get('/api/launch/history', requireAuth, (req, res) => {
  res.json({ history: getLaunchHistory(req.user.sub).slice(0, 200) });
});

// On-demand performance for ONE launch entry (by id). Resolves the entry's launch tag(s) -> campaigns ->
// performance, aggregated Total / per-feed / per-day. Reads are PACED inside getLaunchPerformance so a
// click never competes with active launches. Result is cached on the entry for next time.
const _perfInflight = new Set();   // "username:id" — block concurrent Get Data for the same entry
app.post('/api/launch/history/perf', requireAuth, async (req, res) => {
  const username = req.user.sub;
  const id = (req.body && req.body.id) || '';
  const entry = getLaunchHistoryEntry(username, id);
  if (!entry) return res.status(404).json({ error: 'Launch entry not found.' });
  if (!entry.launchTags || !entry.launchTags.length) {
    return res.status(400).json({ error: 'This launch has no tracking tag (launched before performance tracking was added).' });
  }
  const key = `${username}:${id}`;
  if (_perfInflight.has(key)) return res.status(409).json({ error: 'Already fetching performance for this launch.' });
  _perfInflight.add(key);
  try {
    const client = buildClient(username);
    const perf = await getLaunchPerformance(client, { launchTags: entry.launchTags, date: entry.date });
    try { setLaunchEntryPerf(username, id, perf); } catch { /* */ }
    res.json({ perf });
  } catch (e) { res.status(e.status || 502).json({ error: e.message }); }
  finally { _perfInflight.delete(key); }
});

function launchReport(r, body) {
  const c = r.categoryCounts || { none: 0, credit: 0, employment: 0, housing: 0 };
  const lines = [
    '🚀 Skalio AI Launch',
    new Date().toLocaleString(),
    `Feed ${body?.feedProvider || 'all'} · ${body?.language || 'EN'} · launched ${r.launched}/${r.total}`,
    `No special ${c.none} · Credit ${c.credit} · Employment ${c.employment} · Housing ${c.housing}`,
    '',
  ];
  for (const x of r.results.slice(0, 40)) lines.push(`${x.ok ? '✅' : '❌'} [${CATEGORY_LABEL[x.category] || x.category}] ${x.keyword}${x.ok ? '' : ` — ${x.error || x.skipped}`}`);
  return lines.join('\n');
}

// ---- serve the built React client (production) ----
const clientDist = join(__dirname, '..', 'client', 'dist');
if (existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res) => res.sendFile(join(clientDist, 'index.html')));
}

const PORT = process.env.PORT || 8080;
installBoundedDispatcher();   // best-effort bounded outbound pool (per-request aborts protect us regardless)
app.listen(PORT, () => {
  console.log(`Skalio Optimizer on :${PORT} (tz ${TIMEZONE})`);
  startTokenSampler();   // live token-usage sampling for the admin dashboard (in-memory, no API calls)
  startOutboundLogger(); // periodic [outbound] socket-usage log (leak visibility)
  // Optimizer bot disabled: this dashboard is launch-only now. The hourly scheduler
  // no longer runs (no automatic budget/tROAS/kill writes). Set BOT_SCHEDULER=on to
  // re-enable. The manual /api/bot/test-run endpoint still works if ever needed.
  if (process.env.BOT_SCHEDULER === 'on') startScheduler();
  else console.log('Optimizer bot scheduler is OFF (launch-only mode)');
});
