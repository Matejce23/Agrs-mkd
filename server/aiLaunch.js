// AI Launch payload builder. Builds the createAIcampaign body from an explicit
// "spec" (keyword + creative images + headline + text + countries), so preview
// items can be edited/deleted client-side and launched exactly as shown.

import {
  DEFAULT_FEEDS, DEFAULT_FEED_SETUP, DEFAULT_PRESET_ID, DEFAULT_PRESET_DATA,
  DEFAULT_AI_GEN, DEFAULT_NOTES, DEFAULT_ARTICLE_SUFFIX, DEFAULT_AI_CREATIVE_INSTRUCTIONS,
} from './launchConfig.js';

export function parseGeo(geo) {
  if (!geo || typeof geo !== 'string') return [];
  return geo.split(',').map((s) => s.trim()).filter(Boolean);
}

export function parseMediaArray(value) {
  if (Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value) return [];
  try { const a = JSON.parse(value); return Array.isArray(a) ? a : [a]; }
  catch { return [value]; }
}

export function bestImageUrl(ad) {
  return parseMediaArray(ad.media_url_gcs)[0] || parseMediaArray(ad.media_url)[0] || null;
}

// Up to `max` DISTINCT images across a keyword's ads (competitors reuse images).
export function imagesFromAds(ads, max = 3) {
  const seen = new Set();
  const out = [];
  for (const ad of ads) {
    const url = bestImageUrl(ad);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ id: `scrapper-${ad.id}-${out.length}`, URL: url, name: ad.page_name || 'ads-spy', type: 'image', source: 'ads-spy' });
    if (out.length >= max) break;
  }
  return out;
}

// Top-level creativeSettings.referenceFile shape {url, fileId, name, type, size}.
// Built from one of our image objects ({id, URL, name, type, size?}).
export function topReference(img) {
  if (!img) return null;
  return {
    url: img.URL,
    fileId: img.id || null,        // ads-spy scrapper id (e.g. "scrapper-ai-8742222-0")
    name: img.name || '',
    type: img.type || 'image',
    size: img.size || 0,           // ads-spy images carry no byte size -> 0 (matches dashboard)
  };
}

// ---- Image auto-fix (gpt-image-2-low) for Groq-flagged images ----
export const DEFAULT_INTRO_TEXT = 'Read more about';

// A gpt-image-2-low fix creative built from the competitor image as the reference.
// SURGICAL: keep the reference image identical and ONLY (a) remove the specific
// flagged element(s) and/or (b) add the small intro line if it's missing. The
// instruction ALWAYS forbids regenerating the headline or using the campaign main
// keyword — that bug was producing a brand-new headline from the keyword instead of
// keeping the competitor image.
//   • introOnly  : compliant image missing the intro line -> just add the intro.
//   • full fix   : a real violation -> remove it, AND add the intro too if missing.
export function buildFixCreative(image, verdict = {}, idx = 0, opts = {}) {
  const intro = opts.introText || DEFAULT_INTRO_TEXT;
  const introOnly = !!opts.introOnly;
  const reasons = introOnly ? [] : (verdict.reasons || []).filter(Boolean);
  // Add the intro line ONLY when the image actually HAS text but is missing the intro
  // eyebrow. A no-text object photo (car, tool) gets NO intro.
  const needsIntro = (introOnly || verdict.hasIntroText === false) && verdict.hasText === true;
  const parts = [
    'Edit the reference image in place. Keep it EXACTLY the same — same photo, background, layout, '
    + 'headline, existing text, fonts and colours. Do NOT redesign it, do NOT rewrite or regenerate the '
    + 'headline, do NOT add any new text, and do NOT use the campaign main keyword anywhere.',
  ];
  if (reasons.length) parts.push(`Fix only: ${reasons.join('; ')}.`);
  if (needsIntro) parts.push(`Add a small intro line "${intro}" at the very top; nothing else.`);
  return {
    id: `creative-${idx + 1}`,
    person: null, alignment: 'center', colorMode: null, fontStyle: null,
    introText: needsIntro ? intro : '',
    textStyle: needsIntro ? 'intro' : null,
    aspectRatio: opts.aspectRatio || '1:1', backgroundColor: null, graphicType: null,
    templateMode: 'reference', selectedLayout: null,    // use the image as reference, don't regen from keyword
    customTemplateId: null, customTemplateName: null, customTemplatePreview: null, designElements: null,
    selectedTextColors: [], selectedBackgroundColors: [],
    instructions: parts.join(' '),
    referenceFile: { url: image.URL },
  };
}

// "General" AI-creative: the competitor image is the REFERENCE, gpt-image-2-low
// regenerates it under the user's saved instructions (recolor, strip logos/arrows,
// fix compliance words, no nudity, etc.). The intro line is ALWAYS applied (the
// introText key is filled from the UI Intro text field, every image pass).
export function buildAiCreative(image, idx = 0, opts = {}) {
  const intro = opts.introText || '';
  // Respect an EXPLICITLY empty instructions string (user cleared the popup) — only fall
  // back to the default block when no value was supplied at all. The UI/route already
  // hands the user the default text, so blanking it here means "send no instructions".
  const instructions = (opts.instructions != null) ? opts.instructions : DEFAULT_AI_CREATIVE_INSTRUCTIONS;
  // Shape matched 1:1 to the dashboard's WORKING AI-reference creative:
  //  - NO per-creative textSource (it lives only at creativeSettings level)
  //  - referenceFile is null inside the creative (the reference lives in the top-level
  //    creativeSettings.referenceFile); the launch branch fills per-creative refs only
  //    when there are MULTIPLE images, to map 1 image -> 1 creative.
  //  - alignment / aspectRatio / textStyle are all null.
  // Only introText + instructions carry our content.
  return {
    id: `creative-${idx + 1}`,
    person: null, alignment: null, colorMode: null, fontStyle: null,
    introText: intro || null,
    textStyle: intro ? 'intro' : null,
    aspectRatio: null, backgroundColor: null, graphicType: null,
    templateMode: 'reference', selectedLayout: null,
    customTemplateId: null, customTemplateName: null, customTemplatePreview: null, designElements: null,
    selectedTextColors: [], selectedBackgroundColors: [],
    instructions,
    referenceFile: null,
  };
}

/**
 * Build the createAIcampaign POST body.
 * @param {Object} spec { keyword, images:[{id,URL,name,...}], fixCreatives:[...], headline, primaryText, countries:[ISO] }
 * @param {Object} opts { buyer, language, feeds, feedSetup, presetId, presetData, aiGen,
 *                        notes, articleSuffix, creativeMode, creatives }
 *
 * Hybrid creatives: compliant `spec.images` stay as manual files (used as-is);
 * Groq-flagged `spec.fixCreatives` are gpt-image-2-low regenerations. If any
 * fixCreatives exist the campaign runs in 'ai' mode but still carries the
 * untouched compliant images in manualCreativeFiles.
 */
// Only include feed-setup config for the feeds actually being launched.
// tarzoDomain (optional) overrides the Tarzo landing domain for this launch.
function pickFeedSetup(feeds, tarzoDomain) {
  const out = {};
  for (const f of feeds || []) {
    if (!DEFAULT_FEED_SETUP[f]) continue;
    out[f] = (f === 'tarzo' && tarzoDomain)
      ? { ...DEFAULT_FEED_SETUP[f], domain: tarzoDomain }
      : DEFAULT_FEED_SETUP[f];
  }
  return Object.keys(out).length ? out : DEFAULT_FEED_SETUP;
}

export function buildLaunchPayload(spec, opts = {}) {
  const language = opts.language || 'English - en';
  const feeds = opts.feeds || DEFAULT_FEEDS;
  // Manual-article mode: attach an existing article per feed (by AGRSAID) instead of
  // generating one. articleKeyword carries no " guide" suffix in this mode (matches Skalio).
  const manualArticle = opts.articleMode === 'manual';
  const shortLang = (language.includes(' - ') ? language.split(' - ')[1] : language).trim().toLowerCase();
  const articleIds = manualArticle
    ? feeds
      .map((feed) => {
        const a = spec.articleByFeed && spec.articleByFeed[feed];
        return a && a.articleId ? { feed, language: shortLang, articleId: a.articleId, articleName: a.articleName || '' } : null;
      })
      .filter(Boolean)
    : [];
  const articleSuffix = opts.articleSuffix ?? DEFAULT_ARTICLE_SUFFIX;
  const articleKeyword = manualArticle ? spec.keyword : `${spec.keyword}${articleSuffix}`;
  const aiGen = { ...DEFAULT_AI_GEN, ...(opts.aiGen || {}) };
  // "General" AI-creative template: the competitor image(s) become AI-reference
  // creatives under the saved instructions + intro text. Match the dashboard's working
  // AI-reference shape exactly: the reference image(s) live in BOTH manualCreativeFiles
  // and the top-level creativeSettings.referenceFile, and textSource is 'reference'
  // (NOT 'keyword') so the image keeps the reference content instead of regenerating
  // the picture from the campaign main keyword.
  const generalAi = opts.creativeMode === 'ai' && opts.creativePreset === 'general';
  const fixCreatives = spec.fixCreatives || [];
  const hasFix = fixCreatives.length > 0;
  let creativeMode, manualFiles, creatives;
  let topReferenceFile = null;          // creativeSettings.referenceFile (top-level)
  let textSource = 'keyword';
  let imageModel = aiGen.imageModel;
  if (generalAi) {
    creativeMode = 'ai';
    const imgs = spec.images || [];
    creatives = imgs.map((img, i) => buildAiCreative(img, i, { instructions: opts.creativeInstructions, introText: opts.introText }));
    creatives.forEach((c, i) => { c.referenceFile = topReference(imgs[i]); });   // each creative carries the FULL reference object
    manualFiles = imgs;                                  // full ad-spy objects {id, URL, name, type, source}
    topReferenceFile = topReference(imgs[0]);            // top-level reference (full object too)
    textSource = (opts.textSource === 'keyword') ? 'keyword' : 'reference';   // from UI (default reference)
    // imageModel stays gpt-image-2-low (our fixed default) — unchanged.
  } else if (hasFix) {
    creativeMode = 'ai';
    creatives = fixCreatives;
    manualFiles = spec.images || [];   // compliant images stay as-is alongside the fixes
  } else {
    creativeMode = opts.creativeMode || 'manual';
    manualFiles = creativeMode === 'manual' ? (spec.images || []) : [];
    creatives = opts.creatives || [];
  }
  const aiCreativeCount = (generalAi || hasFix) ? (creatives.length || 1) : 1;

  // Keyword AI provider: ChatGPT (openai) | gemini | claude.
  const keywordAIProvider = opts.keywordProvider || aiGen.keywordAIProvider;
  // Text template: "Custom" = our manual headline/primary text; otherwise an RSOC
  // template that Skalio generates server-side (so we send no manual texts).
  const textTemplate = opts.textTemplate || 'Custom';
  const customText = !textTemplate || /custom/i.test(textTemplate);
  const textsMode = customText ? 'manual' : 'ai';
  // Always send headline + primary text (populated from the competitor ad-spy copy upstream),
  // like the dashboard does — even under an RSOC template.
  const headlines = spec.headline ? [spec.headline] : [];
  const primaryTexts = spec.primaryText ? [spec.primaryText] : [];

  return {
    articleKeyword,
    mainKeyword: spec.keyword,
    mainKeywords: [spec.keyword],
    feeds,
    languages: [language],
    vertical: '',
    countries: [spec.countries || []],
    buyer: opts.buyer,
    keywords: [],
    notes: opts.notes ?? DEFAULT_NOTES,
    platform: 'Facebook',
    campaignsAmount: 1,
    // Manual-article mode sets the primary articleId to the first feed's article (matches dashboard); AI mode = null.
    articleId: (manualArticle && articleIds.length) ? articleIds[0].articleId : null,
    articleIds,
    feedSetupConfig: opts.feedSetup || pickFeedSetup(feeds, opts.tarzoDomain),
    presetId: opts.presetId || DEFAULT_PRESET_ID,
    presetData: opts.presetData || DEFAULT_PRESET_DATA,
    aiGenerationSettings: {
      articleMode: manualArticle ? 'manual' : aiGen.articleMode,
      articleKeyword,
      keywordsMode: aiGen.keywordsMode,
      keywordMethod: aiGen.keywordMethod,
      keywordAIProvider,
      keywordInstructions: aiGen.keywordInstructions,
      keywords: [],
      textsMode,
      textTemplate: customText ? '' : textTemplate,
      textAmount: aiGen.textAmount,
      textReference: aiGen.textReference,
      textInstructions: aiGen.textInstructions,
      headlines,
      primaryTexts,
      creativeMode,
      manualCreativeFiles: manualFiles,
      creativeSettings: {
        headline: spec.bannerHeadline || '', cta: '', textSource, referenceFile: topReferenceFile,
        creatives,
        imageModel,
        // The dashboard's reference creativeSettings has NO languages / number keys.
        // Only send them outside General-AI (manual / fix flows) where we rely on them.
        ...(generalAi ? {} : { languages: [language], number: aiCreativeCount }),
      },
    },
  };
}
