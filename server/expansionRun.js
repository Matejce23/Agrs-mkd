// AI Expansion — task builders + task runner.
//
// Each expansion produces one or more NEW campaigns, built from the SOURCE campaign's clone-template
// (its exact POST /public/v1/campaigns body) with targeted edits, then POSTed. Structural expansions
// (duplicate / dd-fb / dd-ig / country) go through POST /campaigns (createPublicCampaign). AI-regeneration
// expansions (keyword-ai / creative / article / language — Stage 3) will go through ai-campaigns.
//
// Tasks run on the SHARED launch queue (launchJobs) so they never compete with AI-launch batches: each
// task is one campaign (item.launchFeeds=['_'] so the job manager counts it as 1), dispatched by
// runExpansionTask via the queue's runner.

import { EXP_LOG } from './expansion.js';

// Append a short marker to the campaign NOTES (Skalio builds the campaign name from it), e.g. "…-dup".
const withSuffix = (notes, suf) => `${String(notes || '').trim()} ${suf}`.trim();

// clone-template has known quirks that POST /campaigns rejects unless fixed (same fixes relaunch.js uses,
// proven to work): Mine requires adsCategory (returned null), Tarzo requires mainKeyword (returned null),
// and targetRoas must be present even for lowest_cost.
const sanitizeClone = (tpl) => {
  const t = { ...tpl };
  if (!t.adsCategory) t.adsCategory = 'low';
  if (!t.mainKeyword) t.mainKeyword = (Array.isArray(t.keywords) ? t.keywords.find(Boolean) : null) || undefined;
  if (t.targetRoas == null || t.targetRoas === '') t.targetRoas = 0.7;
  return t;
};

// A queue item wrapping a ready-to-POST body. endpoint: 'campaigns' (structural) | 'ai-campaigns' (AI).
const task = (endpoint, body, kind, label) => ({ __expand: true, endpoint, body, kind, label, launchFeeds: ['_'] });

// Build a campaign body from the clone-template with overrides + a notes suffix.
const make = (tpl, overrides, suf) => ({ ...tpl, ...overrides, notes: withSuffix(tpl.notes, suf) });

const isoCodes = (arr) => [...new Set((Array.isArray(arr) ? arr : []).map((s) => String(s).trim().toUpperCase()).filter((s) => /^[A-Z]{2}$/.test(s)))];

/**
 * Turn a source campaign's clone-template + the user's selections into a flat list of queue tasks.
 * selections = {
 *   duplicates: number,                       // N exact 1:1 copies
 *   ddfb: bool, ddig: bool,                    // facebook-only / instagram-only copies
 *   country: { multi: ['US','CA'], single: ['US','GB'] },  // one campaign for multi[]; one each for single[]
 * }
 */
export function buildExpansionTasks(tplRaw, selections = {}) {
  const tpl = sanitizeClone(tplRaw);
  const tasks = [];
  const name = tpl?.fb_campaign_name || tpl?.notes || 'campaign';

  // Duplicate (N exact copies)
  const n = Math.max(0, Math.min(Number(selections.duplicates) || 0, 100));
  for (let i = 0; i < n; i++) tasks.push(task('campaigns', make(tpl, {}, '-dup'), 'duplicate', `${name} -dup ${i + 1}`));

  // DD-FB / DD-IG — same campaign, restricted to one platform (placements:'all' lets the platform gate it).
  if (selections.ddfb) tasks.push(task('campaigns', make(tpl, { platforms: ['facebook'], placements: 'all' }, 'dd-fb'), 'dd-fb', `${name} dd-fb`));
  if (selections.ddig) tasks.push(task('campaigns', make(tpl, { platforms: ['instagram'], placements: 'all' }, 'dd-ig'), 'dd-ig', `${name} dd-ig`));

  // Country expansion — one campaign targeting the multi-set together, plus one per single-launch country.
  const c = selections.country || {};
  const multi = isoCodes(c.multi);
  if (multi.length) tasks.push(task('campaigns', make(tpl, { country: multi }, 'cntry-exp'), 'country', `${name} cntry-exp [${multi.join(',')}]`));
  for (const code of isoCodes(c.single)) tasks.push(task('campaigns', make(tpl, { country: [code] }, 'cntry-exp'), 'country', `${name} cntry-exp [${code}]`));

  return tasks;
}

// Count how many campaigns a selection will create (for the UI live counter + history).
export function countExpansionTasks(selections = {}) {
  const c = selections.country || {};
  return (Math.max(0, Math.min(Number(selections.duplicates) || 0, 100)))
    + (selections.ddfb ? 1 : 0) + (selections.ddig ? 1 : 0)
    + (isoCodes(c.multi).length ? 1 : 0) + isoCodes(c.single).length;
}

// Run ONE expansion task (called by the shared queue's dispatcher). Returns the same shape launchOne does.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runExpansionTask(client, item) {
  try {
    const r = item.endpoint === 'ai-campaigns'
      ? await client.createPublicAICampaign(item.body)
      : await client.createPublicCampaign(item.body);
    const newId = r?.campaignId || r?.id || null;
    // createPublicCampaign creates the campaign PAUSED — activate it (with retry, like relaunch).
    let activated = false;
    if (item.endpoint === 'campaigns' && newId) {
      for (let a = 0; a < 3; a++) {
        try { await client.activatePublicCampaign(newId); activated = true; break; }
        catch (e) { if (a < 2) await sleep(1500 * (a + 1)); else EXP_LOG(`activate FAILED id=${newId}: ${e?.message}`); }
      }
    }
    EXP_LOG(`task OK kind=${item.kind} newId=${newId} activated=${activated} country=${JSON.stringify(item.body?.country)} platforms=${JSON.stringify(item.body?.platforms)}`);
    return { keyword: item.label, category: item.kind, ok: true, campaignsLaunched: 1, campaignsTotal: 1, processId: newId };
  } catch (e) {
    EXP_LOG(`task FAILED kind=${item.kind} status=${e?.status} msg=${e?.message}`);
    return { keyword: item.label, category: item.kind, ok: false, error: e?.message || 'failed', campaignsLaunched: 0, campaignsTotal: 1 };
  }
}
