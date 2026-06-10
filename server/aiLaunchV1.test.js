import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPublicLaunchPayload, buildPublicCreative } from './aiLaunchV1.js';

test('V1 General AI -> clean reference creative (mode ai, templateMode/textSource reference, referenceImage)', () => {
  const spec = { keyword: 'Best VPN 2026', countries: ['US'], images: [{ id: 's1', URL: 'https://g/1.jpg', name: 'n', type: 'image', source: 'ads-spy' }] };
  const b = buildPublicLaunchPayload(spec, {
    buyer: 'mat', language: 'English - en', feeds: ['predicto'],
    creativeMode: 'ai', creativePreset: 'general', creativeInstructions: 'recolor it', introText: 'Read more about',
    presetId: 'preset-1', keywordProvider: 'gemini',
  });
  assert.equal(b.platform, 'Facebook');
  assert.equal(b.mediaBuyer, 'mat');
  assert.deepEqual(b.feed, ['predicto']);
  assert.equal(b.mainKeyword, 'Best VPN 2026');
  assert.deepEqual(b.country, ['US']);
  assert.equal(b.presetId, 'preset-1');
  assert.equal(b.keywords.provider, 'gemini');
  const c = b.creative;
  assert.equal(c.mode, 'ai');
  assert.equal(c.templateMode, 'reference');
  assert.equal(c.textSource, 'reference');
  assert.equal(c.referenceImage, 'https://g/1.jpg');
  assert.equal(c.instructions, 'recolor it');
  assert.equal(c.textStyle, 'intro');
  assert.equal(c.introText, 'Read more about');
  assert.equal(c.model, 'gpt-image-2-low');
});

test('V1 no intro -> no textStyle/introText keys', () => {
  const c = buildPublicCreative(
    { images: [{ URL: 'u' }] },
    { creativeMode: 'ai', creativePreset: 'general', creativeInstructions: '', introText: '' },
  );
  assert.equal(c.textStyle, undefined);
  assert.equal(c.introText, undefined);
  assert.equal(c.referenceImage, 'u');
});

test('V1 manual creative -> files[] one per image', () => {
  const c = buildPublicCreative(
    { images: [{ URL: 'a' }, { URL: 'b' }] },
    { creativeMode: 'manual' },
  );
  assert.equal(c.mode, 'manual');
  assert.deepEqual(c.files, [{ URL: 'a' }, { URL: 'b' }]);
});

test('V1: bannerHeadline -> creative.headline', () => {
  const c = buildPublicCreative({ images: [{ URL: 'u' }], bannerHeadline: 'My Banner Text' }, { creativeMode: 'ai', creativePreset: 'general' });
  assert.equal(c.headline, 'My Banner Text');
});

test('V1 country defaults to WW when empty', () => {
  const b = buildPublicLaunchPayload({ keyword: 'k', countries: [], images: [{ URL: 'u' }] }, { buyer: 'mat', feeds: ['mine'] });
  assert.deepEqual(b.country, ['WW']);
});
