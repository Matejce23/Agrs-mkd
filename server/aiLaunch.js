// AI Launch payload builder. Builds the createAIcampaign body from an explicit
// "spec" (keyword + creative images + headline + text + countries), so preview
// items can be edited/deleted client-side and launched exactly as shown.

import {
  DEFAULT_FEEDS, DEFAULT_FEED_SETUP, DEFAULT_PRESET_ID, DEFAULT_PRESET_DATA,
  DEFAULT_AI_GEN, DEFAULT_NOTES, DEFAULT_ARTICLE_SUFFIX,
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
    aspectRatio: '1:1', backgroundColor: null, graphicType: null,
    templateMode: 'reference', selectedLayout: null,    // use the image as reference, don't regen from keyword
    customTemplateId: null, customTemplateName: null, customTemplatePreview: null, designElements: null,
    selectedTextColors: [], selectedBackgroundColors: [],
    instructions: parts.join(' '),
    referenceFile: { url: image.URL },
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
function pickFeedSetup(feeds) {
  const out = {};
  for (const f of feeds || []) if (DEFAULT_FEED_SETUP[f]) out[f] = DEFAULT_FEED_SETUP[f];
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
  const fixCreatives = spec.fixCreatives || [];
  const hasFix = fixCreatives.length > 0;
  const creativeMode = hasFix ? 'ai' : (opts.creativeMode || 'manual');
  // compliant images stay as manual files in both 'manual' mode and the hybrid fix mode
  const manualFiles = (creativeMode === 'manual' || hasFix) ? (spec.images || []) : [];
  const creatives = hasFix ? fixCreatives : (opts.creatives || []);
  const aiGen = { ...DEFAULT_AI_GEN, ...(opts.aiGen || {}) };

  // Keyword AI provider: ChatGPT (openai) | gemini | claude.
  const keywordAIProvider = opts.keywordProvider || aiGen.keywordAIProvider;
  // Text template: "Custom" = our manual headline/primary text; otherwise an RSOC
  // template that Skalio generates server-side (so we send no manual texts).
  const textTemplate = opts.textTemplate || 'Custom';
  const customText = !textTemplate || /custom/i.test(textTemplate);
  const textsMode = customText ? 'manual' : 'ai';
  const headlines = customText && spec.headline ? [spec.headline] : [];
  const primaryTexts = customText && spec.primaryText ? [spec.primaryText] : [];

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
    articleId: null,
    articleIds,
    feedSetupConfig: opts.feedSetup || pickFeedSetup(feeds),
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
        headline: '', cta: '', textSource: 'keyword', referenceFile: null,
        creatives,
        languages: [language],
        imageModel: aiGen.imageModel,
        number: hasFix ? fixCreatives.length : 1,
      },
    },
  };
}
