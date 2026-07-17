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
import { buildFeedSetup, CUSTOM_PIXEL_BY_FEED } from './launchConfig.js';
import { buildPublicCreative } from './aiLaunchV1.js';
import { LANG_GEO } from './launchClassify.js';
import { renderVideoForTask } from './videoExpand.js';
import { LIVE_TEMPLATES, MAX_VIDEOS_PER_RUN } from './videoConfig.js';

// clone-template returns the domain markdown-wrapped (e.g. "[www.x.com](https://www.x.com)"); ai-campaigns
// validation wants the bare host. Extract the link text when present.
const cleanDomain = (d) => { const m = /^\[([^\]]+)\]\(/.exec(String(d || '')); return m ? m[1] : String(d || ''); };
// ai-campaigns requires per-feed feedSetupConfig.{feed}.{domain,adsCategory,...} — build it from the clone.
const feedSetupFor = (tpl) => buildFeedSetup([tpl.feed], { domainByFeed: { [tpl.feed]: cleanDomain(tpl.domain) }, mineStyle: tpl.articleStyle, mineAdsCategory: tpl.adsCategory });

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
  // Tarzo (dynamic feed) has NO 'general' vertical — it keys articles by the keyword. clone-template
  // returns vertical='general', which stalls Tarzo ad-set creation. Use the main keyword instead.
  if (t.feed === 'tarzo' && (!t.vertical || String(t.vertical).toLowerCase() === 'general')) {
    t.vertical = t.mainKeyword || (Array.isArray(t.keywords) ? t.keywords.find(Boolean) : '') || t.vertical;
  }
  // clone-template sometimes returns a stale/UUID pixel (the old deprecated feed pixel), which FB rejects
  // at ad-set creation. Force the current per-feed RSOC pixel (MM / PRD / Tarzo).
  if (CUSTOM_PIXEL_BY_FEED[t.feed]) t.pixelId = CUSTOM_PIXEL_BY_FEED[t.feed];
  return t;
};

// Reuse the ORIGINAL image(s) verbatim on ai-campaigns (no AI regeneration): mode:manual + files[].
// Tarzo campaigns carry NO reusable image in clone-template (their creatives are Tarzo refs, not Skalio
// files), so origImages is empty → fall back to a pure AI creative (Skalio generates it from scratch,
// like a Tarzo AI launch). An empty manual creative is what caused "Tarzo upload: no creatives".
const manualCreative = (tpl) => {
  const imgs = origImages(tpl);
  return imgs.length ? { mode: 'manual', files: imgs.map((u) => ({ URL: u })) } : { mode: 'ai' };
};
// Reuse the ORIGINAL campaign's keywords + ad copy (from clone-template) so an expansion only changes the
// dimension being expanded (e.g. creative expansion keeps the original keywords/texts). Falls back to AI
// only if the clone-template didn't carry them.
const reuseKeywords = (tpl) => (Array.isArray(tpl.keywords) && tpl.keywords.length) ? { mode: 'manual', values: tpl.keywords } : { mode: 'ai', provider: 'openai' };
const reuseTexts = (tpl) => {
  const h = String(tpl.creative?.headline || '').trim();
  const p = String(tpl.creative?.primaryText || '').trim();
  return (h || p) ? { mode: 'manual', headlines: h ? [h] : [], primaryTexts: p ? [p] : [] } : { mode: 'ai', amount: 1, template: 'RSOC Template 5' };
};
// AI reference-creative (regenerate the image with this banner over the reference images). With NO
// reference image (e.g. Tarzo), generate a fresh AI creative carrying the banner headline instead.
const aiRefCreative = (images, banner, introText) => {
  const imgs = (images || []).filter(Boolean);
  const intro = introText || '';
  const introFields = intro ? { textStyle: 'intro', introText: intro } : { textStyle: 'no_intro' };
  if (!imgs.length) return { mode: 'ai', headline: banner || '', ...introFields };
  return buildPublicCreative(
    { images: imgs.map((u) => ({ URL: u })), bannerHeadline: banner || '' },
    { creativeMode: 'ai', creativePreset: 'general', textSource: 'keyword', introText: intro },
  );
};

// Apply the user-chosen daily budget + bid strategy to EVERY expansion campaign (so nothing inherits the
// source's budget by surprise). strategy: 'target_roas' (min_roas + roas%) or 'lowest_cost'.
const applyBidBudget = (t, sel = {}) => {
  const out = { ...t };
  const budget = Number(sel.budget);
  if (Number.isFinite(budget) && budget > 0) out.dailyBudget = budget;
  const bid = sel.bid || {};
  if (bid.strategy === 'target_roas') {
    const roas = Math.max(0.01, (Number(bid.roas) || 70) / 100);   // % → decimal (70 → 0.70)
    out.bidStrategy = 'min_roas'; out.targetRoas = roas; out.bidAmount = roas; out.optimization = 'value';
  } else {
    out.bidStrategy = 'lowest_cost'; out.bidAmount = 0; out.optimization = 'value';
    if (out.targetRoas == null) out.targetRoas = 0.7;
  }
  out.startTime = 'tomorrow';   // expansions always schedule for TOMORROW (never launch immediately)
  return out;
};

// A queue item wrapping a ready-to-POST body. endpoint: 'campaigns' (structural) | 'ai-campaigns' (AI).
const task = (endpoint, body, kind, label) => ({ __expand: true, endpoint, body, kind, label, launchFeeds: ['_'] });

// Build a campaign body from the clone-template with overrides + a notes suffix.
const make = (tpl, overrides, suf) => ({ ...tpl, ...overrides, notes: withSuffix(tpl.notes, suf) });

const isoCodes = (arr) => [...new Set((Array.isArray(arr) ? arr : []).map((s) => String(s).trim().toUpperCase()).filter((s) => /^[A-Z]{2}$/.test(s)))];

// ---- AI-regeneration expansions (ai-campaigns) ----
const PROVIDER = { gem: 'gemini', gpt: 'openai', cld: 'claude' };
const LANG_LABEL = { EN: 'English - en', ES: 'Spanish - es', DE: 'German - de', FR: 'French - fr', IT: 'Italian - it', PT: 'Portuguese - pt' };
const origImages = (tpl) => (Array.isArray(tpl.creatives) ? tpl.creatives.map((x) => x?.image).filter(Boolean) : (tpl.creative?.image ? [tpl.creative.image] : []));

// Build an ai-campaigns body (no-preset) from the clone-template's structural config + AI mode overrides.
// The structural fields (account/budget/bid/placements/pixel/page/targeting) come straight from the clone;
// the AI flow (article/keywords/texts/creative) is set per expansion type.
const aiBody = (tpl, ai, suf, presetId) => {
  const base = {
    platform: 'Facebook', mediaBuyer: tpl.mediaBuyer, feed: tpl.feed, vertical: tpl.vertical,
    language: ai.language || tpl.language,
    mainKeyword: ai.mainKeyword !== undefined ? ai.mainKeyword : tpl.mainKeyword,
    country: (Array.isArray(ai.country) && ai.country.length) ? ai.country : tpl.country,
    domain: cleanDomain(tpl.domain), notes: withSuffix(tpl.notes, suf), campaignsAmount: 1,
    feedSetupConfig: feedSetupFor(tpl),   // per-feed domain + style
    article: ai.article || { mode: 'ai' },
    // DEFAULT = reuse the original campaign's keywords + ad copy (an expansion changes only its own
    // dimension). Expansions that intentionally rebuild these (language / angle) pass AI explicitly.
    keywords: ai.keywords || reuseKeywords(tpl),
    texts: ai.texts || reuseTexts(tpl),
    creative: ai.creative !== undefined ? ai.creative : manualCreative(tpl),
  };
  // WITH a matched preset (preferred): SHORT body — the preset supplies budget/bid/pixel/placements/
  // specialCategory/schedule, so no stale-pixel or manual-budget issues.
  if (presetId) return { ...base, presetId };
  // No preset matched → fall back to the full manual config (pixel forced per feed in sanitizeClone).
  return {
    ...base,
    accountId: tpl.accountId, dailyBudget: tpl.dailyBudget, bidStrategy: tpl.bidStrategy,
    targetRoas: tpl.targetRoas, bidAmount: tpl.bidAmount, optimization: tpl.optimization,
    pixelId: tpl.pixelId, pixelEvent: tpl.pixelEvent, page: tpl.page, format: tpl.format,
    placements: tpl.placements, platforms: tpl.platforms, device: tpl.device, os: tpl.os,
    minAge: tpl.minAge, maxAge: tpl.maxAge, gender: tpl.gender,
    adsCategory: tpl.adsCategory, articleStyle: tpl.articleStyle, specialCategory: tpl.specialCategory,
    startTime: tpl.startTime || 'now',
  };
};

// Video body: keep the ORIGINAL article, attach the hosted .mp4 as a manual creative (single-video ad).
// Preset supplies budget/bid/pixel; format 'single' = one-video ad in Facebook terms.
const aiVideoBody = (tpl, videoUrl, presetId) => ({
  ...aiBody(tpl, {
    article: tpl.agrsaid ? { mode: 'manual', id: tpl.agrsaid } : { mode: 'ai' },
    creative: { mode: 'manual', files: [{ URL: videoUrl }] },
  }, 'vid-kb', presetId),
  format: 'single',
});

// A video queue item carries a RENDER SPEC (not a ready body) — the body is built after the mp4 renders.
const videoTask = (tpl, render, presetId, label) => ({ __expand: true, endpoint: 'video', kind: 'video', label, launchFeeds: ['_'], tpl, presetId, render });

// Preview flow: build a READY ai-campaigns task from an ALREADY-rendered video URL (no re-render), so the
// launch after the user approves the preview just POSTs the campaign.
export function buildVideoLaunchTask(tplRaw, videoUrl, selections = {}, aiPresetId = null) {
  const tpl = applyBidBudget(sanitizeClone(tplRaw), selections);
  const name = tpl?.fb_campaign_name || tpl?.notes || 'campaign';
  return task('ai-campaigns', aiVideoBody(tpl, videoUrl, aiPresetId), 'video', `${name} video [preview-approved]`);
}

/**
 * Turn a source campaign's clone-template + the user's selections into a flat list of queue tasks.
 * selections = {
 *   duplicates: number,                       // N exact 1:1 copies
 *   ddfb: bool, ddig: bool,                    // facebook-only / instagram-only copies
 *   country: { multi: ['US','CA'], single: ['US','GB'] },  // one campaign for multi[]; one each for single[]
 * }
 */
export function buildExpansionTasks(tplRaw, selections = {}, aiPresetId = null) {
  const tpl = applyBidBudget(sanitizeClone(tplRaw), selections);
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

  // Keyword Expansion (manual sets) — STRUCTURAL: same campaign, just a different keywords array per set.
  for (const set of (Array.isArray(selections.keywordSets) ? selections.keywordSets : [])) {
    const kws = (Array.isArray(set) ? set : []).map((s) => String(s).trim()).filter(Boolean);
    if (kws.length) tasks.push(task('campaigns', make(tpl, { keywords: kws }, 'kw-exp'), 'keyword', `${name} kw-exp (${kws.length}kw)`));
  }

  // Keyword Expansion AI — ai-campaigns, AI keywords per provider, reuse the existing article + creative.
  for (const p of (Array.isArray(selections.keywordAi) ? selections.keywordAi : [])) {
    const prov = PROVIDER[p]; if (!prov) continue;
    tasks.push(task('ai-campaigns', aiBody(tpl, {
      article: tpl.agrsaid ? { mode: 'manual', id: tpl.agrsaid } : { mode: 'ai' },
      keywords: { mode: 'ai', provider: prov },
    }, `kwai-${p}`, aiPresetId), 'keyword-ai', `${name} kwai-${p}`));
  }

  // Creative Expansion — ai-campaigns, regenerate creatives per banner text over the chosen reference images
  // (the original campaign's images, or pasted reference URLs). One campaign per banner.
  const cr = selections.creative || {};
  if (Array.isArray(cr.banners) && cr.banners.length) {
    const refs = (cr.source === 'reference' && Array.isArray(cr.refUrls) && cr.refUrls.length) ? cr.refUrls : origImages(tpl);
    for (const banner of cr.banners.map((s) => String(s).trim()).filter(Boolean)) {
      tasks.push(task('ai-campaigns', aiBody(tpl, {
        article: tpl.agrsaid ? { mode: 'manual', id: tpl.agrsaid } : { mode: 'ai' },   // KEEP the original article — only the creative changes
        creative: aiRefCreative(refs, banner, selections.introText),
      }, 'cr-exp', aiPresetId), 'creative', `${name} cr-exp "${banner.slice(0, 24)}"`));
    }
  }

  // Article Expansion — ai-campaigns, new MAIN keyword → new AI article; keep the creative.
  for (const kw of (Array.isArray(selections.articles) ? selections.articles : []).map((s) => String(s).trim()).filter(Boolean)) {
    tasks.push(task('ai-campaigns', aiBody(tpl, { mainKeyword: kw, article: { mode: 'ai' } }, 'art-exp', aiPresetId), 'article', `${name} art-exp "${kw.slice(0, 24)}"`));
  }

  // Language Expansion — ai-campaigns, same keyword + reference images, full-AI in each selected language.
  // Languages arrive as full "Label - code" strings (same as AI launch "also launch in") — use as-is.
  for (const lang of (Array.isArray(selections.languages) ? selections.languages : [])) {
    const label = String(lang).trim(); if (!label) continue;
    const langCode = (label.includes(' - ') ? label.split(' - ')[1] : label).trim().toLowerCase();
    const code = langCode.toUpperCase();
    // Target the language's OWN markets (LANG_GEO), never the source campaign's geo — a Spanish campaign
    // aimed at US traffic makes no sense. Unknown language → keep the source geo as a safe fallback.
    const langGeo = LANG_GEO[langCode];
    tasks.push(task('ai-campaigns', aiBody(tpl, {
      language: label, article: { mode: 'ai' },
      // New language → regenerate keywords + copy in that language (reusing the English originals is wrong).
      keywords: { mode: 'ai', provider: 'openai' }, texts: { mode: 'ai', amount: 1, template: 'RSOC Template 5' },
      ...(Array.isArray(langGeo) && langGeo.length ? { country: langGeo } : {}),
      // AI-regenerate the creative so the on-image text is localized to the target language (Skalio
      // localizes the headline from the body's `language` field). An English image on a Spanish
      // campaign converts poorly, so we never keep the original English creative here.
      creative: aiRefCreative(origImages(tpl), tpl.mainKeyword, selections.introText),
    }, 'lang-exp', aiPresetId), 'language', `${name} lang-exp [${code}]`));
  }

  // Article + Creative Angle — FULL AI launch per (keyword, banner) pair off the ORIGINAL reference image:
  // AI article (new main keyword) + AI keywords + AI texts + AI creative (banner text over original images).
  for (const a of (Array.isArray(selections.angles) ? selections.angles : [])) {
    const kw = String(a?.keyword || '').trim(); const banner = String(a?.banner || '').trim();
    if (!kw) continue;
    tasks.push(task('ai-campaigns', aiBody(tpl, {
      mainKeyword: kw,
      article: { mode: 'ai' },
      keywords: { mode: 'ai', provider: 'openai' },
      texts: { mode: 'ai', amount: 1, template: 'RSOC Template 5' },   // full new angle → new copy too
      creative: aiRefCreative(origImages(tpl), banner || kw, selections.introText),
    }, 'angle-exp', aiPresetId), 'angle', `${name} angle "${kw.slice(0, 20)}"`));
  }

  // Video Expansion (v1 = Ken Burns) — one rendered 9:16 video campaign per chosen LIVE template.
  // Slow + paid, so hard-capped at MAX_VIDEOS_PER_RUN. Keeps the original article + targeting/preset.
  const vid = selections.video || {};
  const vTemplates = (Array.isArray(vid.templates) ? vid.templates : []).filter((k) => LIVE_TEMPLATES.includes(k)).slice(0, MAX_VIDEOS_PER_RUN);
  for (const tk of vTemplates) {
    tasks.push(videoTask(tpl, {
      mainKeyword: tpl.mainKeyword, prompt: String(vid.prompt || '').trim(),
      language: tpl.language, templateKey: tk, vertical: tpl.vertical || 'general',
    }, aiPresetId, `${name} video [${tk}]`));
  }

  return tasks;
}

// Count how many campaigns a selection will create (for the UI live counter + history).
export function countExpansionTasks(selections = {}) {
  const c = selections.country || {};
  const cr = selections.creative || {};
  const arrLen = (a) => (Array.isArray(a) ? a.length : 0);
  return (Math.max(0, Math.min(Number(selections.duplicates) || 0, 100)))
    + (selections.ddfb ? 1 : 0) + (selections.ddig ? 1 : 0)
    + (isoCodes(c.multi).length ? 1 : 0) + isoCodes(c.single).length
    + arrLen(selections.keywordSets) + arrLen(selections.keywordAi)
    + arrLen(cr.banners) + arrLen(selections.articles) + arrLen(selections.languages)
    + (Array.isArray(selections.angles) ? selections.angles.filter((a) => String(a?.keyword || '').trim()).length : 0)
    + Math.min(MAX_VIDEOS_PER_RUN, (Array.isArray(selections.video?.templates) ? selections.video.templates.filter((k) => LIVE_TEMPLATES.includes(k)).length : 0));
}

// Run ONE expansion task (called by the shared queue's dispatcher). Returns the same shape launchOne does.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runExpansionTask(client, item) {
  if (item.endpoint === 'video') return runVideoTask(client, item);
  try {
    EXP_LOG(`SEND kind=${item.kind} endpoint=${item.endpoint} feed=${item.body?.feed} pixelId=${item.body?.pixelId}`);
    if (item.endpoint === 'ai-campaigns') EXP_LOG(`ai-campaigns body kind=${item.kind}: ${JSON.stringify(item.body).slice(0, 600)}`);
    const r = item.endpoint === 'ai-campaigns'
      ? await client.createPublicAICampaign(item.body)
      : await client.createPublicCampaign(item.body);
    EXP_LOG(`create response kind=${item.kind}: ${JSON.stringify(r).slice(0, 300)}`);
    const newId = r?.campaignId || r?.id || r?.data?.campaignId || r?.data?.id || r?.facebookCampaignId || r?.fbCampaignId || null;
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

// Video task: render the 9:16 video (script → TTS → stock → Creatomate → host mp4), then launch it as a
// single-video ad. Slow (renders take up to a few minutes) but it runs on the shared queue like any item.
async function runVideoTask(client, item) {
  try {
    EXP_LOG(`VIDEO render start template=${item.render?.templateKey} kw="${item.render?.mainKeyword}" lang="${item.render?.language}"`);
    const { fileUrl, script } = await renderVideoForTask(client, item.render);
    const body = aiVideoBody(item.tpl, fileUrl, item.presetId);
    EXP_LOG(`VIDEO launch body: ${JSON.stringify(body).slice(0, 500)}`);
    const r = await client.createPublicAICampaign(body);
    const newId = r?.campaignId || r?.id || r?.data?.campaignId || r?.data?.id || r?.facebookCampaignId || null;
    EXP_LOG(`VIDEO task OK newId=${newId} file=${fileUrl} scriptChars=${script?.voiceover?.length || 0}`);
    return { keyword: item.label, category: 'video', ok: true, campaignsLaunched: 1, campaignsTotal: 1, processId: newId };
  } catch (e) {
    EXP_LOG(`VIDEO task FAILED status=${e?.status} msg=${e?.message}`);
    return { keyword: item.label, category: 'video', ok: false, error: e?.message || 'failed', campaignsLaunched: 0, campaignsTotal: 1 };
  }
}
