import { test } from 'node:test';
import assert from 'node:assert/strict';
process.env.VISION_DOWNSCALE = 'off';   // skip sharp/fetch so the mock fetch only sees Groq calls
import { scanImage, _clearVisionCache } from './complianceVision.js';

test('parses verdict + caches by url (no second fetch)', async () => {
  process.env.GROQ_API_KEY = 'test';
  _clearVisionCache();
  let calls = 0;
  global.fetch = async () => {
    calls++;
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ choices: [{ message: { content: '{"compliant": false, "nudity": true, "currency": true, "people_present": true, "reasons": ["cleavage","coins"]}' } }] }) };
  };
  const v = await scanImage({ url: 'https://g/x.jpg', keyword: 'rent to own cars' });
  assert.equal(v.compliant, false);
  assert.equal(v.nudity, true);
  assert.equal(v.currency, true);
  assert.equal(v.hasPeople, true);
  assert.deepEqual(v.reasons, ['cleavage', 'coins']);
  await scanImage({ url: 'https://g/x.jpg', keyword: 'rent to own cars' }); // served from cache
  assert.equal(calls, 1);
});

test('fail-safe: scan error -> NOT compliant (unless failOpen)', async () => {
  process.env.GROQ_API_KEY = 'test';
  _clearVisionCache();
  global.fetch = async () => { throw new Error('network'); };
  const v = await scanImage({ url: 'https://g/err.jpg', keyword: 'k' }, { retries: 0 });
  assert.equal(v.compliant, false);                 // fail-closed: never auto-launch on outage
  _clearVisionCache();
  const v2 = await scanImage({ url: 'https://g/err2.jpg', keyword: 'k' }, { retries: 0, failOpen: true });
  assert.equal(v2.compliant, true);
});
