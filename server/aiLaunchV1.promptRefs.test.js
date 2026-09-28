// Prompt Library previews as REFERENCE images + the CTA option.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPublicCreative } from './aiLaunchV1.js';
import { DEFAULT_PROMPT_REF_INSTRUCTIONS } from './launchConfig.js';

const spec = { keyword: 'senior walk in tubs', bannerHeadline: 'Walk In Tubs For Seniors', images: [{ URL: 'https://competitor/x.jpg' }] };

test('one prompt reference -> reference creative with our headline, default instructions and CTA', () => {
  const c = buildPublicCreative(spec, { creativeMode: 'ai', creativePreset: 'prompts', creativeRefImages: ['https://fm/a.jpg'], introText: 'Guide To', cta: 'Read More', aspectRatio: '1:1', textSource: 'reference' });
  assert.equal(c.templateMode, 'reference');
  assert.equal(c.referenceImage, 'https://fm/a.jpg');
  assert.equal(c.headline, 'Walk In Tubs For Seniors', 'always our headline, even with textSource=reference');
  assert.equal(c.instructions, DEFAULT_PROMPT_REF_INSTRUCTIONS);
  assert.equal(c.cta, 'Read More');
  assert.equal(c.introText, 'Guide To');
  assert.equal(c.variations, undefined);
});

test('several prompt references -> one variation each, every one carrying intro/cta/instructions', () => {
  const c = buildPublicCreative(spec, { creativeMode: 'ai', creativePreset: 'prompts', creativeRefImages: ['https://fm/a.jpg', 'https://fm/b.jpg'], cta: 'Learn More', promptRefInstructions: 'PILLS\n\nkeep design' });
  assert.equal(c.variations.length, 2);
  assert.deepEqual(c.variations.map((v) => v.referenceImage), ['https://fm/a.jpg', 'https://fm/b.jpg']);
  assert.ok(c.variations.every((v) => v.cta === 'Learn More' && v.instructions === 'PILLS\n\nkeep design' && v.textStyle === 'no_intro'));
});

test('CTA is added to the general reference creative; omitted when empty', () => {
  const two = { ...spec, images: [{ URL: 'u1' }, { URL: 'u2' }] };
  const c = buildPublicCreative(two, { creativeMode: 'ai', creativePreset: 'general', cta: 'Learn More' });
  assert.equal(c.cta, 'Learn More');
  assert.ok(c.variations.every((v) => v.cta === 'Learn More'));
  const none = buildPublicCreative(two, { creativeMode: 'ai', creativePreset: 'general' });
  assert.equal('cta' in none, false);
});

test('prompts without reference images keep the text-template behaviour', () => {
  const c = buildPublicCreative(spec, { creativeMode: 'ai', creativePreset: 'prompts', creativePrompts: ['look'], creativeRefImages: [] });
  assert.equal(c.templateMode, 'template');
});
