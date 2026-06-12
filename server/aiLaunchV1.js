// New API launch payload builder — PUBLIC API (https://www.skalio.io/public/v1/ai-campaigns).
// Documented, supported endpoint with a clean discriminated-union body. Built from the SAME
// preview `spec` the Old API (internal) builder uses, so preview is identical — only launch differs.
//
// Mirrors the Old API exactly where it matters:
//   • preset system: send the buyer's `presetId` (bundles account/budget/bid/placements/pixel),
//     same id the Old API uses. Each buyer authenticates with their own skl_live_ token.
//   • reference creative: { mode:'ai', model:'gpt-image-2-low', templateMode:'reference',
//                           referenceImage:<url>, headline:<banner text>, variations:[...] }.
//     The public creative has NO textSource — the on-image text is driven by `headline`
//     (our banner text). Empty headline => AI writes one from the keyword, so we always
//     send the banner text to reproduce the Old-API "keyword" behaviour.
//   • manual creative: { mode:'manual', files:[{URL}] } — one ad per competitor image.
//   • article: { mode:'ai' } or { mode:'manual', id:<AGRSAID> }.
//   • keywords/texts: AI-generated server-side (provider from the UI; gemini default).

import { DEFAULT_FEEDS, DEFAULT_FEED_SETUP, DEFAULT_PRESET_ID, DEFAULT_AI_CREATIVE_INSTRUCTIONS } from './launchConfig.js';

// Public API image model. The public docs list gemini-* but gpt-image-2-low is ALSO accepted
// (just undocumented) and is the only model we use — same as the Old API.
const PUBLIC_IMAGE_MODEL = 'gpt-image-2-low';

// Public feedSetupConfig: { <feed>: { domain, ... } }. Reuse the same per-feed setup the Old
// API uses (domain + articleStyle/adsCategory/url_structure), so landing pages match.
// tarzoDomain (optional) overrides the Tarzo landing domain for this launch.
function publicFeedSetup(feeds, tarzoDomain) {
  const out = {};
  for (const f of feeds || []) {
    const base = DEFAULT_FEED_SETUP[f];
    if (!base) continue;
    out[f] = (f === 'tarzo' && tarzoDomain) ? { ...base, domain: tarzoDomain } : base;
  }
  return Object.keys(out).length ? out : undefined;
}

export function buildPublicCreative(spec, opts = {}) {
  const images = spec.images || [];
  const generalAi = opts.creativeMode === 'ai' && opts.creativePreset === 'general';
  // AI reference creative: each competitor image is a style reference; gpt-image-2-low
  // regenerates it under the saved instructions. One ad per image (via `variations` when >1).
  if (generalAi && images.length) {
    const intro = opts.introText || '';
    // Text Source (from the UI): 'keyword' (default) => send the banner text as the on-image
    // headline; 'reference' => send headline:"" so we can test whether the API falls back to
    // the main keyword. The public creative has no textSource field, so headline is the lever.
    const headline = (opts.textSource === 'reference') ? '' : (spec.bannerHeadline || '');
    const instructions = (opts.creativeInstructions != null) ? opts.creativeInstructions : DEFAULT_AI_CREATIVE_INSTRUCTIONS;
    const base = {
      mode: 'ai',
      model: PUBLIC_IMAGE_MODEL,
      templateMode: 'reference',
      headline,
      instructions,
      textStyle: intro ? 'intro' : 'no_intro',
      ...(intro ? { introText: intro } : {}),
      ...(opts.aspectRatio ? { aspectRatio: opts.aspectRatio } : {}),
    };
    if (images.length === 1) {
      base.referenceImage = images[0].URL;
    } else {
      // One ad per image. Each variation inherits model/instructions/textStyle from `base`
      // and carries its own reference image + the banner headline.
      base.variations = images.map((img) => ({ referenceImage: img.URL, templateMode: 'reference', headline }));
    }
    return base;
  }
  // Manual: each competitor image becomes one ad (1–10). URLs must be reachable by Facebook —
  // ads-spy GCS URLs are public, same as the Old API sends.
  return { mode: 'manual', files: images.map((i) => ({ URL: i.URL })) };
}

export function buildPublicLaunchPayload(spec, opts = {}) {
  const feeds = opts.feeds || DEFAULT_FEEDS;
  const countries = (spec.countries && spec.countries.length) ? spec.countries : ['WW'];
  const feedSetup = publicFeedSetup(feeds, opts.tarzoDomain);
  const manualArticle = opts.articleMode === 'manual';
  // Manual mode attaches an existing article by AGRSAID. The public API takes a single
  // article.id, so the runner splits manual launches to one feed per call — here we read
  // the first feed that has a matched article.
  let articleId = null;
  if (manualArticle && spec.articleByFeed) {
    for (const f of feeds) {
      const a = spec.articleByFeed[f];
      if (a && a.articleId) { articleId = a.articleId; break; }
    }
  }
  return {
    platform: 'Facebook',
    mediaBuyer: opts.buyer,
    feed: feeds,
    vertical: opts.vertical || 'general',
    language: opts.language || 'English - en',
    mainKeyword: spec.keyword,
    country: countries,
    notes: opts.notes || '',
    campaignsAmount: 1,
    presetId: opts.presetId || DEFAULT_PRESET_ID,
    ...(feedSetup ? { feedSetupConfig: feedSetup } : {}),
    article: manualArticle ? { mode: 'manual', ...(articleId ? { id: articleId } : {}) } : { mode: 'ai' },
    keywords: { mode: 'ai', provider: opts.keywordProvider || 'openai' },
    texts: { mode: 'ai', amount: 1 },
    creative: buildPublicCreative(spec, opts),
  };
}
