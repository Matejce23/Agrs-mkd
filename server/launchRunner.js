// Bulk AI Launch from a competitor feed. Functions take an injected client so
// they're testable. Preview returns rich, editable items; run launches the exact
// items it's given (after the user deletes any), with per-category presets.

import { buildLaunchPayload, parseGeo, bestImageUrl, imagesFromAds, buildFixCreative } from './aiLaunch.js';
import { buildPublicLaunchPayload } from './aiLaunchV1.js';
import { DEFAULT_FEEDS, pickFeedDomain } from './launchConfig.js';
import { classifyCategory, complianceBlock, resolveGeo, CATEGORY_LABEL, normalizeMainKeyword, cleanMainKeyword, geoForLanguage } from './launchClassify.js';
import { buildAdText } from './launchText.js';
import { scanImage as realScanImage, visionConfigured } from './complianceVision.js';
import { geoForKeyword, geoAIConfigured } from './geoAI.js';
import { pickBestArticle, languageParts } from './articleMatch.js';

const LANG = { EN: 'English - en', ES: 'Spanish - es', DE: 'German - de', FR: 'French - fr', IT: 'Italian - it', PT: 'Portuguese - pt' };
export const launchLanguage = (code) => LANG[(code || 'EN').toUpperCase()] || 'English - en';

// Full target-language set for a launch: the scrape language (always first) + any "Also launch
// in" extras, deduped. Extras already in "Label - code" form pass through; short codes normalize.
// Empty extras => just the scrape language (single-language launch, unchanged).
export function launchLanguageSet(scrapeCode, extras) {
  const norm = (v) => (typeof v === 'string' && v.includes(' - ')) ? v.trim() : launchLanguage(v);
  const out = [];
  const seen = new Set();
  const push = (lang) => { const k = lang.toLowerCase(); if (!seen.has(k)) { seen.add(k); out.push(lang); } };
  push(launchLanguage(scrapeCode));
  for (const e of (Array.isArray(extras) ? extras : [])) if (e) push(norm(e));
  return out;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TIMEZONE = process.env.BOT_TIMEZONE || 'Europe/Skopje';
const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export const normKeyword = (k) => (k || '').trim().toLowerCase();

export function lastDaysRange(days = 7) {
  const end = new Date();
  const start = new Date(end.getTime() - (Math.max(1, days) - 1) * 86400000);
  return { startDate: ymd(start), endDate: ymd(end) };
}

function filtersFor(params) {
  const { startDate, endDate } = lastDaysRange(params.lastDays || 7);
  const daysRunning = (params.daysActiveMin && params.daysActiveMax)
    ? [Number(params.daysActiveMin), Number(params.daysActiveMax)] : null;
  return {
    date: `${startDate},${endDate}`,
    language: (params.language || 'EN').toUpperCase(),
    feedProvider: params.feedProvider || undefined,           // '' = All competitors
    mediaType: params.mediaType || undefined,
    mainKeywordContains: (params.mainKeywordContains || '').trim() || undefined, // keyword search
    daysRunning,
  };
}

// Build editable launch items: top-N keywords after compliance + dedupe filtering,
// each with up to 3 distinct competitor images, geo, headline, text, category.
// Cross-preview cache of each feed's article pool, so the big fetch (up to ARTICLE_POOL_PAGES×100
// articles) happens ONCE per buyer/feed/language and is reused by later previews instead of re-pulling
// it every time. TTL-bounded so newly-approved articles eventually show up.
const ARTICLE_POOL_CACHE = new Map();   // `${buyer}:${feed}:${lang}` -> { at, articles }
const ARTICLE_POOL_TTL_MS = Number(process.env.ARTICLE_POOL_TTL_MS) || 15 * 60 * 1000;
export function _clearArticlePoolCache() { ARTICLE_POOL_CACHE.clear(); }   // test hook

export async function collectTargets(client, params, ctx = {}) {
  const launched = ctx.launched instanceof Set ? ctx.launched : new Set();
  const f = filtersFor(params);
  const quantity = Math.max(1, Math.min(Number(params.quantity) || 1, 200));
  // Scan depth scales with the requested quantity so a big dedupe set / heavy filtering can
  // still be backfilled (each page = 50 folders). The loop early-stops once `quantity` items
  // are collected, so this only digs deep when filtering eats folders. Env-tunable hard cap.
  const maxPages = Math.min(Number(process.env.LAUNCH_MAX_PAGES) || 120, Math.max(8, Math.ceil(quantity / 2) + 8));
  const maxImages = Math.max(1, Math.min(Number(params.maxImages) || 2, 3));   // default 2 per campaign
  const stats = { scanned: 0, avoidedCompliance: 0, skippedDuplicate: 0, noImage: 0, oneWord: 0, imageScanned: 0, imageFixed: 0, imageRejected: 0 };
  const items = [];
  const blockedList = [];   // {keyword, term} — the auto-deleted keywords + trigger word
  const dupeList = [];       // keywords skipped because already launched

  // Vision scanner: inject ctx.scanImage (tests), else use Groq if configured,
  // else null (scanning skipped). params.scanImages === false disables it.
  const scanFn = ('scanImage' in ctx) ? ctx.scanImage
    : (visionConfigured() && params.scanImages !== false ? realScanImage : null);

  // Manual-article auto-match: search the approved-article pool per publishable feed
  // and pick the closest article. Cheap mitigations: low limit, cache per
  // (feed+keyword), and only when article mode is 'manual'. ctx.searchArticles is
  // injectable for tests; else use the live client (or null = disabled).
  const allFeeds = params.feeds || DEFAULT_FEEDS;
  // Per-feed article mode: params.articleModeByFeed {feed:'ai'|'manual'} wins; else the legacy
  // global params.articleMode. Only the feeds set to "manual" get article auto-matching.
  const modeByFeed = params.articleModeByFeed || null;
  const feedArticleMode = (f) => modeByFeed ? (modeByFeed[f] === 'manual' ? 'manual' : 'ai') : (params.articleMode === 'manual' ? 'manual' : 'ai');
  const manualFeeds = allFeeds.filter((f) => feedArticleMode(f) === 'manual');
  const { searchLang } = languageParts(launchLanguage(params.language));
  const articleSearchFn = ('searchArticles' in ctx) ? ctx.searchArticles
    : (typeof client.searchArticles === 'function' ? (a) => client.searchArticles(a) : null);
  // Article matching is the slow part for manual feeds. Instead of one search per (keyword × feed)
  // — which hammers the 120/min read cap and takes minutes — fetch each feed's article POOL ONCE
  // (a few reads), then match every keyword against it LOCALLY (instant). N×M API calls -> M×(≤pages).
  const articlePool = new Map();   // feed -> articles[] (this preview)
  const injectedArticles = ('searchArticles' in ctx);   // tests inject -> skip the cross-preview cache
  async function ensureArticlePool(feed) {
    if (articlePool.has(feed)) return articlePool.get(feed);
    const ckey = `${(client && client.buyerCode) || ''}:${feed}:${searchLang}`;
    const cached = injectedArticles ? null : ARTICLE_POOL_CACHE.get(ckey);
    if (cached && (Date.now() - cached.at) < ARTICLE_POOL_TTL_MS) { articlePool.set(feed, cached.articles); return cached.articles; }
    const POOL_PAGES = Math.max(1, Number(process.env.ARTICLE_POOL_PAGES) || 100);   // ×100 = up to 10,000 articles
    const all = [];
    try {
      for (let page = 1; page <= POOL_PAGES; page++) {
        const batch = await articleSearchFn({ feed, language: searchLang, limit: 100, page });
        all.push(...(batch || []));
        if (!batch || batch.length < 100) break;   // reached the last page
      }
    } catch { /* keep whatever we fetched */ }
    if (!injectedArticles) ARTICLE_POOL_CACHE.set(ckey, { at: Date.now(), articles: all });
    articlePool.set(feed, all);
    return all;
  }
  // Local match against the pre-fetched pool (no API call) — same scorer as before.
  function matchArticles(cleanedKw) {
    const out = {};
    for (const feed of manualFeeds) {
      const best = pickBestArticle(cleanedKw, articlePool.get(feed) || []);
      out[feed] = best ? { articleId: best.articleId, articleName: best.headline } : null;
    }
    return out;
  }

  for (let page = 1; page <= maxPages && items.length < quantity; page++) {
    const folders = await client.adSpyKeywordFolders({ ...f, page, limit: 50 });
    if (!folders.length) break;
    for (const folder of folders) {
      if (items.length >= quantity) break;
      stats.scanned++;
      // clean junk tokens/numbers, then jobs->careers
      const cleaned = cleanMainKeyword(normalizeMainKeyword(folder.main_keyword));
      const words = cleaned.split(/\s+/).filter(Boolean);
      if (words.length < 2) { stats.oneWord++; continue; }     // skip 1-word keywords
      // article needs >=4 words: pad 2-3 word keywords with "Guide 2026".
      // kw = the campaign/article main keyword (padded); searchKw = the real
      // competitor keyword used to find ads (must NOT carry the padding).
      const searchKw = cleaned;
      const term = complianceBlock(cleaned);
      if (term) { stats.avoidedCompliance++; blockedList.push({ keyword: cleaned, term }); continue; }
      const kw = words.length <= 3 ? `${cleaned} Guide 2026` : cleaned;
      if (launched.has(normKeyword(kw))) { stats.skippedDuplicate++; dupeList.push(kw); continue; }

      let ads = [];
      try { ads = await client.adSpyKeywordAds({ keyword: searchKw, ...f }); } catch { /* */ }
      let images = imagesFromAds(ads, maxImages);
      if (!images.length) { stats.noImage++; continue; }
      const primary = ads.find((a) => bestImageUrl(a) && parseGeo(a.geo).length) || ads.find((a) => bestImageUrl(a)) || ads[0];

      // Vision compliance: compliant images stay manual; flagged images become
      // gpt-image-2-low fix-creatives; scan-errors are dropped. Campaign dropped
      // only if nothing usable remains. imageReview = per-image status for the UI.
      let fixCreatives = [];
      let imageReview;
      if (scanFn) {
        const verdicts = await Promise.all(images.map((img) => scanFn({ url: img.URL, keyword: kw })));
        stats.imageScanned += images.length;
        const kept = [];
        const reasons = [];
        imageReview = [];
        verdicts.forEach((v, i) => {
          const url = images[i].URL;
          // scan error -> drop (never fix blindly)
          if (v && v._error) { stats.imageRejected++; reasons.push(v.reasons?.[0] || 'scan error'); imageReview.push({ url, status: 'dropped', reason: v.reasons?.[0] || 'scan error' }); return; }
          // compliant AND (already has intro OR has no text at all, e.g. a car) -> use as-is
          if (v && v.compliant && (v.hasIntroText || !v.hasText)) { kept.push(images[i]); imageReview.push({ url, status: 'ok' }); return; }
          // otherwise needs a fix-creative:
          //   compliant but no intro text -> intro-only (just overlay intro text)
          //   non-compliant            -> full fix (instructions + intro text)
          const introOnly = !!(v && v.compliant);
          stats.imageFixed++;
          if (!introOnly && v?.reasons?.[0]) reasons.push(v.reasons[0]);
          fixCreatives.push(buildFixCreative(images[i], v, fixCreatives.length, { introText: params.introText, introOnly, aspectRatio: params.aspectRatio }));
          imageReview.push({ url, status: 'fix', reason: introOnly ? 'add intro text' : (v?.reasons?.[0] || 'non-compliant') });
        });
        if (!kept.length && !fixCreatives.length) {
          blockedList.push({ keyword: kw, term: `image: ${reasons[0] || 'non-compliant'}` });
          continue;
        }
        images = kept;
      } else {
        imageReview = images.map((im) => ({ url: im.URL, status: 'ok' }));
      }

      const category = classifyCategory(kw);
      const { primaryText, headline } = buildAdText(kw, category);  // always-manual compliant text
      const competitorGeo = parseGeo(primary?.geo);
      let geo;
      if (params.geoMode === 'ai') {
        // Feed the model the campaign language + special category so it can apply the
        // language gate + country-locked rules (e.g. US-only govt programs, local services).
        const langName = launchLanguage(params.language).split(' - ')[0];
        const ai = await geoForKeyword(kw, { language: langName, category });
        geo = ai.length ? ai : competitorGeo;          // fall back to competitor geo
      } else if (params.geoMode === 'custom') {
        const custom = [...new Set(params.customGeo || [])];  // user-built country list, deduped
        geo = custom.length ? custom : competitorGeo;         // fall back if somehow empty
      } else {
        geo = resolveGeo(params.geoMode, competitorGeo);
      }
      items.push({
        keyword: kw,
        bannerHeadline: kw,   // text the AI creative renders on the image (creativeSettings.headline); editable per card
        competitors: folder.count,
        category,
        geo,
        images,
        fixCreatives,
        imageReview,
        imageCount: images.length + fixCreatives.length,
        fixedCount: fixCreatives.length,
        headline,
        primaryText,
        // competitor ad copy straight from ad-spy (description = headline, texts = primary text)
        // -> used to populate aiGenerationSettings.headlines / primaryTexts
        adHeadline: (primary && primary.description) || '',
        adPrimaryText: (primary && primary.texts) || '',
        articleByFeed: null,   // filled in a parallel pass after the loop (manual feeds only)
        _cleaned: cleaned,     // un-padded keyword used for article matching (removed before return)
      });
      ctx.onProgress?.(items, stats);   // stream partial results to the background preview job
    }
    if (folders.length < 50) break;
  }

  // Manual-article matching: run all keywords' lookups in parallel (bounded) instead of one
  // at a time. Reads burst up to the 120/min cap, and this happens at PREVIEW (not launch),
  // so it doesn't compete with the launch's rate budget. Same per-keyword search + best-of-N.
  if (manualFeeds.length && articleSearchFn && items.length) {
    // Phase 2: keywords are all found; now match a manual article per feed. Tell the UI so it can
    // show "Searching articles X/Y" instead of looking frozen. Article search is a READ (120/min
    // per token); the limiter paces it, so we can run a healthy pool to stay cap-bound, not latency-bound.
    ctx.onPhase?.('articles', items.length);
    // The only API cost now: fetch each manual feed's pool once (in parallel). Then match locally.
    await Promise.all(manualFeeds.map((feed) => ensureArticlePool(feed)));
    let done = 0;
    for (const it of items) {
      it.articleByFeed = matchArticles(it._cleaned);   // synchronous local scoring
      done += 1;
      ctx.onArticleTick?.(done);
      if (done % 10 === 0) ctx.onProgress?.(items, stats);   // stream fills in batches
    }
    ctx.onProgress?.(items, stats);
  }
  for (const it of items) delete it._cleaned;   // strip the temp matching key

  ctx.onProgress?.(items, stats);   // final snapshot (articleByFeed now filled)
  return { items, stats, blocked: blockedList, duplicates: dupeList };
}

function categoryCounts(list) {
  const c = { none: 0, credit: 0, employment: 0, housing: 0 };
  for (const x of list) c[x.category || 'none'] = (c[x.category || 'none'] || 0) + 1;
  return c;
}

export async function previewBatch(client, params, opts = {}) {
  const ctx = { launched: opts.launched };
  if ('scanImage' in opts) ctx.scanImage = opts.scanImage;   // test injection / disable
  if ('searchArticles' in opts) ctx.searchArticles = opts.searchArticles;   // test injection / disable
  if (opts.onProgress) ctx.onProgress = opts.onProgress;     // background job: stream partial results
  if (opts.onPhase) ctx.onPhase = opts.onPhase;              // 'scanning' -> 'articles' phase change
  if (opts.onArticleTick) ctx.onArticleTick = opts.onArticleTick;   // article-match progress
  const { items, stats, blocked, duplicates } = await collectTargets(client, params, ctx);
  const feeds = params.feeds || DEFAULT_FEEDS;
  const perCampaignDaily = (opts.dailyBudget || 5) * feeds.length;
  return {
    items, stats, blocked, duplicates,
    categoryCounts: categoryCounts(items),
    perCampaignDaily,
    totalDailyBudget: perCampaignDaily * items.length,
  };
}

/**
 * Launch the given items (already filtered/edited by the user).
 * @param {Array} items   from preview (keyword, images, headline, primaryText, geo, category)
 * @param {Object} opts   { buyer, language, feeds, creativeMode, creatives,
 *                          presetForCategory:{none,credit,employment,housing}->{presetId,presetData}|null,
 *                          onLaunched(keyword), throttleMs }
 */
export async function launchOne(client, item, ctx) {
  const cat = item.category || 'none';
  const preset = ctx.presetFor[cat];
  // ban-safety: never launch a special-category keyword under the wrong preset
  if (!preset) return { keyword: item.keyword, category: cat, ok: false, skipped: `no ${CATEGORY_LABEL[cat]} preset configured` };
  // re-derive text from the final (possibly user-edited) keyword + category
  const { primaryText, headline } = buildAdText(item.keyword, cat);
  // headlines/primaryTexts come from the competitor ad-spy copy when available
  // (falling back to our generated text); reference images go straight from the scraper.
  const spec = {
    keyword: item.keyword, images: item.images, fixCreatives: item.fixCreatives || [],
    headline: item.adHeadline || headline,
    primaryText: item.adPrimaryText || primaryText,
    bannerHeadline: (item.bannerHeadline != null ? item.bannerHeadline : item.keyword),   // on-image text
    countries: item.geo, articleByFeed: item.articleByFeed,
  };
  // Landing domain per feed: explicit pick wins; "auto"/empty rotates randomly across the
  // feed's domain list. Resolved per item so a batch spreads across domains.
  const domainByFeed = {
    tarzo: pickFeedDomain('tarzo', ctx.opts.tarzoDomain),
    mine: pickFeedDomain('mine', ctx.opts.mineDomain),
    predicto: pickFeedDomain('predicto', ctx.opts.predictoDomain),
  };
  const baseOpts = {
    buyer: ctx.opts.buyer, language: ctx.language, notes: ctx.opts.notes,
    keywordProvider: ctx.opts.keywordProvider, textTemplate: ctx.opts.textTemplate,
    presetId: preset.presetId, presetData: preset.presetData,
    creativeMode: ctx.opts.creativeMode || 'manual', creatives: ctx.opts.creatives || [],
    creativePreset: ctx.opts.creativePreset, creativeInstructions: ctx.opts.creativeInstructions, introText: ctx.opts.introText,
    aspectRatio: ctx.opts.aspectRatio, textSource: ctx.opts.textSource,
    domainByFeed, mineStyle: ctx.opts.mineStyle, mineAdsCategory: ctx.opts.mineAdsCategory,
    // tarzoDomain kept for any older callers/tests that read it directly.
    tarzoDomain: domainByFeed.tarzo,
  };
  // Per-feed article mode: feeds with the same mode launch together; mixed modes split into
  // one campaign per mode-group (Skalio's articleMode is per-campaign). Uniform = one call.
  // Per-item override (the card's "AI Article" button) wins over the launch-wide feed map —
  // lets a single campaign skip a missing manual article without skipping the whole card.
  const modeByFeed = { ...(ctx.opts.articleModeByFeed || {}), ...(item.articleModeByFeed || {}) };
  let groups = feedGroups(ctx.feeds, modeByFeed, ctx.opts.articleMode || 'ai');
  // API version: 'v1' = New (public) API (skl_live token, clean schema), 'v2' (default) = Old (internal).
  const apiVersion = ctx.opts.apiVersion === 'v1' ? 'v1' : 'v2';
  // The public API takes a single article.id, so a multi-feed MANUAL group must become one
  // call per feed (each feed has its own article). AI groups stay multi-feed (feed array OK).
  if (apiVersion === 'v1') {
    groups = groups.flatMap((g) => (g.articleMode === 'manual' && g.feeds.length > 1)
      ? g.feeds.map((f) => ({ articleMode: 'manual', feeds: [f] }))
      : [g]);
  }
  // NEVER auto-retry New (public) API creates: ai-campaigns queues a non-idempotent pipeline,
  // so a timeout/5xx may have ALREADY created the campaign — retrying double-launches. The Old
  // API keeps its retries (it's the working path the user relies on). The client still handles
  // 429s internally with backoff for both.
  const retries = apiVersion === 'v1' ? 0 : Number(ctx.opts.retries ?? process.env.LAUNCH_RETRIES ?? 3);
  const retryMs = Number(ctx.opts.retryMs ?? process.env.LAUNCH_RETRY_MS ?? 2000);
  const send = async (fn) => {
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try { return { ok: true, r: await fn(), attempts: attempt + 1 }; }
      catch (e) { lastErr = e; if (attempt < retries) await sleep(retryMs * (attempt + 1)); }
    }
    return { ok: false, error: lastErr?.message || 'failed', attempts: retries + 1 };
  };
  // Multi-language: the harvested keyword launches in EVERY target language (scrape language +
  // any "Also launch in" extras). One call per language × article-group; Skalio's AI localizes
  // keywords/article/creative from the `language` field. Single-language = today's behaviour.
  const languages = (ctx.languages && ctx.languages.length) ? ctx.languages : [ctx.language];
  // A fixed geo TEMPLATE chosen in the UI ("Tier 1 English", "Worldwide", …) is authoritative for the
  // SCRAPE language — use it directly instead of the per-item geo baked in at preview time (which can
  // still hold the competitor's countries if the preview was generated before the template was picked).
  // competitor / ai / custom modes return [] here, so those keep their per-item geo (= spec.countries).
  const fixedGeo = resolveGeo(ctx.opts.geoMode, []);
  const scrapeGeo = (fixedGeo && fixedGeo.length) ? fixedGeo : spec.countries;
  const sent = [];   // [{ feeds, res }] — one entry per (language × group) call
  for (const lang of languages) {
    // Scrape language uses the UI geo (fixed template if chosen, else per-item); EXTRA languages
    // override to their own markets.
    const langCountries = geoForLanguage(lang, ctx.language, scrapeGeo);
    const langSpec = (langCountries === spec.countries) ? spec : { ...spec, countries: langCountries };
    for (const grp of groups) {
      const o = { ...baseOpts, language: lang, feeds: grp.feeds, articleMode: grp.articleMode };
      const body = apiVersion === 'v1' ? buildPublicLaunchPayload(langSpec, o) : buildLaunchPayload(langSpec, o);
      const res = await send(() => (apiVersion === 'v1' ? client.createPublicAICampaign(body) : client.createAICampaign(body)));
      sent.push({ feeds: grp.feeds.length, res });
      // Live progress: count this group's campaigns as soon as it submits (vs. when the whole keyword finishes).
      ctx.onCampaign?.(res.ok ? grp.feeds.length : 0, res.ok ? 0 : grp.feeds.length);
    }
  }
  const attempts = sent.reduce((s, x) => s + (x.res.attempts || 0), 0);
  // Campaigns = one per feed, per language. Launched counts feeds of calls that succeeded.
  const campaignsTotal = sent.reduce((s, x) => s + x.feeds, 0);
  const campaignsLaunched = sent.reduce((s, x) => s + (x.res.ok ? x.feeds : 0), 0);
  const allOk = sent.length > 0 && sent.every((x) => x.res.ok);
  if (allOk) {
    ctx.opts.onLaunched?.(item.keyword);
    const queued = sent.reduce((s, x) => s + (x.res.r?.data?.successful ?? 0), 0) || null;
    // Submitted via a Skalio gateway timeout (502/504) — created but not confirmed in the response.
    const unconfirmed = sent.some((x) => x.res.r?.unconfirmed) || undefined;
    return { keyword: item.keyword, category: cat, ok: true, processId: sent[0].res.r?.processId, queued, attempts, campaignsLaunched, campaignsTotal, unconfirmed };
  }
  return { keyword: item.keyword, category: cat, ok: false, error: sent.find((x) => !x.res.ok)?.res?.error || 'failed', attempts, campaignsLaunched, campaignsTotal };
}

// Group feeds by their article mode. modeByFeed {feed:'ai'|'manual'} wins; else fallbackMode
// applies to all. Returns [{articleMode, feeds:[...]}] — one entry per distinct mode present.
function feedGroups(feeds, modeByFeed, fallbackMode) {
  const modeOf = (f) => modeByFeed ? (modeByFeed[f] === 'manual' ? 'manual' : 'ai') : (fallbackMode === 'manual' ? 'manual' : 'ai');
  const byMode = {};
  for (const f of (feeds || [])) (byMode[modeOf(f)] ||= []).push(f);
  return Object.entries(byMode).map(([articleMode, fs]) => ({ articleMode, feeds: fs }));
}

// Fire campaigns with bounded concurrency (Skalio generates each campaign synchronously,
// so one-at-a-time is very slow). LAUNCH_CONCURRENCY controls how many run at once.
export async function runBatch(client, items, opts = {}) {
  const ctx = { opts, presetFor: opts.presetForCategory || {}, language: launchLanguage(opts.language), feeds: opts.feeds || DEFAULT_FEEDS, languages: launchLanguageSet(opts.language, opts.extraLanguages) };
  const list = items || [];
  const results = new Array(list.length);
  const concurrency = Math.max(1, Number(opts.concurrency || process.env.LAUNCH_CONCURRENCY) || 6);
  const stagger = opts.throttleMs ?? (Number(process.env.LAUNCH_THROTTLE_MS) || 150); // light spacing between starts
  let cursor = 0;
  async function worker() {
    while (cursor < list.length) {
      const i = cursor++;
      if (stagger && i >= concurrency) await sleep(stagger);
      results[i] = await launchOne(client, list[i], ctx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length || 1) }, worker));

  const launchedItems = results.filter((r) => r && r.ok);
  return { launched: launchedItems.length, total: results.length, results, categoryCounts: categoryCounts(launchedItems) };
}
