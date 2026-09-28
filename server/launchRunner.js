// Bulk AI Launch from a competitor feed. Functions take an injected client so
// they're testable. Preview returns rich, editable items; run launches the exact
// items it's given (after the user deletes any), with per-category presets.

import { buildLaunchPayload, parseGeo, bestImageUrl, imagesFromAds, buildFixCreative, isVideoUrl } from './aiLaunch.js';
import { buildPublicLaunchPayload } from './aiLaunchV1.js';
import { DEFAULT_FEEDS, pickFeedDomain, DEFAULT_PROMPT_REF_INSTRUCTIONS } from './launchConfig.js';
import { classifyCategory, complianceBlock, resolveGeo, CATEGORY_LABEL, normalizeMainKeyword, cleanMainKeyword, geoForLanguage } from './launchClassify.js';
import { buildAdText } from './launchText.js';
import { scanImage as realScanImage, visionConfigured } from './complianceVision.js';
import { geoForKeyword, geoAIConfigured } from './geoAI.js';
import { pickBestArticle, languageParts, tokens } from './articleMatch.js';

const LANG = { EN: 'English - en', ES: 'Spanish - es', DE: 'German - de', FR: 'French - fr', IT: 'Italian - it', PT: 'Portuguese - pt' };
const FEED_LABEL = { mine: 'Mine', tarzo: 'Tarzo', predicto: 'Predicto' };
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

// CSV "full" format (mat/tale): each row carries pre-generated pill labels that get PREPENDED into the
// chosen library prompt, filled with that row's pills so every campaign's creative is unique. Edit the
// wording here if the pill-card look needs to change. {n} = pill count, {pill_str} = labels in order.
const PILL_BLOCK = 'a vertical stack of EXACTLY {n} white rounded-rectangle pill cards, each with a small flat line-icon + ONE short label in dark navy semibold, perfectly legible — the labels in order are: {pill_str}. Spell ALL on-image text EXACTLY as given.';
export function fillPillBlock(pills) {
  const list = (Array.isArray(pills) ? pills : []).map((s) => String(s).trim()).filter(Boolean);
  if (!list.length) return '';
  return PILL_BLOCK.replace('{n}', String(list.length)).replace('{pill_str}', list.join(', '));
}
const TIMEZONE = process.env.BOT_TIMEZONE || 'Europe/Skopje';
const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
export const normKeyword = (k) => (k || '').trim().toLowerCase();

// ---- Competitor-video creatives ----------------------------------------------------------------
// Ad-spy hands back a raw adheart .mp4. Facebook can't reliably fetch that, and Skalio's async
// pipeline wants a file-manager file for video ads (same conclusion videoExpand.js reached), so the
// video is downloaded and re-hosted on /public/v1/files before it becomes a creative.
// Cached per SOURCE url for the process: competitors reuse the same video across many keywords, and
// re-uploading it per keyword × feed × language would be slow and burn the upload quota.
// The same applies to competitor STILL images (Competitor image 1:1): the raw ads-spy/adheart URL is
// not accepted as a creative, so it's re-hosted the same way and the file-manager URL is launched.
const MEDIA_HOST_CACHE = new Map();   // adspy media url -> skalio file-manager url (videos + images)
export function _clearVideoHostCache() { MEDIA_HOST_CACHE.clear(); }   // test hook (name kept for callers)
export const _clearMediaHostCache = _clearVideoHostCache;

const imageExt = (u) => (/\.(png|webp|gif|jpe?g)(\?|#|$)/i.exec(String(u || ''))?.[1] || 'jpg').toLowerCase();

async function rehostCompetitorMedia(client, urls, { kind = 'video', language = 'en', vertical = 'general' } = {}) {
  const out = [];
  for (const src of urls) {
    const hit = MEDIA_HOST_CACHE.get(src);
    if (hit) { out.push(hit); continue; }
    // Bounded inside the client: the source is rejected on Content-Length BEFORE any bytes are pulled
    // when it exceeds Skalio's ~4.5 MB /public/v1/files cap, aborted mid-stream if it lies about its
    // length, and abort-timed-out if the CDN hangs. Any of those throws, and launchOne turns it into a
    // per-keyword failure rather than launching a creative Facebook would reject anyway.
    const tag = `adspy-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const file = await client.uploadFileFromUrl({
      url: src,
      filename: kind === 'video' ? `${tag}.mp4` : `${tag}.${imageExt(src)}`,
      // Images: let the source's own Content-Type through (jpeg/png/webp) instead of guessing.
      ...(kind === 'video' ? { contentType: 'video/mp4' } : {}),
      vertical, language,
    });
    if (!file || !file.URL) throw new Error('file-manager returned no URL');
    MEDIA_HOST_CACHE.set(src, file.URL);
    out.push(file.URL);
  }
  return out;
}
const rehostCompetitorVideos = (client, urls, opts = {}) => rehostCompetitorMedia(client, urls, { ...opts, kind: 'video' });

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
// Cross-preview cache of per-keyword article matches, so re-previewing the same keyword doesn't
// re-hit the search API. Keyed by buyer+feed+language+keyword, TTL-bounded.
const ARTICLE_MATCH_CACHE = new Map();   // `${buyer}:${feed}:${lang}:${normKw}` -> { at, result }
const ARTICLE_MATCH_TTL_MS = Number(process.env.ARTICLE_MATCH_TTL_MS) || 15 * 60 * 1000;
export function _clearArticleMatchCache() { ARTICLE_MATCH_CACHE.clear(); }   // test hook

export async function collectTargets(client, params, ctx = {}) {
  const launched = ctx.launched instanceof Set ? ctx.launched : new Set();
  const f = filtersFor(params);
  const quantity = Math.max(1, Math.min(Number(params.quantity) || 1, 200));
  // Scan until we have `quantity` items OR Ad Spy runs out of pages — no artificial cap (duplicates
  // are cheap: filtered BEFORE the per-folder ad fetch). High safety ceiling only guards a runaway.
  // Folders within a page are processed CONCURRENTLY to saturate the 120/min read burst.
  const MAX_PAGES = Math.max(1, Number(process.env.LAUNCH_MAX_PAGES) || 1000);
  // High concurrency on purpose: the per-token rate limiter is the ONLY governor (120 reads/min,
  // burst 120). We want enough workers in flight to drain that burst instantly, never our own cap.
  const SCAN_CONCURRENCY = Math.max(1, Number(process.env.SCAN_CONCURRENCY) || 50);
  const maxImages = Math.max(1, Math.min(Number(params.maxImages) || 2, 3));   // default 2 per campaign
  const stats = { scanned: 0, avoidedCompliance: 0, skippedDuplicate: 0, noImage: 0, oneWord: 0, imageScanned: 0, imageFixed: 0, imageRejected: 0 };
  const items = [];
  const blockedList = [];   // {keyword, term} — the auto-deleted keywords + trigger word
  const dupeList = [];       // keywords skipped because already launched
  const seenThisRun = new Set();   // normalized keywords already taken this run (concurrency dedupe)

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
  // Per-keyword SERVER search: Skalio ranks by relevance over your FULL article pool, which gives far
  // better matches than local scoring over a fetched slice. It's a READ (120/min) — so we parallelize
  // across keywords (below) and cache results within the run AND cross-preview (TTL) to stay fast.
  const articleCache = new Map();   // `${feed}::${normKw}` -> matched|null (within this run)
  const matchInjected = ('searchArticles' in ctx);   // tests inject -> skip the cross-preview cache
  async function matchArticles(cleanedKw) {
    const out = {};
    const nk = normKeyword(cleanedKw);
    await Promise.all(manualFeeds.map(async (feed) => {
      const runKey = `${feed}::${nk}`;
      if (articleCache.has(runKey)) { out[feed] = articleCache.get(runKey); return; }
      const ckey = `${(client && client.buyerCode) || ''}:${feed}:${searchLang}:${nk}`;
      if (!matchInjected) {
        const cached = ARTICLE_MATCH_CACHE.get(ckey);
        if (cached && (Date.now() - cached.at) < ARTICLE_MATCH_TTL_MS) { articleCache.set(runKey, cached.result); out[feed] = cached.result; return; }
      }
      let result = null;
      try {
        // Search the FIRST 4 WORDS of the keyword on the Old API (most articles start with those words),
        // take the FIRST result. 4 words avoids over-broad matches — e.g. "rent to own boats" no longer
        // collapses to "rent to own" and grabs "rent to own gaming computers" for every rent-to-own keyword.
        const q = cleanedKw.split(/\s+/).filter(Boolean).slice(0, 4).join(' ') || cleanedKw;
        const results = (await articleSearchFn({ search: q, feed, language: searchLang, limit: 10 })) || [];
        const a = results[0];
        // Only attach articleUrl when present so the result shape is unchanged for callers that
        // don't have it (keeps the auto-match output identical; URL is captured at launch for warming).
        result = a ? { articleId: a.articleId, articleName: a.headline, ...(a.articleUrl ? { articleUrl: a.articleUrl } : {}) } : null;
      } catch (e) {
        // The misses are almost certainly FAILED calls (429/401/timeout), not 0-row searches — log them.
        if (process.env.LOG_ARTICLE_SEARCH !== 'off') console.log('[article-FAIL] kw=%j feed=%s status=%s: %s', cleanedKw, feed, e && e.status, e && e.message);
      }
      // Cache ONLY successful matches — never cache a null, so a miss is retried fresh next time and a
      // stale "no match" can't mask a fix or a transient error.
      if (result) {
        articleCache.set(runKey, result);
        if (!matchInjected) ARTICLE_MATCH_CACHE.set(ckey, { at: Date.now(), result });
      }
      out[feed] = result;
    }));
    return out;
  }

  // Process ONE folder -> a preview item (or a filtered-out stat). Shared state (items/stats/lists)
  // is mutated directly; JS is single-threaded so each sync check+add before an `await` is atomic.
  async function processFolder(folder) {
    if (items.length >= quantity) return;
    stats.scanned++;
    // clean junk tokens/numbers, then jobs->careers — for the CAMPAIGN keyword only.
    const cleaned = cleanMainKeyword(normalizeMainKeyword(folder.main_keyword));
    const words = cleaned.split(/\s+/).filter(Boolean);
    if (words.length < 2) { stats.oneWord++; return; }   // skip 1-word keywords
    // Ad lookup MUST use the ORIGINAL keyword (the exact Ad Spy index key). Cleaning strips trailing
    // ids/years ("… In 2026 884899" -> "… In 2026"), which would never match the folder -> "no image".
    const searchKw = folder.main_keyword;
    // Keyword compliance blocking is OFF by default (buyer request, Sep 2026) — the term is still
    // detected and carried on the card as `complianceTerm` so it stays visible, but the keyword is no
    // longer dropped. Send params.complianceFilter === true (UI toggle) to turn blocking back on.
    const term = complianceBlock(cleaned);
    if (term && params.complianceFilter === true) { stats.avoidedCompliance++; blockedList.push({ keyword: cleaned, term }); return; }
    if (term) stats.flaggedCompliance = (stats.flaggedCompliance || 0) + 1;
    // article needs >=4 words: pad 2-3 word keywords with "Guide 2026".
    const kw = words.length <= 3 ? `${cleaned} Guide 2026` : cleaned;
    const nk = normKeyword(kw);
    if (launched.has(nk)) { stats.skippedDuplicate++; dupeList.push(kw); return; }
    if (seenThisRun.has(nk)) return;   // another folder this run already produced this keyword
    seenThisRun.add(nk);

    let ads = [];
    try { ads = await client.adSpyKeywordAds({ keyword: searchKw, ...f }); } catch { /* */ }
    let images = imagesFromAds(ads, maxImages);
    if (!images.length) { stats.noImage++; return; }
    const primary = ads.find((a) => bestImageUrl(a) && parseGeo(a.geo).length) || ads.find((a) => bestImageUrl(a)) || ads[0];

    // Vision compliance: compliant images stay manual; flagged images become gpt-image-2-low
    // fix-creatives; scan-errors are dropped. Campaign dropped only if nothing usable remains.
    let fixCreatives = [];
    let imageReview;
    // Vision is an IMAGE model: handing it an .mp4 makes the fetch/sharp step throw and scanImage
    // fails CLOSED, so with mediaType=video every keyword would be silently blocked. Videos bypass
    // the scan and are carried through unscanned; only still images are reviewed.
    const videoMedia = images.filter((im) => isVideoUrl(im.URL));
    const stillMedia = images.filter((im) => !isVideoUrl(im.URL));
    const videoReview = videoMedia.map((im) => ({ url: im.URL, status: 'ok', reason: 'video — not scanned' }));
    if (scanFn && stillMedia.length) {
      const verdicts = await Promise.all(stillMedia.map((img) => scanFn({ url: img.URL, keyword: kw })));
      stats.imageScanned += stillMedia.length;
      const kept = [];
      const reasons = [];
      imageReview = [];
      verdicts.forEach((v, i) => {
        const url = stillMedia[i].URL;
        if (v && v._error) { stats.imageRejected++; reasons.push(v.reasons?.[0] || 'scan error'); imageReview.push({ url, status: 'dropped', reason: v.reasons?.[0] || 'scan error' }); return; }
        if (v && v.compliant && (v.hasIntroText || !v.hasText)) { kept.push(stillMedia[i]); imageReview.push({ url, status: 'ok' }); return; }
        const introOnly = !!(v && v.compliant);
        stats.imageFixed++;
        if (!introOnly && v?.reasons?.[0]) reasons.push(v.reasons[0]);
        fixCreatives.push(buildFixCreative(stillMedia[i], v, fixCreatives.length, { introText: params.introText, introOnly, aspectRatio: params.aspectRatio }));
        imageReview.push({ url, status: 'fix', reason: introOnly ? 'add intro text' : (v?.reasons?.[0] || 'non-compliant') });
      });
      imageReview = imageReview.concat(videoReview);
      if (!kept.length && !fixCreatives.length && !videoMedia.length) {
        blockedList.push({ keyword: kw, term: `image: ${reasons[0] || 'non-compliant'}` });
        return;
      }
      images = kept.concat(videoMedia);
    } else {
      imageReview = stillMedia.map((im) => ({ url: im.URL, status: 'ok' })).concat(videoReview);
    }

    const category = classifyCategory(kw);
    const { primaryText, headline } = buildAdText(kw, category);   // always-manual compliant text
    const competitorGeo = parseGeo(primary?.geo);
    let geo;
    if (params.geoMode === 'ai') {
      const langName = launchLanguage(params.language).split(' - ')[0];
      const ai = await geoForKeyword(kw, { language: langName, category });
      geo = ai.length ? ai : competitorGeo;
    } else if (params.geoMode === 'custom') {
      const custom = [...new Set(params.customGeo || [])];
      geo = custom.length ? custom : competitorGeo;
    } else {
      geo = resolveGeo(params.geoMode, competitorGeo);
    }
    if (items.length >= quantity) return;   // re-check after the awaits — another worker may have filled up
    items.push({
      keyword: kw,
      // Stable dedupe identity = the SYSTEM-derived keyword (pre-edit). Editing `keyword` in the UI
      // won't bypass dedupe, and the same Ad Spy topic with a different trailing id maps here too
      // (cleaning strips the id). Recorded as launched + checked on the next scan.
      sourceKey: kw,
      bannerHeadline: kw,   // text the AI creative renders on the image (creativeSettings.headline); editable per card
      competitors: folder.count,
      category,
      geo,
      // Kept alongside `geo` so a card can switch back to "Competitor's countries" after the buyer picks
      // a different geo for just that card. geoMode stays null = "follow the launch-wide Geo setting".
      competitorGeo,
      geoMode: null,
      ...(term ? { complianceTerm: term } : {}),   // flagged but NOT blocked (see complianceFilter above)
      images,
      fixCreatives,
      imageReview,
      imageCount: images.length + fixCreatives.length,
      fixedCount: fixCreatives.length,
      headline,
      primaryText,
      adHeadline: (primary && primary.description) || '',
      adPrimaryText: (primary && primary.texts) || '',
      articleByFeed: null,   // filled in a parallel pass after the loop (manual feeds only)
      _cleaned: cleaned,     // un-padded keyword used for article matching (removed before return)
    });
    ctx.onProgress?.(items, stats);   // stream the new item to the background preview job
  }

  // Scan pages until we have `quantity` items or Ad Spy is exhausted. Folders within a page run
  // CONCURRENTLY, and we PREFETCH the next page WHILE processing the current one — so there's never
  // an idle gap waiting on a page fetch and the per-folder ad reads stay pinned to the 120/min burst.
  // Fetch one page of folders, RETRYING on a timeout/error before giving up. The public API can time
  // out mid-scan; without retries a single slow page is read as "no more keywords" and truncates the
  // whole preview (the "only 14 keywords" bug). Only a genuinely empty page ([]) means exhaustion.
  const fetchPage = async (page) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try { return await client.adSpyKeywordFolders({ ...f, page, limit: 50 }); }
      catch (e) {
        if (attempt < 2) { await sleep(1000 * (attempt + 1)); continue; }
        if (process.env.LOG_SCAN !== 'off') console.warn('[scan page-fetch failed after retries] page=%s: %s', page, e && e.message);
        return null;
      }
    }
  };
  const runPage = async (folders) => {
    let idx = 0;
    const worker = async () => { while (idx < folders.length && items.length < quantity) await processFolder(folders[idx++]); };
    await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, folders.length) }, worker));
  };
  let pagesScanned = 0, exhausted = false, page = 1;
  let pending = fetchPage(1);   // current page's folders (a promise, already in flight)
  while (true) {
    const folders = await pending;
    if (!folders || folders.length === 0) { exhausted = true; break; }   // Ad Spy ran out
    pagesScanned = page;
    const isLast = folders.length < 50;
    // start the NEXT page fetch BEFORE processing the current page → fully overlapped, no gap
    pending = (!isLast && page < MAX_PAGES) ? fetchPage(page + 1) : null;
    await runPage(folders);
    ctx.onProgress?.(items, stats);
    if (items.length >= quantity) break;   // got enough (a dangling prefetch just resolves & is discarded)
    if (isLast) { exhausted = true; break; }   // short page = last page in Ad Spy
    if (page >= MAX_PAGES) break;               // safety ceiling (not true exhaustion)
    page += 1;
  }
  if (items.length > quantity) items.length = quantity;   // trim any small concurrency overshoot
  stats.pagesScanned = pagesScanned;
  stats.exhausted = exhausted;

  // Manual-article matching: run all keywords' lookups in parallel (bounded) instead of one
  // at a time. Reads burst up to the 120/min cap, and this happens at PREVIEW (not launch),
  // so it doesn't compete with the launch's rate budget. Same per-keyword search + best-of-N.
  if (manualFeeds.length && articleSearchFn && items.length) {
    // Phase 2: keywords are all found; now match a manual article per feed. Tell the UI so it can
    // show "Searching articles X/Y" instead of looking frozen. Article search is a READ (120/min
    // per token); the limiter paces it, so we can run a healthy pool to stay cap-bound, not latency-bound.
    ctx.onPhase?.('articles', items.length);
    // Match articles per keyword via server search, run CONCURRENTLY across keywords to saturate the
    // 120/min read burst (same idea as the scan). Cache + dedupe keep repeats instant.
    const POOL = Math.max(1, Number(process.env.ARTICLE_MATCH_CONCURRENCY) || 12);   // gentle: the Old API article endpoint 500s ("timed out") under heavy concurrency
    let cursor = 0, done = 0;
    const worker = async () => {
      while (cursor < items.length) {
        const it = items[cursor++];
        try { it.articleByFeed = await matchArticles(it._cleaned); } catch { /* leave null */ }
        done += 1;
        ctx.onArticleTick?.(done);
        if (done % 5 === 0) ctx.onProgress?.(items, stats);   // stream fills as they resolve
      }
    };
    await Promise.all(Array.from({ length: Math.min(POOL, items.length) }, worker));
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
  // Custom Preset (New API only): no saved preset — the per-feed config + hardcoded fields drive the
  // payload, so skip the category-preset lookup/guard entirely.
  const customPreset = !!ctx.opts.customPreset && ctx.opts.apiVersion === 'v1';
  // Auto-tROAS presets are PER FEED now: ctx.presetFor = { feed: { cat: preset } }. Each feed's preset
  // is resolved per group below and HARD-SKIPPED if missing — so we don't bail the whole keyword here.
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
  // Competitor VIDEO creative: swap the scraped adheart .mp4s for Skalio-hosted copies, and drop any
  // still images on the card (a video ad is video-only). New API only — the Old API's
  // manualCreativeFiles path has no video handling.
  if (ctx.opts.creativeMode === 'video') {
    if (ctx.opts.apiVersion !== 'v1') {
      return { keyword: item.keyword, category: cat, ok: false, skipped: 'Competitor video requires the New Api' };
    }
    const srcs = (item.images || []).map((im) => im.URL).filter(isVideoUrl);
    if (!srcs.length) {
      return { keyword: item.keyword, category: cat, ok: false, skipped: 'no competitor video for this keyword' };
    }
    const shortLang = (String(ctx.language).includes(' - ') ? String(ctx.language).split(' - ')[1] : 'en').toLowerCase();
    try {
      const hosted = await rehostCompetitorVideos(client, srcs, { language: shortLang });
      spec.images = hosted.map((URL, i) => ({ id: `adspy-video-${i}`, URL, name: 'ads-spy', type: 'video', source: 'ads-spy' }));
      spec.fixCreatives = [];
    } catch (e) {
      const tooBig = e?.status === 413 || /payload too large|413/i.test(e?.message || '');
      return { keyword: item.keyword, category: cat, ok: false,
        error: tooBig ? 'video too large for Skalio file upload (~4.5 MB cap)' : `video re-host failed: ${e.message}` };
    }
  }
  // Competitor IMAGE 1:1 (creativeMode 'manual') on the New API: same principle as video — the raw
  // ads-spy/adheart image URL is not accepted as a creative, so each still is uploaded to Skalio's
  // file manager first and the file-manager URL is what gets launched. Videos on the card are dropped
  // here (this is an image ad). The Old API keeps its own ads-spy file objects, untouched.
  if (ctx.opts.creativeMode === 'manual' && ctx.opts.apiVersion === 'v1') {
    const srcs = (item.images || []).map((im) => im.URL).filter((u) => u && !isVideoUrl(u));
    if (!srcs.length) {
      return { keyword: item.keyword, category: cat, ok: false, skipped: 'no competitor image for this keyword' };
    }
    const shortLang = (String(ctx.language).includes(' - ') ? String(ctx.language).split(' - ')[1] : 'en').toLowerCase();
    try {
      const hosted = await rehostCompetitorMedia(client, srcs, { kind: 'image', language: shortLang });
      spec.images = hosted.map((URL, i) => ({ id: `adspy-image-${i}`, URL, name: 'ads-spy', type: 'image', source: 'ads-spy' }));
    } catch (e) {
      const tooBig = e?.status === 413 || /payload too large|413/i.test(e?.message || '');
      return { keyword: item.keyword, category: cat, ok: false,
        error: tooBig ? 'image too large for Skalio file upload (~4.5 MB cap)' : `image re-host failed: ${e.message}` };
    }
  }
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
    customPreset, customByFeed: ctx.opts.customByFeed, category: cat,   // presetId/presetData resolved PER FEED in the loop
    creativeMode: ctx.opts.creativeMode || 'manual', creatives: ctx.opts.creatives || [],
    creativePreset: ctx.opts.creativePreset, creativeInstructions: ctx.opts.creativeInstructions, introText: ctx.opts.introText,
    creativePrompts: ctx.opts.creativePrompts,   // prompts-mode: chosen prompt instructions (one creative each)
    creativeRefImages: ctx.opts.creativeRefImages,   // prompts-mode (reference): chosen previews as reference images
    cta: ctx.opts.cta,                               // on-image button label
    aspectRatio: ctx.opts.aspectRatio, textSource: ctx.opts.textSource,
    domainByFeed, mineStyle: ctx.opts.mineStyle, mineAdsCategory: ctx.opts.mineAdsCategory,
    // tarzoDomain kept for any older callers/tests that read it directly.
    tarzoDomain: domainByFeed.tarzo,
  };
  // CSV "full" format: prepend this row's filled pill block to EACH chosen library prompt, so the row's
  // unique pills drive its creative. No pills (or non-prompts creative) = unchanged.
  if (Array.isArray(item.pills) && item.pills.length) {
    const block = fillPillBlock(item.pills);
    if (block) {
      const base = (Array.isArray(baseOpts.creativePrompts) && baseOpts.creativePrompts.length) ? baseOpts.creativePrompts : [''];
      baseOpts.creativePrompts = base.map((p) => `${block}\n\n${p || ''}`.trim());
      // Reference mode: the pills ride along ahead of the default keep-the-design instructions.
      baseOpts.promptRefInstructions = `${block}\n\n${DEFAULT_PROMPT_REF_INSTRUCTIONS}`;
    }
  }
  // Per-feed article mode: feeds with the same mode launch together; mixed modes split into
  // one campaign per mode-group (Skalio's articleMode is per-campaign). Uniform = one call.
  // Per-item override (the card's "AI Article" button) wins over the launch-wide feed map —
  // lets a single campaign skip a missing manual article without skipping the whole card.
  const modeByFeed = { ...(ctx.opts.articleModeByFeed || {}), ...(item.articleModeByFeed || {}) };
  // Per-feed launch counts: this item launches only to its assigned feeds (top-N per feed). Items beyond
  // every feed's count launch to NO feed (but are still deduped, recorded upfront in the route).
  const itemFeeds = Array.isArray(item.launchFeeds) ? item.launchFeeds : ctx.feeds;
  if (!itemFeeds.length) return { keyword: item.keyword, category: cat, ok: true, campaignsLaunched: 0, campaignsTotal: 0 };
  let groups = feedGroups(itemFeeds, modeByFeed, ctx.opts.articleMode || 'ai');
  // API version: 'v1' = New (public) API (skl_live token, clean schema), 'v2' (default) = Old (internal).
  const apiVersion = ctx.opts.apiVersion === 'v1' ? 'v1' : 'v2';
  // v1 splits one ai-campaigns call PER FEED so each feed uses its OWN preset (auto mode = its MM/TZ
  // Troas100 preset, carrying that feed's pixel/account/bid/budget), its own article (manual mode), etc.
  if (apiVersion === 'v1') {
    groups = groups.flatMap((g) => g.feeds.length > 1 ? g.feeds.map((f) => ({ articleMode: g.articleMode, feeds: [f] })) : [g]);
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
  // CSV "full" format per-row override: item.csvLang = the single language this row launches in
  // (replaces the global language set + ignores "Also launch in" for this item).
  const csvGeo = (Array.isArray(item.csvGeo) && item.csvGeo.length) ? item.csvGeo : null;   // forced country set (all in ONE campaign)
  const languages = item.csvLang
    ? [launchLanguage(item.csvLang)]
    : ((ctx.languages && ctx.languages.length) ? ctx.languages : [ctx.language]);
  // A fixed geo TEMPLATE chosen in the UI ("Tier 1 English", "Worldwide", …) is authoritative for the
  // SCRAPE language — use it directly instead of the per-item geo baked in at preview time (which can
  // still hold the competitor's countries if the preview was generated before the template was picked).
  // competitor / ai modes return [] here, so those keep their per-item geo (= spec.countries).
  const fixedGeo = resolveGeo(ctx.opts.geoMode, []);
  // Custom geo: the chosen country codes live in ctx.opts.customGeo. The ad-spy flow ALSO bakes them into
  // item.geo at preview time, but CSV launches have NO preview (item.geo = []), so without this they'd send
  // no countries and Skalio defaults to WORLDWIDE. Applying customGeo here fixes CSV "US only" → US.
  const customGeo = (ctx.opts.geoMode === 'custom' && Array.isArray(ctx.opts.customGeo) && ctx.opts.customGeo.length) ? ctx.opts.customGeo : null;
  // A card whose geo the buyer changed on its own (item.geoMode set) keeps THAT choice — without this the
  // launch-wide template above silently overwrote every per-card pick. Empty result (e.g. AI returned
  // nothing) falls back to the card's competitor countries, then to the launch-wide logic.
  const cardGeo = item.geoMode
    ? ((Array.isArray(item.geo) && item.geo.length) ? item.geo
      : (Array.isArray(item.competitorGeo) && item.competitorGeo.length) ? item.competitorGeo : null)
    : null;
  // Precedence: CSV per-row geo > per-card choice > launch-wide custom > launch-wide template > preview geo.
  const scrapeGeo = csvGeo || cardGeo || customGeo || ((fixedGeo && fixedGeo.length) ? fixedGeo : spec.countries);
  const sent = [];   // [{ feeds, res }] — one entry per (language × group) call
  const warmMap = new Map();   // articleUrl -> {articleUrl, agrsaid, feed, keyword} — manual landings to warm later (deduped)
  const presetSkips = new Set();   // "Mine: no Housing preset" — feeds hard-skipped for a missing MM/TZ preset
  for (const lang of languages) {
    // Scrape language uses the UI geo (fixed template if chosen, else per-item); EXTRA languages
    // override to their own markets.
    // CSV per-row geo override → use its countries verbatim (no per-language remap). Otherwise the normal
    // scrape-vs-extra-language geo logic applies.
    const langCountries = csvGeo || geoForLanguage(lang, ctx.language, scrapeGeo);
    const langSpec = (langCountries === spec.countries) ? spec : { ...spec, countries: langCountries };
    for (const grp of groups) {
      // Per-feed preset (auto mode): the feed uses its OWN MM/TZ Troas100 [category] preset. HARD-SKIP
      // the feed if it's missing — the other feed still launches. (Custom preset path supplies no preset.)
      let preset = null;
      if (!customPreset) {
        const feed = grp.feeds[0];
        preset = (ctx.presetFor[feed] && ctx.presetFor[feed][cat]) || null;
        if (!preset) { presetSkips.add(`${FEED_LABEL[feed] || feed}: no ${CATEGORY_LABEL[cat]} preset`); continue; }
      }
      // Per-feed campaign note: each feed's launch uses its OWN note (falls back to a shared note, then '').
      const feedNote = (ctx.opts.notesByFeed && ctx.opts.notesByFeed[grp.feeds[0]]) ?? ctx.opts.notes ?? '';
      const o = { ...baseOpts, language: lang, feeds: grp.feeds, articleMode: grp.articleMode, presetId: preset?.presetId, presetData: preset?.presetData, notes: feedNote };
      const body = apiVersion === 'v1' ? buildPublicLaunchPayload(langSpec, o) : buildLaunchPayload(langSpec, o);
      const res = await send(() => (apiVersion === 'v1' ? client.createPublicAICampaign(body) : client.createAICampaign(body)));
      sent.push({ feeds: grp.feeds.length, res });
      // Capture MANUAL landing URLs of successful launches so Auto Open Articles can warm them
      // directly (covers older reused articles not in a today-only /articles pull).
      if (res.ok && grp.articleMode === 'manual') {
        for (const feed of grp.feeds) {
          const art = (langSpec.articleByFeed || {})[feed];
          if (art && art.articleUrl) warmMap.set(art.articleUrl, { articleUrl: art.articleUrl, agrsaid: art.articleId || '', feed, keyword: item.keyword });
        }
      }
      // Live progress: count this group's campaigns as soon as it submits (vs. when the whole keyword finishes).
      ctx.onCampaign?.(res.ok ? grp.feeds.length : 0, res.ok ? 0 : grp.feeds.length);
    }
  }
  const warmArticles = [...warmMap.values()];
  const attempts = sent.reduce((s, x) => s + (x.res.attempts || 0), 0);
  // Campaigns = one per feed, per language. Launched counts feeds of calls that succeeded.
  const campaignsTotal = sent.reduce((s, x) => s + x.feeds, 0);
  const campaignsLaunched = sent.reduce((s, x) => s + (x.res.ok ? x.feeds : 0), 0);
  const skipNote = presetSkips.size ? [...presetSkips].join('; ') : null;
  // Nothing attempted = every feed was hard-skipped for a missing preset.
  if (!sent.length) {
    return { keyword: item.keyword, category: cat, ok: false, skipped: skipNote || `no ${CATEGORY_LABEL[cat]} preset configured` };
  }
  const allOk = sent.every((x) => x.res.ok);
  if (allOk) {
    // Dedupe ONLY when nothing was skipped — a feed skipped for a missing preset should re-run once the
    // buyer adds the preset (we accept the already-launched feed could re-fire on that retry).
    if (!skipNote) ctx.opts.onLaunched?.(item.sourceKey || item.keyword);
    const queued = sent.reduce((s, x) => s + (x.res.r?.data?.successful ?? 0), 0) || null;
    // Submitted via a Skalio gateway timeout (502/504) — created but not confirmed in the response.
    const unconfirmed = sent.some((x) => x.res.r?.unconfirmed) || undefined;
    return { keyword: item.keyword, category: cat, ok: true, processId: sent[0].res.r?.processId, queued, attempts, campaignsLaunched, campaignsTotal, unconfirmed, ...(skipNote ? { skipped: skipNote } : {}), ...(warmArticles.length ? { warmArticles } : {}) };
  }
  return { keyword: item.keyword, category: cat, ok: false, error: sent.find((x) => !x.res.ok)?.res?.error || 'failed', attempts, campaignsLaunched, campaignsTotal, ...(skipNote ? { skipped: skipNote } : {}) };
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
