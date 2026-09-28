// Default launch configuration for AI Launch (bulk auto from competitor).
// These mirror the captured createAIcampaign payload. Per-buyer overrides can
// later replace these (preset selection needs the userId/presets endpoint).
//
// Starter scope: feeds predicto + mine; predicto→storyimagur.com,
// mine→www.all-you-search.com (articleStyle "bluen" = blue, adsCategory "l" = low).

export const DEFAULT_FEEDS = ['predicto', 'mine'];

// ─── VISYMO ───────────────────────────────────────────────────────────────────────────────────────
// Visymo is wired through the whole launch path exactly like mine/predicto/tarzo, but these five
// values are ACCOUNT-SPECIFIC and cannot be guessed — Skalio's `feed` field is "every static and
// dynamic feed YOU have access to", not a fixed enum. Fill them in and Visymo goes live; until then
// assertFeedConfigured() blocks a Visymo launch instead of firing one at the wrong pixel/domain.
//
//   VISYMO_FEED_ID  → GET /api/launch/feeds   (proxies GET /public/v1/feeds) — the exact `feed` string
//   VISYMO_DOMAINS  → GET /api/launch/feeds?domains=<feed-id>  (GET /public/v1/domains?feed=…)
//   VISYMO_PIXEL    → your "Pixel - RSOC - …" id for Visymo (Custom-Preset launches only)
//   VISYMO_PRESET_MARKER → the token your Visymo presets START with, mirroring MM/TZ/PRD
//                          (e.g. a preset named "VSM -5$ - Troas100 - Housing" ⇒ 'vsm')
//   VISYMO_NAME_TAG → the feed tag Skalio puts in campaign names (mine '-mm-rsoc' ⇒ Visymo '-vsm-rsoc')
export const VISYMO_FEED_ID = 'visymo';
export const VISYMO_DOMAINS = ['www.questivefinds.com'];
export const VISYMO_PIXEL = '';
export const VISYMO_PRESET_MARKER = 'vsm';
export const VISYMO_NAME_TAG = 'vsm';

export const DEFAULT_FEED_SETUP = {
  predicto: { domain: 'storyimagur.com', articleStyle: '', url_structure: 'unified' },
  mine: { domain: 'www.all-you-search.com', articleStyle: 'bluen', adsCategory: 'l', url_structure: 'unified' },
  tarzo: { domain: 'www.atv.com/dcg', articleStyle: '', url_structure: 'unified' },
  [VISYMO_FEED_ID]: { domain: VISYMO_DOMAINS[0] || '', articleStyle: '', url_structure: 'unified' },
};

// What's still missing before <feed> can launch. Empty array = ready.
export function missingFeedConfig(feed, { customPreset = false } = {}) {
  if (feed !== VISYMO_FEED_ID) return [];
  const miss = [];
  if (!VISYMO_DOMAINS.length) miss.push('VISYMO_DOMAINS (no landing domain)');
  if (customPreset && !VISYMO_PIXEL) miss.push('VISYMO_PIXEL (needed for Custom Preset)');
  return miss;
}

// Tarzo landing domains (selectable per launch; "" / auto = rotate across these).
export const TARZO_DOMAINS = [
  'www.atv.com/dcg',
  'www.snowmobile.com/dcg',
  'www.thesimplifydaily.com/dcg',
  'www.thetruthaboutcars.com/dcg',
];

// Predicto landing domains (auto = rotate across these).
export const PREDICTO_DOMAINS = [
  'therocketsscience.com', 'query-pilot.com', 'familylifespace.com', 'analogaudiohub.com',
  'wealthyandstylish.com', 'traveler-door.com', 'butterflyarchive.com', 'normapproves.com',
  'quizquests.com', 'instructseek.com', 'theinkforager.com', 'storyimagur.com', 'sportfoy.com',
  'searchpredictor.com',
];

// Mine landing domains (auto = rotate across these).
export const MINE_DOMAINS = [
  'www.owlsintel.com', 'www.sharpminute.com', 'www.insights-daily.com', 'www.wiserlens.com',
  'www.trendspeaks.com', 'www.getdailyinsights.com', 'articlespeaks.com', 'www.trendy-topics.com',
  'www.earlybullets.com', 'www.sharksmind.com', 'www.digestinsights.com', 'www.yourinsightvault.com',
  'www.topinsightstoday.com', 'www.whatpeoplesee.com', 'www.morningpools.com',
  'www.all-you-search.com',
];

// Auto-rotate domains per feed. List per feed; falls back to the feed's default domain.
export const DOMAINS_BY_FEED = {
  predicto: PREDICTO_DOMAINS, mine: MINE_DOMAINS, tarzo: TARZO_DOMAINS,
  [VISYMO_FEED_ID]: VISYMO_DOMAINS,
};

// Custom Preset (no-preset launch) pixels per feed — hardcoded per buyer request.
export const CUSTOM_PIXEL_BY_FEED = {
  mine: '4312473092232443',     // Pixel - RSOC - MM
  predicto: '1460465192241342', // Pixel - RSOC - PRD
  tarzo: '2300469987129864',    // Pixel - RSOC - Tarzo
  [VISYMO_FEED_ID]: VISYMO_PIXEL,
};

// Mine article styles — only the "(Image)" variants (embed an image header on the landing page).
// label -> API code. Default 'bluen' (Blue (Image)).
export const MINE_STYLES = [
  { code: 'bluen', label: 'Blue (Image)' },
  { code: 'blackn', label: 'Black (Image)' },
  { code: 'ngreen', label: 'Green (Image)' },
  { code: 'nred', label: 'Red (Image)' },
  { code: 'nyellow', label: 'Yellow (Image)' },
  { code: 'nbrown', label: 'Brown (Image)' },
  { code: 'ngrey', label: 'Grey (Image)' },
  { code: 'norange', label: 'Orange (Image)' },
  { code: 'nwhite', label: 'White Blue (Image)' },
  { code: 'nwhitey', label: 'White Yellow (Image)' },
];

// Mine ads category — label -> API code (matches the captured feedSetupConfig: 'l'/'m'/'h').
export const MINE_ADS_CATEGORIES = [
  { code: 'l', label: 'Low (Default)' },
  { code: 'm', label: 'Medium' },
  { code: 'h', label: 'High' },
];

// Resolve the per-feed feedSetupConfig sent to BOTH APIs. Applies, per feed:
//   • domain   — from opts.domainByFeed[feed] (already resolved: a pick, or auto-rotated)
//   • mine only: articleStyle (opts.mineStyle) + adsCategory (opts.mineAdsCategory)
// Unspecified fields keep the feed's defaults from DEFAULT_FEED_SETUP.
export function buildFeedSetup(feeds, opts = {}) {
  // Prefer a resolved domainByFeed map (from the runner); fall back to per-feed domain opts
  // (tarzoDomain/mineDomain/predictoDomain) for direct callers. 'auto'/'' is not a literal domain.
  const domainByFeed = { ...(opts.domainByFeed || {}) };
  const direct = { tarzo: opts.tarzoDomain, mine: opts.mineDomain, predicto: opts.predictoDomain };
  for (const [f, d] of Object.entries(direct)) {
    if (d && d !== 'auto' && domainByFeed[f] == null) domainByFeed[f] = d;
  }
  const out = {};
  for (const f of feeds || []) {
    const base = DEFAULT_FEED_SETUP[f];
    if (!base) continue;
    const cfg = { ...base };
    if (domainByFeed[f]) cfg.domain = domainByFeed[f];
    if (f === 'mine') {
      if (opts.mineStyle) cfg.articleStyle = opts.mineStyle;
      if (opts.mineAdsCategory) cfg.adsCategory = opts.mineAdsCategory;
    }
    out[f] = cfg;
  }
  return Object.keys(out).length ? out : { ...DEFAULT_FEED_SETUP };
}

// Resolve one feed's domain: an explicit pick wins; 'auto'/'' rotates randomly across its list.
export function pickFeedDomain(feed, sel) {
  if (sel && sel !== 'auto') return sel;
  const list = DOMAINS_BY_FEED[feed];
  if (!list || !list.length) return DEFAULT_FEED_SETUP[feed]?.domain;
  return list[Math.floor(Math.random() * list.length)];
}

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
    pixelByFeed: { mine: '4312473092232443', predicto: '1460465192241342', tarzo: '2300469987129864' },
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

// Default instructions for the "General" AI-creative template (reference image +
// gpt-image-2-low). Editable + saved per buyer; this is the fallback when none saved.
// Prompt Library used as IMAGE REFERENCE: instructions sent with each chosen prompt's preview image.
// Built PER PROMPT: the background rule is the part the model gets wrong (it pulls the background toward
// the headline's topic), so a plain/solid/gradient design gets a hard "keep this exact background, no
// photo" rule, and the prompt's own "Background: …" line is quoted when it has one.
const REF_TEXT_RULES = [
  'TEXT: replace ALL of the words. The main headline is exactly the headline provided, spelled letter for letter, with no',
  'words added or removed; the small line above it is exactly the intro text provided (drop that line if none is provided);',
  'the button label is exactly the call-to-action provided. Do not copy any words, numbers, names, logos or brand marks from',
  'the reference, and add no other text anywhere. Any person shown is fully clothed; family-friendly.',
].join(' ');
// Buyer rule (Sep 2026): never serif. Applied to EVERY prompt-based creative (reference and text modes).
export const NO_SERIF_RULE = [
  'FONT: every piece of text must be a clean sans-serif typeface (for example Montserrat, Poppins, Inter or a bold condensed',
  'sans). NEVER use a serif, slab-serif, script, handwritten or decorative font anywhere — if the reference uses a serif font,',
  'use a sans-serif of the same weight, size and colour instead.',
].join(' ');
const REF_KEEP_DESIGN = [
  'KEEP THE DESIGN: same layout, same text positions and sizes, same text weight, letter case, text colours, outlines and',
  'shadows, same decorative elements, and the same button shape, colour and position.',
].join(' ');

// kind: 'photo'   — the reference background IS a real photograph → a new photo of the topic, same framing.
//       'graphic' — anything else (solid, gradient, texture, rays, pattern, cartoon/3D/icons) → keep it
//                   exactly; never turn it into a photo. Drawn objects are redrawn for the topic in the same style.
//       'plain'   — graphic with no imagery at all → keep it text-only.
export function buildPromptRefInstructions({ kind = 'graphic', backgroundLine = '', summary = '' } = {}) {
  const bg = {
    plain: ['BACKGROUND — MOST IMPORTANT: keep the reference background EXACTLY as it is: the same flat colour, gradient or plain',
      'texture, in the same colours. Do NOT add any photo, scenery, room, objects, people or illustration behind or around',
      'the text, even though the headline is about a different topic. This is a text-only design and must stay text-only.'].join(' '),
    graphic: ['BACKGROUND — MOST IMPORTANT: keep the reference background EXACTLY as it is: the same colours, gradient, texture,',
      'pattern, light rays, frame and shapes. Do NOT turn it into a photograph and do NOT add any photo, scenery, room or real',
      'people. If the reference contains drawn objects, icons, cartoons or 3D renders, redraw them so they fit the new',
      "headline's topic, in exactly the same art style, size, colours and position; if it contains none, add none."].join(' '),
    photo: ['BACKGROUND: the reference uses a real photograph. Replace only that photo with a new realistic photo about the new',
      "headline's topic, with the same framing, camera distance, colour grading, brightness and position, so the text areas",
      'stay exactly where they are and just as readable. Keep every overlay, colour panel, band, frame and darkening exactly',
      'as in the reference.'].join(' '),
  }[kind] || '';
  return [
    'Copy this reference ad image\'s design as closely as possible and create the same ad for the headline provided.',
    bg,
    backgroundLine ? `The reference background is described as: "${backgroundLine}"` : '',
    summary ? `Design summary: ${summary}` : '',
    REF_KEEP_DESIGN,
    NO_SERIF_RULE,
    REF_TEXT_RULES,
  ].filter(Boolean).join('\n');
}
export const DEFAULT_PROMPT_REF_INSTRUCTIONS = buildPromptRefInstructions();

export const DEFAULT_AI_CREATIVE_INSTRUCTIONS =`change colors, fonts and make sure there is no brand logos,arrows,any kind of signs, also if you see: jobs word change it to careers and job -> career.

Filter For No Compliance words This Are Strictly Restricted no matter in which context used.Here is The list:
funded,fully funded,instant,pricing,apporoved,now,right now, government,covered,buy,sell,shop,deals,cash,money,,instant,free,paid,budget,cheap,today,now,near you,near your area,in your city,in your area,in your place,bad credit,low credit,guarantee,immediately,action now,action,future,fully funded,funded,funding,best,most,top,greatest,perfect,amazing,claim now,only today,close,near,no deposit,no down payment,limited offers,get yours,register inside,claim it,dont miss,start training,apply,get now,sign up,buy now,debt,jobs,job,wages,wage,hours,openings,for sale,Money,Cash,Best,Free,Quick,Today,Fast,Only,Paid,Limited,Enhanced,Guaranteed,Tomorrow,Near Me,Near Your,In you Area,Deals,Clearence,Top,Immediately,Price,Cost,Amazon,Apple,Google,Microsoft,Macy's,Gucci,Rolex,Low Rent.These are not allowed by them or in sentence in no shape or form.Strictly Prohibited no exceptions.

AVOID: Nudity, naked bodies, exposed skin, bare chest, bare back, bare shoulders,
exposed legs, lingerie, underwear, bikini, swimwear, suggestive poses, implied nudity,
silhouettes suggesting nakedness, sexual organs, genitalia, breasts, buttocks,
cleavage, sexualization of body parts, fetish wear, wet skin implying nudity,
translucent clothing on bare skin, anatomical overlays on sexual organs,
erotic lighting on skin, intimate body zones, groin area, pelvic region.
ENFORCE: Fully clothed models, professional attire, medical/cleanroom clothing,
long sleeves, high necklines, full coverage clothing,family-friendly G-rated content,
Facebook ad policy compliance,focus on product packaging rather than body application.`;

// Strategy tag baked into the campaign name (notes).
export const DEFAULT_NOTES = 'p-rsc-en-troas100-kw-gpt';
// Suffix appended to the harvested keyword for the article keyword (UI appended " guide").
export const DEFAULT_ARTICLE_SUFFIX = ' guide';
