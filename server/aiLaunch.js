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
export const FIX_BASE_INSTRUCTIONS =
  'Recreate this ad image keeping the same core subject, composition and topic relevance, '
  + 'but make it fully ad-policy compliant. Remove: arrows and pointing-hand graphics; third-party '
  + 'brand logos (Costco, Walmart, Amazon, Apple, Google, Meta, etc.); price tags, "$" amounts, '
  + '"for sale"/"sold" signs; ANY currency at all (coins, banknotes of any colour, cash stacks, '
  + 'money piles, currency symbols); fake video play buttons; '
  + 'fake cursors; fake notifications/popups/UI; red circles or highlight rings; before/after split '
  + 'frames; exclamation marks; and any promotional or prohibited words (free, guaranteed, government, '
  + 'medicare, jobs, best/top/cheapest, urgency like "now"/"today"/"limited"). Do NOT depict nudity, '
  + 'cleavage, lingerie, swimwear, or seductive/provocative posing; use modest, neutral, editorial, '
  + 'photographic imagery that clearly matches the topic.';

export function buildFixInstructions(reasons = []) {
  const r = (reasons || []).filter(Boolean);
  return r.length ? `${FIX_BASE_INSTRUCTIONS} Specifically fix: ${r.join('; ')}.` : FIX_BASE_INSTRUCTIONS;
}

// A gpt-image-2-low creative that regenerates `image` from its URL as a reference.
// Two modes:
//   • full fix (default): real violation — full compliance instructions + intro text.
//   • introOnly: image is compliant but missing the top intro line — just overlay the
//     intro text on the reference, NO instructions.
// The configured intro text is always applied (the brand "eyebrow" line on every ad).
export function buildFixCreative(image, verdict = {}, idx = 0, opts = {}) {
  const intro = opts.introText || DEFAULT_INTRO_TEXT;
  const introOnly = !!opts.introOnly;
  return {
    id: `creative-${idx + 1}`,
    person: null, alignment: 'center', colorMode: null, fontStyle: null,
    introText: intro, textStyle: 'intro',
    aspectRatio: '3:4', backgroundColor: null, graphicType: null,
    templateMode: null, selectedLayout: null,
    customTemplateId: null, customTemplateName: null, customTemplatePreview: null, designElements: null,
    selectedTextColors: [], selectedBackgroundColors: [],
    instructions: introOnly ? '' : buildFixInstructions(verdict.reasons),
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
export function buildLaunchPayload(spec, opts = {}) {
  const language = opts.language || 'English - en';
  const feeds = opts.feeds || DEFAULT_FEEDS;
  const articleSuffix = opts.articleSuffix ?? DEFAULT_ARTICLE_SUFFIX;
  const articleKeyword = `${spec.keyword}${articleSuffix}`;
  const fixCreatives = spec.fixCreatives || [];
  const hasFix = fixCreatives.length > 0;
  const creativeMode = hasFix ? 'ai' : (opts.creativeMode || 'manual');
  // compliant images stay as manual files in both 'manual' mode and the hybrid fix mode
  const manualFiles = (creativeMode === 'manual' || hasFix) ? (spec.images || []) : [];
  const creatives = hasFix ? fixCreatives : (opts.creatives || []);
  const aiGen = { ...DEFAULT_AI_GEN, ...(opts.aiGen || {}) };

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
    articleIds: [],
    feedSetupConfig: opts.feedSetup || DEFAULT_FEED_SETUP,
    presetId: opts.presetId || DEFAULT_PRESET_ID,
    presetData: opts.presetData || DEFAULT_PRESET_DATA,
    aiGenerationSettings: {
      articleMode: aiGen.articleMode,
      articleKeyword,
      keywordsMode: aiGen.keywordsMode,
      keywordMethod: aiGen.keywordMethod,
      keywordAIProvider: aiGen.keywordAIProvider,
      keywordInstructions: aiGen.keywordInstructions,
      keywords: [],
      textsMode: aiGen.textsMode,
      textTemplate: aiGen.textTemplate,
      textAmount: aiGen.textAmount,
      textReference: aiGen.textReference,
      textInstructions: aiGen.textInstructions,
      headlines: spec.headline ? [spec.headline] : [],
      primaryTexts: spec.primaryText ? [spec.primaryText] : [],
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
