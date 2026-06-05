// Default launch configuration for AI Launch (bulk auto from competitor).
// These mirror the captured createAIcampaign payload. Per-buyer overrides can
// later replace these (preset selection needs the userId/presets endpoint).
//
// Starter scope: feeds predicto + mine; predicto→storyimagur.com,
// mine→www.all-you-search.com (articleStyle "bluen" = blue, adsCategory "l" = low).

export const DEFAULT_FEEDS = ['predicto', 'mine'];

export const DEFAULT_FEED_SETUP = {
  predicto: { domain: 'storyimagur.com', articleStyle: '', url_structure: 'unified' },
  mine: { domain: 'www.all-you-search.com', articleStyle: 'bluen', adsCategory: 'l', url_structure: 'unified' },
};

// $5 Troas100 - No Special preset (captured). presetId pairs with it.
export const DEFAULT_PRESET_ID = '798a88b4-39b0-4fbf-9053-f21fb12483ae';
export const DEFAULT_PRESET_DATA = {
  ad: { format: 'SINGLE' },
  adset: {
    device: ['mobile'], gender: '', maxAge: 65, minAge: 18, language: [],
    platform: ['facebook', 'instagram'], countries: [[]],
    pixelName: '4312473092232443', pixelEvent: 'purchase',
    placements: [
      'facebook_feed', 'facebook_instream_video', 'facebook_instant_article', 'facebook_marketplace',
      'facebook_notification', 'facebook_reels', 'facebook_reels_overlay', 'facebook_right_hand_column',
      'facebook_search', 'facebook_story', 'instagram_explore', 'instagram_explore_home',
      'instagram_stream', 'instagram_profile_reels', 'instagram_reels', 'instagram_ig_search', 'instagram_story',
    ],
    targetRoas: 1, bidStrategy: 'LOWEST_COST_WITH_MIN_ROAS', dailyBudget: 5,
    pixelByFeed: { mine: '4312473092232443', predicto: '1460465192241342' },
    scheduleOption: 'tomorrow', operationSystem: [], optimizationGoal: 'value_optimization',
  },
  campaign: { special_ad_categories: [] },
  presetType: 'ai', feedProvider: 'predicto',
};

// AI generation defaults. Dynamic fields (headlines, primaryTexts, manualCreativeFiles,
// articleKeyword, creativeMode) are filled by the payload builder.
export const DEFAULT_AI_GEN = {
  articleMode: 'ai',
  keywordsMode: 'ai', keywordMethod: 'ai', keywordAIProvider: 'openai', keywordInstructions: '', keywords: [],
  // ALWAYS-MANUAL primary text + headline (AI text templates are unreliable for
  // compliance). The payload builder supplies headlines/primaryTexts and forces
  // textsMode to 'manual'. NOTE: confirm the exact API value from a real manual
  // launch fetch — guessed as 'manual' to mirror creativeMode.
  textsMode: 'manual', textTemplate: '', textAmount: 1, textReference: '', textInstructions: '',
  // AI-creative image generation model. Default for now; model selection comes later.
  imageModel: 'gpt-image-2-low',
};

// Strategy tag baked into the campaign name (notes).
export const DEFAULT_NOTES = 'p-rsc-en-troas100-kw-gpt';
// Suffix appended to the harvested keyword for the article keyword (UI appended " guide").
export const DEFAULT_ARTICLE_SUFFIX = ' guide';
