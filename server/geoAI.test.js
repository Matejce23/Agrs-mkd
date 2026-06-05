import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCodes } from './geoAI.js';

test('parseCodes — extracts ISO codes, uppercase, deduped', () => {
  assert.deepEqual(parseCodes('us,au,ca,gb'), ['US', 'AU', 'CA', 'GB']);
  assert.deepEqual(parseCodes('US, AU, CA'), ['US', 'AU', 'CA']);
  assert.deepEqual(parseCodes('us,us,au'), ['US', 'AU']);            // dedupe
  assert.deepEqual(parseCodes('us au ca gb'), ['US', 'AU', 'CA', 'GB']); // whitespace separated
  assert.deepEqual(parseCodes(''), []);
  assert.deepEqual(parseCodes(null), []);
});
