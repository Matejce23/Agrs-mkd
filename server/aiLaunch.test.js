import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLaunchPayload, parseGeo, bestImageUrl, imagesFromAds, buildFixCreative, buildAiCreative } from './aiLaunch.js';
import { buildFeedSetup, pickFeedDomain, MINE_DOMAINS, PREDICTO_DOMAINS } from './launchConfig.js';

const mkAd = (id, img) => ({ id, media_url_gcs: `["${img}"]`, page_name: 'Page', description: 'H', texts: 'T', geo: 'US, CA' });

test('pickFeedDomain: explicit pick wins, auto rotates within the list', () => {
  assert.equal(pickFeedDomain('mine', 'www.owlsintel.com'), 'www.owlsintel.com');
  assert.ok(MINE_DOMAINS.includes(pickFeedDomain('mine', 'auto')));
  assert.ok(PREDICTO_DOMAINS.includes(pickFeedDomain('predicto', '')));
});

test('buildFeedSetup: domain override + mine style/adsCategory', () => {
  const fs = buildFeedSetup(['mine', 'predicto'], {
    domainByFeed: { mine: 'www.wiserlens.com', predicto: 'sportfoy.com' },
    mineStyle: 'nred', mineAdsCategory: 'h',
  });
  assert.equal(fs.mine.domain, 'www.wiserlens.com');
  assert.equal(fs.mine.articleStyle, 'nred');
  assert.equal(fs.mine.adsCategory, 'h');
  assert.equal(fs.predicto.domain, 'sportfoy.com');
  // predicto carries no style/adsCategory override (domain only)
  assert.equal(fs.predicto.articleStyle, '');
});

test('buildLaunchPayload (Old API) applies resolved domain + mine style/category', () => {
  const p = buildLaunchPayload(
    { keyword: 'k', images: [{ id: 's', URL: 'u' }], countries: ['US'] },
    { buyer: 'mat', feeds: ['mine'], domainByFeed: { mine: 'www.sharksmind.com' }, mineStyle: 'ngreen', mineAdsCategory: 'm' },
  );
  assert.equal(p.feedSetupConfig.mine.domain, 'www.sharksmind.com');
  assert.equal(p.feedSetupConfig.mine.articleStyle, 'ngreen');
  assert.equal(p.feedSetupConfig.mine.adsCategory, 'm');
});

test('imagesFromAds returns up to 3 DISTINCT images', () => {
  const ads = [mkAd('1', 'https://g/a.jpg'), mkAd('2', 'https://g/a.jpg'), mkAd('3', 'https://g/b.jpg'), mkAd('4', 'https://g/c.jpg'), mkAd('5', 'https://g/d.jpg')];
  const f = imagesFromAds(ads, 3);
  assert.equal(f.length, 3);
  assert.deepEqual(f.map((x) => x.URL), ['https://g/a.jpg', 'https://g/b.jpg', 'https://g/c.jpg']);
  assert.equal(f[0].source, 'ads-spy');
});

test('bestImageUrl prefers GCS', () => {
  assert.equal(bestImageUrl({ media_url_gcs: '["https://g/x.jpg"]', media_url: '["https://h/y.jpg"]' }), 'https://g/x.jpg');
});

test('buildLaunchPayload (spec) — 3 images, geo, headline/text', () => {
  const images = imagesFromAds([mkAd('1', 'https://g/a.jpg'), mkAd('2', 'https://g/b.jpg'), mkAd('3', 'https://g/c.jpg')], 3);
  const spec = { keyword: 'Police Impound Suvs', images, headline: 'Police Impound SUVs- learn more', primaryText: 'Many people…', countries: ['US', 'GR', 'CA'] };
  const p = buildLaunchPayload(spec, { buyer: 'mat' });
  assert.equal(p.mainKeyword, 'Police Impound Suvs');
  assert.equal(p.articleKeyword, 'Police Impound Suvs guide');
  assert.deepEqual(p.countries, [['US', 'GR', 'CA']]);
  assert.deepEqual(p.feeds, ['predicto', 'mine']);
  const g = p.aiGenerationSettings;
  assert.equal(g.creativeMode, 'manual');
  assert.equal(g.manualCreativeFiles.length, 3);
  assert.deepEqual(g.headlines, ['Police Impound SUVs- learn more']);
  assert.equal(g.creativeSettings.imageModel, 'gpt-image-2-low');
});

test('AI creative mode: no manual files, creatives passed through', () => {
  const spec = { keyword: 'X', images: [], headline: 'H', primaryText: 'T', countries: ['US'] };
  const creatives = [{ id: 'c1', instructions: '...' }];
  const p = buildLaunchPayload(spec, { buyer: 'mat', creativeMode: 'ai', creatives });
  assert.equal(p.aiGenerationSettings.creativeMode, 'ai');
  assert.deepEqual(p.aiGenerationSettings.manualCreativeFiles, []);
  assert.deepEqual(p.aiGenerationSettings.creativeSettings.creatives, creatives);
});

test('buildFixCreative + hybrid payload (compliant manual + flagged gpt-image fix)', () => {
  const img = imagesFromAds([mkAd('1', 'https://g/a.jpg')], 1)[0];
  const fc = buildFixCreative(img, { reasons: ['remove the arrow'], hasIntroText: false, hasText: true }, 0, {});
  assert.equal(fc.referenceFile.url, 'https://g/a.jpg');
  assert.equal(fc.templateMode, 'reference');
  assert.equal(fc.introText, 'Read more about');                  // has text + no intro -> intro added
  assert.equal(fc.aspectRatio, '1:1');
  assert.match(fc.instructions, /Fix only: remove the arrow/);

  const spec = { keyword: 'X', images: [{ id: 'i', URL: 'u' }], fixCreatives: [fc], headline: 'H', primaryText: 'T', countries: ['US'] };
  const p = buildLaunchPayload(spec, { buyer: 'mat' });
  const g = p.aiGenerationSettings;
  assert.equal(g.creativeMode, 'ai');
  assert.equal(g.manualCreativeFiles.length, 1);                  // compliant image kept as-is
  assert.deepEqual(g.creativeSettings.creatives, [fc]);
  assert.equal(g.creativeSettings.imageModel, 'gpt-image-2-low');
  assert.equal(g.creativeSettings.number, 1);
});

test('keyword provider + text template selection', () => {
  const spec = { keyword: 'X', images: [{ id: 'i', URL: 'u' }], headline: 'Read More About X', primaryText: 'Read More About X', countries: ['US'] };
  // Custom (default) -> manual text mode, uses our headlines, provider passthrough
  const c = buildLaunchPayload(spec, { buyer: 'mat', keywordProvider: 'claude', textTemplate: 'Custom' }).aiGenerationSettings;
  assert.equal(c.keywordAIProvider, 'claude');
  assert.equal(c.textsMode, 'manual');
  assert.deepEqual(c.headlines, ['Read More About X']);
  assert.equal(c.textTemplate, '');
  // RSOC Template 6 -> Skalio generates text (no manual headlines), default provider openai
  const t = buildLaunchPayload(spec, { buyer: 'mat', textTemplate: 'RSOC Template 6' }).aiGenerationSettings;
  assert.equal(t.keywordAIProvider, 'openai');
  assert.equal(t.textsMode, 'ai');
  assert.equal(t.textTemplate, 'RSOC Template 6');
  assert.deepEqual(t.headlines, ['Read More About X']);       // headlines/primaryTexts always populated now
  assert.deepEqual(t.primaryTexts, ['Read More About X']);
});

test('manual article: per-feed articleIds (AGRSAID) + articleMode manual, no guide suffix', () => {
  const spec = {
    keyword: 'Foldable Modern Mobility Devices', images: [{ id: 'i', URL: 'u' }], headline: 'H', primaryText: 'T', countries: ['WW'],
    articleByFeed: {
      predicto: { articleId: '80b98939-956e-4c05-a343', articleName: 'Foldable Devices Help Retirees' },
      mine: { articleId: 'a4b29826-d560-4bcd-491098', articleName: 'Modern Mobility: Foldable Devices' },
    },
  };
  const p = buildLaunchPayload(spec, { buyer: 'mat', feeds: ['predicto', 'mine'], language: 'English - en', articleMode: 'manual' });
  assert.equal(p.articleId, '80b98939-956e-4c05-a343');   // manual -> primary articleId = first feed's
  assert.equal(p.aiGenerationSettings.articleMode, 'manual');
  assert.equal(p.articleKeyword, 'Foldable Modern Mobility Devices');   // no " guide" suffix
  assert.deepEqual(p.articleIds, [
    { feed: 'predicto', language: 'en', articleId: '80b98939-956e-4c05-a343', articleName: 'Foldable Devices Help Retirees' },
    { feed: 'mine', language: 'en', articleId: 'a4b29826-d560-4bcd-491098', articleName: 'Modern Mobility: Foldable Devices' },
  ]);
});

test('manual article: feeds with no match are omitted from articleIds', () => {
  const spec = { keyword: 'X', images: [], headline: 'H', primaryText: 'T', countries: ['US'], articleByFeed: { predicto: { articleId: 'p1', articleName: 'P' }, mine: null } };
  const p = buildLaunchPayload(spec, { buyer: 'mat', feeds: ['predicto', 'mine'], language: 'English - en', articleMode: 'manual' });
  assert.deepEqual(p.articleIds, [{ feed: 'predicto', language: 'en', articleId: 'p1', articleName: 'P' }]);
});

test('ai article (default): articleIds empty, guide suffix kept', () => {
  const spec = { keyword: 'X', images: [{ id: 'i', URL: 'u' }], headline: 'H', primaryText: 'T', countries: ['US'] };
  const p = buildLaunchPayload(spec, { buyer: 'mat' });
  assert.deepEqual(p.articleIds, []);
  assert.equal(p.articleId, null);
  assert.equal(p.articleKeyword, 'X guide');
});

test('feedSetupConfig only includes selected feeds', () => {
  const spec = { keyword: 'X', images: [{ id: 'i', URL: 'u' }], headline: 'H', primaryText: 'T', countries: ['US'] };
  const p = buildLaunchPayload(spec, { buyer: 'mat', feeds: ['mine'] });
  assert.deepEqual(p.feeds, ['mine']);
  assert.deepEqual(Object.keys(p.feedSetupConfig), ['mine']);   // predicto config dropped
});

test('buildFixCreative introOnly -> add intro, no removal, custom intro text', () => {
  const fc = buildFixCreative({ URL: 'https://g/x.jpg' }, { reasons: [], hasText: true }, 1, { introOnly: true, introText: 'Guide to' });
  assert.doesNotMatch(fc.instructions, /Fix only/);
  assert.match(fc.instructions, /Add a small intro line "Guide to"/);
  assert.equal(fc.introText, 'Guide to');
  assert.equal(fc.templateMode, 'reference');
});

test('buildFixCreative no-text image -> NO intro added (car/object)', () => {
  const fc = buildFixCreative({ URL: 'u' }, { reasons: ['remove the coins'], hasText: false, hasIntroText: false }, 0, {});
  assert.match(fc.instructions, /Fix only: remove the coins/);
  assert.doesNotMatch(fc.instructions, /Add a small intro line/);
  assert.equal(fc.introText, '');
  assert.equal(fc.textStyle, null);
});

test('buildFixCreative violation WITH existing intro -> remove only, no intro added', () => {
  const fc = buildFixCreative({ URL: 'u' }, { reasons: ['remove the word free'], hasIntroText: true }, 0, {});
  assert.match(fc.instructions, /Fix only: remove the word free/);
  assert.doesNotMatch(fc.instructions, /Add a small intro line/);
  assert.equal(fc.introText, '');
});

test('buildAiCreative: reference mode (1:1 with working payload) — null ref/aspect/textStyle, keeps instructions+intro', () => {
  const fc = buildAiCreative({ URL: 'https://g/a.jpg' }, 0, { instructions: 'recolor it', introText: 'Read more about' });
  assert.equal(fc.templateMode, 'reference');
  assert.equal(fc.referenceFile, null);          // reference lives at top-level creativeSettings.referenceFile
  assert.equal(fc.textSource, undefined);        // no per-creative textSource
  assert.equal(fc.instructions, 'recolor it');
  assert.equal(fc.introText, 'Read more about');
  assert.equal(fc.textStyle, 'intro');
  assert.equal(fc.aspectRatio, null);
  assert.equal(fc.alignment, null);
});

test('buildAiCreative: no instructions supplied -> default block; explicit empty -> empty; empty intro -> null', () => {
  // nothing supplied -> default block still applied (route/UI also provide it)
  const def = buildAiCreative({ URL: 'u' }, 1, {});
  assert.match(def.instructions, /Strictly Prohibited no exceptions/);
  // explicitly cleared by the user -> sent as empty (no forced default), intro null
  const empty = buildAiCreative({ URL: 'u' }, 1, { instructions: '', introText: '' });
  assert.equal(empty.instructions, '');
  assert.equal(empty.introText, null);
  assert.equal(empty.textStyle, null);
});

test('General AI mode: dashboard AI-reference shape (manualCreativeFiles + top-level referenceFile + textSource reference + gemini)', () => {
  const spec = {
    keyword: 'Police Impound Suvs', countries: ['US'], headline: 'H', primaryText: 'T',
    images: [{ id: 'i1', URL: 'https://g/1.jpg', name: 'one', type: 'image' }, { id: 'i2', URL: 'https://g/2.jpg', name: 'two', type: 'image' }],
  };
  const p = buildLaunchPayload(spec, { buyer: 'mat', creativeMode: 'ai', creativePreset: 'general', creativeInstructions: 'change colors', introText: 'Read more about', aspectRatio: '9:16' });
  const g = p.aiGenerationSettings;
  assert.equal(g.creativeMode, 'ai');
  // reference image(s) live in manualCreativeFiles (NOT empty in AI-reference mode)
  assert.equal(g.manualCreativeFiles.length, 2);
  assert.deepEqual(g.manualCreativeFiles.map((f) => f.URL), ['https://g/1.jpg', 'https://g/2.jpg']);   // full objects
  assert.equal(g.creativeSettings.languages, undefined);                    // not part of the dashboard reference shape
  assert.equal(g.creativeSettings.number, undefined);
  // ...and at the top-level creativeSettings.referenceFile (first image)
  assert.deepEqual(g.creativeSettings.referenceFile, { url: 'https://g/1.jpg', fileId: 'i1', name: 'one', type: 'image', size: 0 });
  assert.equal(g.creativeSettings.textSource, 'reference');       // not 'keyword' -> stops main-keyword fallback
  assert.equal(g.creativeSettings.imageModel, 'gpt-image-2-low'); // our fixed model — unchanged
  assert.equal(g.creativeSettings.creatives.length, 2);
  for (const c of g.creativeSettings.creatives) {
    assert.equal(c.templateMode, 'reference');
    assert.equal(c.textSource, undefined);     // NO per-creative textSource (matches working payload)
    assert.equal(c.aspectRatio, null);
    assert.equal(c.alignment, null);
    assert.equal(c.textStyle, 'intro');     // intro present -> textStyle "intro"
    assert.equal(c.instructions, 'change colors');
    assert.equal(c.introText, 'Read more about');
  }
  assert.deepEqual(g.creativeSettings.creatives.map((c) => c.referenceFile.url), ['https://g/1.jpg', 'https://g/2.jpg']);   // each creative carries its full ref
});

test('V2: bannerHeadline -> creativeSettings.headline (on-image text)', () => {
  const spec = { keyword: 'K', images: [{ id: 'i', URL: 'u', name: 'n', type: 'image' }], headline: 'H', primaryText: 'T', countries: ['US'], bannerHeadline: 'My Banner Text' };
  const g = buildLaunchPayload(spec, { buyer: 'mat', creativeMode: 'ai', creativePreset: 'general' }).aiGenerationSettings;
  assert.equal(g.creativeSettings.headline, 'My Banner Text');
});

test('Tarzo feed: domain override + manual articleId', () => {
  const spec = { keyword: 'Dental Clips', images: [{ id: 'i', URL: 'u', name: 'n', type: 'image' }], headline: 'H', primaryText: 'T', countries: ['US'], articleByFeed: { tarzo: { articleId: 'art-1', articleName: 'Dental Clips' } } };
  const p = buildLaunchPayload(spec, { buyer: 'mat', feeds: ['tarzo'], language: 'English - en', articleMode: 'manual', tarzoDomain: 'www.snowmobile.com/dcg' });
  assert.deepEqual(p.feedSetupConfig.tarzo, { domain: 'www.snowmobile.com/dcg', articleStyle: '', url_structure: 'unified' });
  assert.equal(p.articleId, 'art-1');                              // manual mode -> primary articleId set
  assert.deepEqual(p.articleIds, [{ feed: 'tarzo', language: 'en', articleId: 'art-1', articleName: 'Dental Clips' }]);
});

test('Tarzo feed: default domain + AI mode keeps articleId null', () => {
  const spec = { keyword: 'X', images: [{ id: 'i', URL: 'u' }], headline: 'H', primaryText: 'T', countries: ['US'] };
  const p = buildLaunchPayload(spec, { buyer: 'mat', feeds: ['tarzo'] });
  assert.equal(p.feedSetupConfig.tarzo.domain, 'www.atv.com/dcg');
  assert.equal(p.articleId, null);
});

test('uses provided preset data', () => {
  const spec = { keyword: 'X', images: [], headline: '', primaryText: '', countries: ['US'] };
  const presetData = { adset: { dailyBudget: 5, special_ad_categories: ['HOUSING'] }, campaign: { special_ad_categories: ['HOUSING'] } };
  const p = buildLaunchPayload(spec, { buyer: 'mat', presetId: 'house-id', presetData });
  assert.equal(p.presetId, 'house-id');
  assert.deepEqual(p.presetData.campaign.special_ad_categories, ['HOUSING']);
});
