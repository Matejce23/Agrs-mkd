// V1 launch payload builder — for the PUBLIC API (https://www.skalio.io/public/v1/ai-campaigns).
// This is the documented, supported endpoint with a clean `creative` object
// (mode/templateMode/textSource/referenceImage). Built from the SAME preview `spec`
// the V2 (internal) builder uses, so the UI/preview is identical — only the launch differs.
//
// Docs shape (AI reference creative):
//   creative: { mode:"ai", model, templateMode:"reference", textSource:"reference",
//               referenceImage:<url>, instructions, textStyle?, introText? }
//   manual:   creative: { mode:"manual", files:[{URL}] }
// Article/keywords/texts default to AI generation server-side.

import { DEFAULT_FEEDS, DEFAULT_FEED_SETUP } from './launchConfig.js';

// Public feedSetupConfig: { <feed>: { domain } } (just the landing domain).
function publicFeedSetup(feeds) {
  const out = {};
  for (const f of feeds || []) {
    const d = DEFAULT_FEED_SETUP[f]?.domain;
    if (d) out[f] = { domain: d };
  }
  return Object.keys(out).length ? out : undefined;
}

export function buildPublicCreative(spec, opts = {}) {
  const images = spec.images || [];
  const generalAi = opts.creativeMode === 'ai' && opts.creativePreset === 'general';
  // AI reference: use the (first) competitor image as the style reference. The public API
  // takes ONE referenceImage per creative; multiple variations share it.
  if (generalAi && images[0]) {
    const intro = opts.introText || '';
    return {
      mode: 'ai',
      model: opts.imageModel || 'gpt-image-2-low',
      templateMode: 'reference',
      textSource: 'reference',
      referenceImage: images[0].URL,
      headline: spec.bannerHeadline || '',   // on-image text (empty -> Skalio uses the main keyword)
      instructions: opts.creativeInstructions || '',
      ...(intro ? { textStyle: 'intro', introText: intro } : {}),
    };
  }
  // Manual: each competitor image becomes one ad variation.
  return { mode: 'manual', files: images.map((i) => ({ URL: i.URL })) };
}

export function buildPublicLaunchPayload(spec, opts = {}) {
  const feeds = opts.feeds || DEFAULT_FEEDS;
  const countries = (spec.countries && spec.countries.length) ? spec.countries : ['WW'];
  const feedSetup = publicFeedSetup(feeds);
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
    presetId: opts.presetId,
    ...(feedSetup ? { feedSetupConfig: feedSetup } : {}),
    // AI generation pieces (Skalio generates server-side):
    article: { mode: 'ai' },
    keywords: { mode: 'ai', provider: opts.keywordProvider || 'openai' },
    texts: { mode: 'ai', amount: 1 },
    creative: buildPublicCreative(spec, opts),
  };
}
