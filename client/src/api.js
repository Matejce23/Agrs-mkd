// Tiny API client. Stores the website session token in memory + sessionStorage.

const KEY = 'skalio.session';

export function getToken() {
  return sessionStorage.getItem(KEY);
}
function setToken(t) {
  if (t) sessionStorage.setItem(KEY, t);
  else sessionStorage.removeItem(KEY);
}

async function req(path, opts = {}) {
  const headers = { 'content-type': 'application/json', ...(opts.headers || {}) };
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path, { ...opts, headers });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    // Not on the site allow-list -> drop the session and show the "site is down" page.
    if (res.status === 503 && body.unavailable) { setToken(null); window.location.replace('/unavailable'); }
    throw new Error(body.error || `Request failed (${res.status})`);
  }
  return res.json();
}

export async function login(username, password) {
  const data = await req('/api/login', { method: 'POST', body: JSON.stringify({ username, password }) });
  setToken(data.token);
  return data.user;
}

export function logout() { setToken(null); }

export function getMe() { return req('/api/me'); }
export function getTokenUsage() { return req('/api/admin/token-usage'); }

export function getSuggestions() { return req('/api/suggestions'); }

export function getRules() { return req('/api/rules'); }
export function saveRules(rules) { return req('/api/rules', { method: 'PUT', body: JSON.stringify({ rules }) }); }
export function resetRules() { return req('/api/rules/reset', { method: 'POST' }); }
export function saveBotSettings(patch) { return req('/api/bot-settings', { method: 'PUT', body: JSON.stringify(patch) }); }
export function botTestRun() { return req('/api/bot/test-run', { method: 'POST' }); }
export function getBotLog() { return req('/api/bot/log'); }

export function getLaunchOptions() { return req('/api/launch/options'); }
export function getLaunchPresets() { return req('/api/launch/presets'); }
export function getLaunchCreativePresets() { return req('/api/launch/creative-presets'); }
export function launchPreview(params) { return req('/api/launch/preview', { method: 'POST', body: JSON.stringify(params) }); }
export function getPreviewStatus() { return req('/api/launch/preview/status'); }
export function launchRun(params) { return req('/api/launch/run', { method: 'POST', body: JSON.stringify(params) }); }
export function getLaunchLog() { return req('/api/launch/log'); }
export function getLaunchHistory() { return req('/api/launch/history'); }
export function getLaunchPerf(id) { return req('/api/launch/history/perf', { method: 'POST', body: JSON.stringify({ id }) }); }
export function getActiveJob() { return req('/api/launch/job/active'); }
export function getApiStatus() { return req('/api/launch/status'); }
export function getPrompts() { return req('/api/prompts'); }
export function addPrompt(p) { return req('/api/prompts', { method: 'POST', body: JSON.stringify(p) }); }
export function updatePrompt(id, p) { return req(`/api/prompts/${id}`, { method: 'PUT', body: JSON.stringify(p) }); }
export function deletePrompt(id) { return req(`/api/prompts/${id}`, { method: 'DELETE' }); }
export function addPromptCategory(name) { return req('/api/prompts/category', { method: 'POST', body: JSON.stringify({ name }) }); }
export function getRelaunchCampaigns(days) { return req(`/api/relaunch/campaigns${days ? `?days=${days}` : ''}`); }
export function runRelaunch(actions, startTime) { return req('/api/relaunch/run', { method: 'POST', body: JSON.stringify({ actions, startTime }) }); }
export function getRelaunchStatus() { return req('/api/relaunch/status'); }
export function getRelaunchHistory() { return req('/api/relaunch/history'); }
export function renamePromptCategory(from, to) { return req('/api/prompts/category', { method: 'PUT', body: JSON.stringify({ from, to }) }); }
export function deletePromptCategory(name) { return req(`/api/prompts/category/${encodeURIComponent(name)}`, { method: 'DELETE' }); }
export function clearDedupe() { return req('/api/launch/dedupe/clear', { method: 'POST' }); }
export function geoAi({ keyword, language, category }) { return req('/api/launch/geo-ai', { method: 'POST', body: JSON.stringify({ keyword, language, category }) }); }
export function skipKeyword(keyword) { return req('/api/launch/skip', { method: 'POST', body: JSON.stringify({ keyword }) }); }
export function searchArticles({ feed, search, language }) {
  const qs = new URLSearchParams({ feed, search: search || '', language: language || 'English' });
  return req(`/api/launch/articles/search?${qs.toString()}`);
}
export function autoOpenRun({ from, to } = {}) { return req('/api/auto-open/run', { method: 'POST', body: JSON.stringify({ from, to }) }); }
export function autoOpenStatus() { return req('/api/auto-open/status'); }
export function autoOpenClear({ from, to } = {}) { return req('/api/auto-open/clear', { method: 'POST', body: JSON.stringify({ from, to }) }); }

export function csvPrepare({ mode, feed, language, rows }) { return req('/api/launch/csv/prepare', { method: 'POST', body: JSON.stringify({ mode, feed, language, rows }) }); }

// AI Expansion (mat/tale, test)
export function getExpansionCampaigns({ minDays, minRoi, minCost } = {}) { const q = new URLSearchParams(); if (minDays != null) q.set('minDays', minDays); if (minRoi != null) q.set('minRoi', minRoi); if (minCost != null) q.set('minCost', minCost); const s = q.toString(); return req(`/api/expansion/campaigns${s ? `?${s}` : ''}`); }
export function expansionBreakdown({ fbId, startDate }) { return req('/api/expansion/breakdown', { method: 'POST', body: JSON.stringify({ fbId, startDate }) }); }
export function expansionProbe({ fbId, uuid, name }) { return req('/api/expansion/probe', { method: 'POST', body: JSON.stringify({ fbId, uuid, name }) }); }
export function expansionDetails({ fbId }) { return req('/api/expansion/details', { method: 'POST', body: JSON.stringify({ fbId }) }); }
export function expansionRun({ fbId, name, feed, selections }) { return req('/api/expansion/run', { method: 'POST', body: JSON.stringify({ fbId, name, feed, selections }) }); }
export function getExpansionHistory() { return req('/api/expansion/history'); }
// Video Expansion preview flow: start a render, poll for the URL, then launch the approved video.
export function videoPreviewStart({ fbId, prompt, templateKey }) { return req('/api/expansion/video-preview', { method: 'POST', body: JSON.stringify({ fbId, prompt, templateKey }) }); }
export function videoPreviewStatus(id) { return req(`/api/expansion/video-preview?id=${encodeURIComponent(id)}`); }
export function videoLaunch({ fbId, name, feed, videoUrl, templateKey, prompt, bid, budget }) { return req('/api/expansion/video-launch', { method: 'POST', body: JSON.stringify({ fbId, name, feed, videoUrl, templateKey, prompt, bid, budget }) }); }

export function getAiInstructions() { return req('/api/launch/ai-instructions'); }
export function saveAiInstructions(instructions) { return req('/api/launch/ai-instructions', { method: 'PUT', body: JSON.stringify({ instructions }) }); }

export function getSettings() { return req('/api/settings'); }
export function putSettings(settings) { return req('/api/settings', { method: 'PUT', body: JSON.stringify(settings) }); }
export function telegramConnect(username) { return req('/api/settings/telegram-connect', { method: 'POST', body: JSON.stringify({ username }) }); }
export function telegramTest() { return req('/api/settings/telegram-test', { method: 'POST' }); }
export function telegramDisconnect() { return req('/api/settings/telegram-disconnect', { method: 'POST' }); }
