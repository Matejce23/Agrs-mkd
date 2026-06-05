import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAdText } from './launchText.js';

const STRUCT1 = /^Read More About .+ - (Learn More|Info Guide|Informational Guide)$/;
const STRUCT2 = /^Learn More About .+ - (Read More|Info Guide|Informational Guide)$/;

test('headline is a 1:1 copy of primary text', () => {
  const r = buildAdText('Police Impound Suvs', 'none', () => 0.5);
  assert.equal(r.headline, r.primaryText);
  assert.ok(r.primaryText.includes('Police Impound Suvs'));
});

test('special categories ALWAYS use structure 1 or 2', () => {
  for (const cat of ['housing', 'credit', 'employment']) {
    for (let i = 0; i < 20; i++) {
      const r = buildAdText('Housing Grants', cat, Math.random);
      assert.ok(STRUCT1.test(r.primaryText) || STRUCT2.test(r.primaryText), `${cat}: ${r.primaryText}`);
      assert.ok(r.structure === 1 || r.structure === 2);
    }
  }
});

test('no-special can use any of the 5 structures', () => {
  const seen = new Set();
  for (let i = 0; i < 200; i++) seen.add(buildAdText('Dental Implants', 'none', Math.random).structure);
  assert.ok(seen.size >= 4); // randomised across structures
});

test('structure 5 is bare keyword + Informational Guide', () => {
  // force last variant (index 12 of 13 -> rng≈0.99)
  const r = buildAdText('Dental Implants', 'none', () => 0.999);
  assert.equal(r.primaryText, 'Dental Implants - Informational Guide');
});
