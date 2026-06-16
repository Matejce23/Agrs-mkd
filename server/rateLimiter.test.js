import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _Bucket, acquireRate, peekRate, _resetBuckets, RATE_LIMITS } from './rateLimiter.js';

test('bucket allows a burst up to capacity, then paces', async () => {
  const b = new _Bucket(3, 300);   // 3 per 300ms -> ~100ms per token after burst
  const t0 = Date.now();
  await b.acquire(); await b.acquire(); await b.acquire();   // burst of 3 = instant
  assert.ok(Date.now() - t0 < 70, 'burst of 3 should be near-instant');
  await b.acquire();   // 4th must wait for a refill (~100ms)
  assert.ok(Date.now() - t0 >= 90, '4th acquire should wait for refill');
});

test('concurrent acquires are serialized (no double-spend)', async () => {
  const b = new _Bucket(2, 200);   // 2 burst, then ~100ms each
  const t0 = Date.now();
  await Promise.all([b.acquire(), b.acquire(), b.acquire(), b.acquire()]);   // 2 instant + 2 paced
  assert.ok(Date.now() - t0 >= 180, '4 tokens at 2/200ms should take ~200ms');
});

test('acquireRate is keyed per (token, category) — independent buckets', async () => {
  _resetBuckets();
  // different tokens / categories never block each other; all resolve fast
  const t0 = Date.now();
  await Promise.all([
    acquireRate('tokenA', 'ai'),
    acquireRate('tokenB', 'ai'),
    acquireRate('tokenA', 'read'),
    acquireRate('tokenA', 'write'),
  ]);
  assert.ok(Date.now() - t0 < 60, 'distinct token/category buckets resolve independently');
  _resetBuckets();
});

test('unknown category falls back to read limit (no crash)', async () => {
  _resetBuckets();
  await acquireRate('tok', 'bogus');   // should not throw
  _resetBuckets();
});

test('peekRate reports available budget WITHOUT consuming; acquireRate consumes', async () => {
  _resetBuckets();
  const tok = 'tok-peek';
  const cap = RATE_LIMITS.read;
  assert.ok(Math.abs(peekRate(tok, 'read') - cap) < 1, 'fresh bucket starts ~full');
  peekRate(tok, 'read'); peekRate(tok, 'read');                 // peeking must not consume
  assert.ok(Math.abs(peekRate(tok, 'read') - cap) < 1, 'peek did not consume');
  await acquireRate(tok, 'read');                               // acquiring consumes a slot
  assert.ok(peekRate(tok, 'read') <= cap - 0.5, 'acquire consumed ~1 slot');
  _resetBuckets();
});

test('idlest token = highest peek: a drained token reports less budget than a fresh one', async () => {
  _resetBuckets();
  const busy = 'tok-busy', fresh = 'tok-fresh';
  for (let i = 0; i < 50; i++) await acquireRate(busy, 'read');   // drain `busy`
  assert.ok(peekRate(fresh, 'read') > peekRate(busy, 'read'), 'fresh token is the idler pick');
  _resetBuckets();
});
