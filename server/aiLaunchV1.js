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

import { DEFAULT_FEEDS, DEFAULT_PRESET_ID, DEFAULT_AI_CREATIVE_INSTRUCTIONS, DEFAULT_PROMPT_REF_INSTRUCTIONS, NO_SERIF_RULE, buildFeedSetup, CUSTOM_PIXEL_BY_FEED } from './launchConfig.js';

// Custom Preset: target ROAS comes from the UI as a PERCENT (100 = 1.0). The API wants a decimal.
const roasDecimal = (pct) => { const n = Number(pct); return (Number.isFinite(n) && n > 0) ? n / 100 : 0.7; };

// Meta retired the "Credit" special ad category — send FINANCIAL_PRODUCTS_SERVICES instead.
const SPECIAL_CATEGORY_API = { credit: 'FINANCIAL_PRODUCTS_SERVICES', employment: 'employment', housing: 'housing' };
const specialCategoryApi = (cat) => (cat && cat !== 'none' ? (SPECIAL_CATEGORY_API[cat] || cat) : undefined);

// Public API image model. The public docs list gemini-* but gpt-image-2-low is ALSO accepted
// (just undocumented) and is the only model we use — same as the Old API.
const PUBLIC_IMAGE_MODEL = 'gpt-image-2-low';

export function buildPublicCreative(spec, opts = {}) {
  const images = spec.images || [];
  // On-image button label ("Learn More" / "Read More" / custom). Sent on the creative AND every variation
  // (variations don't inherit top-level fields). Empty = let Skalio decide (previous behaviour).
  const ctaField = opts.cta ? { cta: String(opts.cta) } : {};
  // Prompts mode — IMAGE REFERENCE: each chosen prompt's preview image (already on the file manager) is
  // the reference; default instructions keep its design and swap in our headline/intro/CTA. One ad per
  // prompt. Always sends the banner headline — "keep the reference's text" would copy the preview's topic.
  // Each ref is { url, instructions } (per-prompt: plain vs photo background); a bare URL string still works.
  const refs = (opts.creativeMode === 'ai' && opts.creativePreset === 'prompts' && Array.isArray(opts.creativeRefImages))
    ? opts.creativeRefImages.map((r) => (typeof r === 'string' ? { url: r } : r)).filter((r) => r && r.url).slice(0, 10) : [];
  if (refs.length) {
    const headline = spec.bannerHeadline || spec.keyword || '';
    const instr = (r) => [opts.promptRefPrefix, r.instructions || DEFAULT_PROMPT_REF_INSTRUCTIONS].filter(Boolean).join('\n\n');
    const intro = opts.introText || '';
    const introFields = intro ? { textStyle: 'intro', introText: intro } : { textStyle: 'no_intro' };
    const aspect = opts.aspectRatio ? { aspectRatio: opts.aspectRatio } : {};
    const base = { mode: 'ai', model: PUBLIC_IMAGE_MODEL, templateMode: 'reference', referenceImage: refs[0].url, headline, instructions: instr(refs[0]), ...introFields, ...aspect, ...ctaField };
    if (refs.length > 1) base.variations = refs.map((r) => ({ referenceImage: r.url, templateMode: 'reference', headline, instructions: instr(r), ...introFields, ...aspect, ...ctaField }));
    return base;
  }
  // Prompts mode: each chosen Prompt-Library prompt becomes ONE creative, generated purely from its
  // instructions via templateMode:'template' (NO reference image, NO saved-layout `template` id).
  // Count of prompts = count of creatives. Banner text (headline) + intro + aspect are untouched.
  const promptsAi = opts.creativeMode === 'ai' && opts.creativePreset === 'prompts'
    && Array.isArray(opts.creativePrompts) && opts.creativePrompts.length;
  if (promptsAi) {
    // Every prompt ends with the no-serif rule (buyer rule) — it overrides any serif font the prompt names.
    const prompts = opts.creativePrompts.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 10)
      .map((s) => `${s}\n\n${NO_SERIF_RULE}`);
    if (prompts.length) {
      const headline = (opts.textSource === 'reference') ? '' : (spec.bannerHeadline || '');
      const intro = opts.introText || '';
      const introFields = intro ? { textStyle: 'intro', introText: intro } : { textStyle: 'no_intro' };
      const aspect = opts.aspectRatio ? { aspectRatio: opts.aspectRatio } : {};
      const base = { mode: 'ai', model: PUBLIC_IMAGE_MODEL, templateMode: 'template', headline, instructions: prompts[0], ...introFields, ...aspect, ...ctaField };
      // One ad per prompt. When >1, variations REPLACE the inline creative (so the count = prompts.length).
      if (prompts.length > 1) base.variations = prompts.map((instructions) => ({ templateMode: 'template', headline, instructions, ...introFields, ...aspect, ...ctaField }));
      return base;
    }
  }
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
    // Intro/aspect fields, reused at top level AND inside each variation (variations REPLACE the
    // inline creative — they do NOT inherit top-level textStyle/introText, so a multi-image ad
    // would render with no intro unless we repeat them here).
    const introFields = intro ? { textStyle: 'intro', introText: intro } : { textStyle: 'no_intro' };
    const aspect = opts.aspectRatio ? { aspectRatio: opts.aspectRatio } : {};
    const base = {
      mode: 'ai',
      model: PUBLIC_IMAGE_MODEL,
      templateMode: 'reference',
      headline,
      instructions,
      ...introFields,
      ...aspect,
      ...ctaField,
      // ALWAYS set a top-level referenceImage: templateMode:'reference' with no reference image
      // is what made the multi-image call error/time out (which then triggered the retry that
      // double-launched). With variations present this top-level one just satisfies validation.
      referenceImage: images[0].URL,
    };
    if (images.length > 1) {
      // One ad per image. Each variation is a full creative (carries its own intro + aspect).
      base.variations = images.map((img) => ({
        referenceImage: img.URL,
        templateMode: 'reference',
        headline,
        ...introFields,
        ...aspect,
        ...ctaField,
      }));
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
  // Same per-feed feedSetupConfig as the Old API (domain + mine style/adsCategory).
  const feedSetup = buildFeedSetup(feeds, opts);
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
  const base = {
    platform: 'Facebook',
    mediaBuyer: opts.buyer,
    feed: feeds,
    // Tarzo (dynamic feed) has no "general" vertical — use the keyword (its dynamic articles are
    // keyed by it). Other feeds keep "general".
    vertical: opts.vertical || (feeds.includes('tarzo') ? (spec.keyword || 'general') : 'general'),
    language: opts.language || 'English - en',
    mainKeyword: spec.keyword,
    country: countries,
    notes: opts.notes || '',
    campaignsAmount: 1,
    ...(feedSetup ? { feedSetupConfig: feedSetup } : {}),
    // Competitor-video creative: one video per ad. `format: 'single'` is what makes Skalio build a
    // single-video ad (the same field videoExpand's launch body sets); the runner has already
    // re-hosted the mp4 on the file-manager by this point.
    ...(opts.creativeMode === 'video' ? { format: 'single' } : {}),
    article: manualArticle ? { mode: 'manual', ...(articleId ? { id: articleId } : {}) } : { mode: 'ai' },
    keywords: { mode: 'ai', provider: opts.keywordProvider || 'openai' },
    // Pass the chosen RSOC text template through (default "RSOC Template 1" if omitted/Custom).
    texts: { mode: 'ai', amount: 1, ...(opts.textTemplate && !/custom/i.test(opts.textTemplate) ? { template: opts.textTemplate } : {}) },
    creative: buildPublicCreative(spec, opts),
  };

  // Custom Preset: NO presetId — send the campaign/adset config directly. The runner splits to one
  // feed per call, so feeds[0] picks this feed's pixel + its bid/budget config. Everything else is
  // hardcoded except specialCategory (from the card's category) and optimization (single-country).
  if (opts.customPreset) {
    const feed = feeds[0];
    const cfg = (opts.customByFeed && opts.customByFeed[feed]) || {};
    const bidStrategy = cfg.bidStrategy === 'min_roas' ? 'min_roas' : 'lowest_cost';
    // Target ROAS always uses Value Optimization. Lowest Cost uses Max Conversions ONLY when the
    // target is a single specific country (not WW/multi); otherwise Value Optimization.
    const singleCountry = countries.length === 1 && countries[0] !== 'WW';
    const optimization = (bidStrategy === 'lowest_cost' && singleCountry) ? 'conversions' : 'value';
    const cat = specialCategoryApi(opts.category);   // 'credit' -> 'FINANCIAL_PRODUCTS_SERVICES'
    // Pixel by feed + bid strategy. Target ROAS (min_roas) uses each feed's normal pixel;
    // Lowest Cost uses a dedicated low-cost pixel for Mine and Predicto. Tarzo always its own.
    const LOWCOST_PIXEL = '1766844510712985';
    const pixelId = (bidStrategy === 'lowest_cost' && (feed === 'mine' || feed === 'predicto'))
      ? LOWCOST_PIXEL
      : (CUSTOM_PIXEL_BY_FEED[feed] || '');
    // Mine keeps assigning "Pixel - RSOC - MM - TT" instead of "Pixel - RSOC - MM" — pass the
    // pixel NAME alongside the id for Mine so Skalio resolves to the same pixel as the preset path.
    const pixelNameField = feed === 'mine' ? { pixelName: 'Pixel - RSOC - MM' } : {};
    return {
      ...base,
      minAge: 18, maxAge: 65, gender: 'all',
      platforms: ['facebook', 'instagram'], placements: 'all', device: 'mobile', os: 'all', format: 'single',
      dailyBudget: Number(cfg.dailyBudget) || 1,
      bidStrategy,
      // The no-preset API requires targetRoas even for lowest_cost (FB ignores it there). Always send it.
      targetRoas: roasDecimal(cfg.targetRoas),
      optimization,
      pixelId,
      ...pixelNameField,
      pixelEvent: 'purchase',
      startTime: 'tomorrow',
      ...(cat ? { specialCategory: cat } : {}),
    };
  }

  return { ...base, presetId: opts.presetId || DEFAULT_PRESET_ID };
}
