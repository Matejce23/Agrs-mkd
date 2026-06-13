import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPublicCreative, buildPublicLaunchPayload } from './aiLaunchV1.js';
import { DEFAULT_PRESET_ID } from './launchConfig.js';

const img = (u) => ({ id: `scrapper-${u}`, URL: `https://x/${u}.jpg`, name: 'p', type: 'image', source: 'ads-spy' });

test('New API: AI reference creative, single image', () => {
  const c = buildPublicCreative(
    { images: [img('a')], bannerHeadline: 'Dental Clips Guide' },
    { creativeMode: 'ai', creativePreset: 'general', creativeInstructions: 'do x', aspectRatio: '1:1' },
  );
  assert.equal(c.mode, 'ai');
  assert.equal(c.model, 'gpt-image-2-low');           // gpt-image-2-low only, never gemini
  assert.equal(c.templateMode, 'reference');
  assert.equal(c.referenceImage, 'https://x/a.jpg');
  assert.equal(c.headline, 'Dental Clips Guide');     // banner text drives on-image text
  assert.equal(c.instructions, 'do x');
  assert.equal(c.textStyle, 'no_intro');
  assert.equal(c.aspectRatio, '1:1');
  assert.ok(!c.variations);
});

test('New API: AI reference -> one ad per image via variations (+ top-level referenceImage)', () => {
  const c = buildPublicCreative(
    { images: [img('a'), img('b'), img('c')], bannerHeadline: 'Banner' },
    { creativeMode: 'ai', creativePreset: 'general', introText: 'Read more about', aspectRatio: '1:1' },
  );
  assert.equal(c.mode, 'ai');
  assert.equal(c.referenceImage, 'https://x/a.jpg');   // top-level always set (validity fix)
  assert.equal(c.variations.length, 3);
  assert.deepEqual(c.variations.map((v) => v.referenceImage), ['https://x/a.jpg', 'https://x/b.jpg', 'https://x/c.jpg']);
  // each variation is a FULL creative: headline + intro + aspect (not inherited from top level)
  assert.ok(c.variations.every((v) => v.headline === 'Banner' && v.templateMode === 'reference'));
  assert.ok(c.variations.every((v) => v.textStyle === 'intro' && v.introText === 'Read more about' && v.aspectRatio === '1:1'));
});

test('New API: textSource keyword -> headline = banner text on every variation', () => {
  const c = buildPublicCreative(
    { images: [img('a'), img('b')], bannerHeadline: 'My Banner' },
    { creativeMode: 'ai', creativePreset: 'general', textSource: 'keyword' },
  );
  assert.equal(c.variations.length, 2);
  assert.equal(c.referenceImage, 'https://x/a.jpg');
  assert.ok(c.variations.every((v) => v.headline === 'My Banner'));
});

test('New API: textSource reference -> headline blank (test fallback)', () => {
  const single = buildPublicCreative(
    { images: [img('a')], bannerHeadline: 'My Banner' },
    { creativeMode: 'ai', creativePreset: 'general', textSource: 'reference' },
  );
  assert.equal(single.headline, '');
  const multi = buildPublicCreative(
    { images: [img('a'), img('b')], bannerHeadline: 'My Banner' },
    { creativeMode: 'ai', creativePreset: 'general', textSource: 'reference' },
  );
  assert.ok(multi.variations.every((v) => v.headline === ''));
});

test('New API: intro text -> textStyle intro', () => {
  const c = buildPublicCreative(
    { images: [img('a')], bannerHeadline: 'B' },
    { creativeMode: 'ai', creativePreset: 'general', introText: 'Read more about' },
  );
  assert.equal(c.textStyle, 'intro');
  assert.equal(c.introText, 'Read more about');
});

test('New API: manual creative -> one file per image', () => {
  const c = buildPublicCreative({ images: [img('a'), img('b')] }, { creativeMode: 'manual' });
  assert.equal(c.mode, 'manual');
  assert.deepEqual(c.files, [{ URL: 'https://x/a.jpg' }, { URL: 'https://x/b.jpg' }]);
});

test('New API: payload uses preset system + AI article by default', () => {
  const p = buildPublicLaunchPayload(
    { keyword: 'best vpn', images: [img('a')], bannerHeadline: 'best vpn', countries: ['US'] },
    { buyer: 'mat', feeds: ['mine'], creativeMode: 'ai', creativePreset: 'general', keywordProvider: 'gemini' },
  );
  assert.equal(p.platform, 'Facebook');
  assert.equal(p.mediaBuyer, 'mat');
  assert.deepEqual(p.feed, ['mine']);
  assert.equal(p.mainKeyword, 'best vpn');
  assert.deepEqual(p.country, ['US']);
  assert.equal(p.presetId, DEFAULT_PRESET_ID);        // same preset system as Old API
  assert.equal(p.keywords.provider, 'gemini');
  assert.deepEqual(p.article, { mode: 'ai' });
  assert.ok(p.feedSetupConfig.mine.domain);           // landing domain carried per feed
  assert.equal(p.creative.mode, 'ai');
});

test('New API: explicit presetId wins', () => {
  const p = buildPublicLaunchPayload(
    { keyword: 'k', images: [img('a')], countries: [] },
    { buyer: 'mat', feeds: ['mine'], presetId: 'house-id' },
  );
  assert.equal(p.presetId, 'house-id');
  assert.deepEqual(p.country, ['WW']);                // empty countries -> worldwide
});

test('New API: manual article attaches AGRSAID', () => {
  const p = buildPublicLaunchPayload(
    { keyword: 'k', images: [img('a')], countries: ['US'], articleByFeed: { mine: { articleId: 'AID-1', articleName: 'n' } } },
    { buyer: 'mat', feeds: ['mine'], articleMode: 'manual', creativeMode: 'ai', creativePreset: 'general' },
  );
  assert.deepEqual(p.article, { mode: 'manual', id: 'AID-1' });
});

test('New API: domainByFeed + mine style/category flow into feedSetupConfig', () => {
  const p = buildPublicLaunchPayload(
    { keyword: 'k', images: [img('a')], countries: ['US'] },
    { buyer: 'mat', feeds: ['mine', 'predicto'], domainByFeed: { mine: 'www.wiserlens.com', predicto: 'sportfoy.com' }, mineStyle: 'norange', mineAdsCategory: 'h' },
  );
  assert.equal(p.feedSetupConfig.mine.domain, 'www.wiserlens.com');
  assert.equal(p.feedSetupConfig.mine.articleStyle, 'norange');
  assert.equal(p.feedSetupConfig.mine.adsCategory, 'h');
  assert.equal(p.feedSetupConfig.predicto.domain, 'sportfoy.com');
});
