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

// SURGICAL, reason-driven: keep the competitor image identical and ONLY remove the
// specific offending element(s) Groq flagged (e.g. the word "government", an arrow,
// a logo, coins). Crucially: do NOT redesign the image or rewrite the headline —
// earlier the model was replacing the whole design and using the main keyword as the
// headline. This keeps the original creative and just strips what's non-compliant.
export function buildFixInstructions(reasons = []) {
  const fixes = (reasons || []).filter(Boolean).join('; ') || 'remove anything non-compliant';
  return 'Edit the reference image in place. Keep it EXACTLY the same — same photo, background, '
    + 'layout, headline wording, existing text, fonts and colours. Do NOT redesign it, do NOT rewrite '
    + 'or replace the headline, do NOT add any new or different text. '
    + `ONLY fix this: ${fixes}. Everything else must stay identical to the reference image.`;
}

// A gpt-image-2-low creative built from the competitor image as the reference.
// Two modes:
//   • full fix (default): real violation — surgical removal instructions, NO intro text
//     added (the original creative keeps its own text/headline).
//   • introOnly: image is compliant but missing the top intro line — just overlay the
//     configured intro text on the reference, NO instructions.
export function buildFixCreative(image, verdict = {}, idx = 0, opts = {}) {
  const introOnly = !!opts.introOnly;
  const intro = opts.introText || DEFAULT_INTRO_TEXT;
  return {
    id: `creative-${idx + 1}`,
    person: null, alignment: 'center', colorMode: null, fontStyle: null,
    introText: introOnly ? intro : '',          // only intro-only mode adds an intro line
    textStyle: 'intro',
    aspectRatio: '1:1', backgroundColor: null, graphicType: null,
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
// Only include feed-setup config for the feeds actually being launched.
function pickFeedSetup(feeds) {
  const out = {};
  for (const f of feeds || []) if (DEFAULT_FEED_SETUP[f]) out[f] = DEFAULT_FEED_SETUP[f];
  return Object.keys(out).length ? out : DEFAULT_FEED_SETUP;
}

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
    articleIds: [],
    feedSetupConfig: opts.feedSetup || pickFeedSetup(feeds),
    presetId: opts.presetId || DEFAULT_PRESET_ID,
    presetData: opts.presetData || DEFAULT_PRESET_DATA,
    aiGenerationSettings: {
      articleMode: aiGen.articleMode,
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
