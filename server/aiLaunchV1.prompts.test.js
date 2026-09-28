// Prompts-mode creative for the public API: each chosen prompt -> one creative via
// templateMode:'template' (no reference image, no layout id). Count of prompts = count of creatives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPublicCreative, buildPublicLaunchPayload } from './aiLaunchV1.js';
import { NO_SERIF_RULE } from './launchConfig.js';
const ns = (t) => `${t}\n\n${NO_SERIF_RULE}`;   // every prompt carries the no-serif rule

const spec = { keyword: 'foldable mobility devices', bannerHeadline: 'Foldable Mobility', images: [{ URL: 'https://x/1.jpg' }] };

test('2 prompts -> 2 creatives (variations), templateMode template, no reference image', () => {
  const c = buildPublicCreative(spec, {
    creativeMode: 'ai', creativePreset: 'prompts',
    creativePrompts: ['dark moody studio shot', 'bright minimal white background'],
    aspectRatio: '9:16',
  });
  assert.equal(c.mode, 'ai');
  assert.equal(c.templateMode, 'template');
  assert.equal(c.template, undefined);          // no saved-layout id
  assert.equal(c.referenceImage, undefined);    // pure instructions, no reference
  assert.equal(c.headline, 'Foldable Mobility'); // banner text untouched
  assert.equal(c.instructions, ns('dark moody studio shot'));
  assert.equal(c.aspectRatio, '9:16');
  assert.equal(c.variations.length, 2);         // one ad per prompt
  assert.deepEqual(c.variations.map((v) => v.instructions), [ns('dark moody studio shot'), ns('bright minimal white background')]);
  assert.ok(c.variations.every((v) => v.templateMode === 'template' && v.referenceImage === undefined && v.headline === 'Foldable Mobility'));
});

test('1 prompt -> single creative, no variations', () => {
  const c = buildPublicCreative(spec, { creativeMode: 'ai', creativePreset: 'prompts', creativePrompts: ['one look'] });
  assert.equal(c.templateMode, 'template');
  assert.equal(c.instructions, ns('one look'));
  assert.equal(c.variations, undefined);
  assert.equal(c.referenceImage, undefined);
});

test('intro text -> textStyle intro on base + every variation', () => {
  const c = buildPublicCreative(spec, { creativeMode: 'ai', creativePreset: 'prompts', creativePrompts: ['a', 'b'], introText: 'Guide To' });
  assert.equal(c.textStyle, 'intro');
  assert.equal(c.introText, 'Guide To');
  assert.ok(c.variations.every((v) => v.textStyle === 'intro' && v.introText === 'Guide To'));
});

test('textSource reference blanks the headline (keyword behaviour off)', () => {
  const c = buildPublicCreative(spec, { creativeMode: 'ai', creativePreset: 'prompts', creativePrompts: ['x'], textSource: 'reference' });
  assert.equal(c.headline, '');
});

test('caps at 10 prompts and drops blanks', () => {
  const many = Array.from({ length: 14 }, (_, i) => `p${i}`);
  const c = buildPublicCreative(spec, { creativeMode: 'ai', creativePreset: 'prompts', creativePrompts: ['  ', ...many] });
  assert.equal(c.variations.length, 10);
});

test('empty prompt list does NOT take the prompts branch (falls back to manual images)', () => {
  const c = buildPublicCreative(spec, { creativeMode: 'ai', creativePreset: 'prompts', creativePrompts: [] });
  assert.equal(c.mode, 'manual');               // fell through to the manual/competitor path
});

test('texts: chosen RSOC template is passed through; Custom/empty omits it (server defaults)', () => {
  const withTpl = buildPublicLaunchPayload(spec, { buyer: 'mat', feeds: ['tarzo'], textTemplate: 'RSOC Template 5' });
  assert.equal(withTpl.texts.template, 'RSOC Template 5');
  assert.equal(withTpl.texts.mode, 'ai');
  const custom = buildPublicLaunchPayload(spec, { buyer: 'mat', feeds: ['tarzo'], textTemplate: 'Custom' });
  assert.equal(custom.texts.template, undefined);
  const none = buildPublicLaunchPayload(spec, { buyer: 'mat', feeds: ['tarzo'] });
  assert.equal(none.texts.template, undefined);
});

test('full payload: prompts creative attached, article ai, keyword passed through', () => {
  const body = buildPublicLaunchPayload(spec, {
    creativeMode: 'ai', creativePreset: 'prompts', creativePrompts: ['look one', 'look two'],
    buyer: 'mat', feeds: ['tarzo'], language: 'English - en',
  });
  assert.equal(body.creative.templateMode, 'template');
  assert.equal(body.creative.variations.length, 2);
  assert.equal(body.article.mode, 'ai');
  assert.equal(body.mainKeyword, 'foldable mobility devices');
});
