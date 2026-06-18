// Live token-usage monitor (admin/mat-only dashboard). Reads the rate-limiter's in-memory buckets +
// counters and the user store — NO Skalio API calls, so it adds ZERO load to the API. State is
// in-memory and resets on restart (live tracking only, no persistence).

import { snapshotBuckets, RATE_LIMITS } from './rateLimiter.js';
import { getTokenOwners, getPublicTokenPool, getOldApiTokenPool } from './store.js';
import { outboundStats } from './httpClient.js';

const maskToken = (t) => {
  if (!t) return '';
  const last4 = String(t).slice(-4);
  if (String(t).startsWith('skl_live_')) return `skl_live_…${last4}`;
  return `jwt…${last4}`;   // old-API JWT
};

const statusOf = (granted, throttled, available, capacity) => {
  if (!granted && !throttled) return 'idle';
  const frac = capacity ? available / capacity : 1;
  return frac < 0.1 ? 'burned' : frac < 0.5 ? 'busy' : 'healthy';
};

// Normalize one (token, category) bucket into a display row. Falls back to a full/idle bucket when a
// category hasn't been used yet (no bucket created), using the configured limit as capacity.
function normBucket(cat, b) {
  const capacity = (b && b.capacity) ?? RATE_LIMITS[cat] ?? 0;
  const available = (b && b.available) ?? capacity;
  const granted = (b && b.granted) || 0;
  const throttled = (b && b.throttled) || 0;
  const waited = (b && b.waited) || 0;
  const lastAt = (b && b.lastAt) || 0;
  const usedPct = capacity ? Math.max(0, Math.min(100, Math.round((1 - available / capacity) * 100))) : 0;
  return { category: cat, capacity, available: Math.floor(available), usedPct, granted, throttled, waited, lastAt, status: statusOf(granted, throttled, available, capacity) };
}

function bucketsByToken() {
  const map = new Map();   // token -> { category -> bucketStats }
  for (const b of snapshotBuckets()) {
    if (!map.has(b.token)) map.set(b.token, {});
    map.get(b.token)[b.category] = b;
  }
  return map;
}

// Public read pool health (the pool that powers preview ad-spy reads).
function poolHealth(byToken) {
  const tokens = getPublicTokenPool();
  let capacity = 0, available = 0, granted = 0, throttled = 0, burned = 0, busy = 0;
  for (const t of tokens) {
    const pr = normBucket('publicRead', (byToken.get(t) || {}).publicRead);
    capacity += pr.capacity; available += pr.available; granted += pr.granted; throttled += pr.throttled;
    if (pr.status === 'burned') burned += 1; else if (pr.status === 'busy') busy += 1;
  }
  const usedPct = capacity ? Math.max(0, Math.min(100, Math.round((1 - available / capacity) * 100))) : 0;
  return { tokens: tokens.length, capacity, available, usedPct, granted, throttled, burnedTokens: burned, busyTokens: busy };
}

// ---- live history ring buffer (sampled in the background; no API calls) ----
const HISTORY_MAX = Number(process.env.TOKEN_HISTORY_MAX) || 150;
const history = [];   // [{ t, usedPct, available, throttled }]
function sample() {
  try {
    const h = poolHealth(bucketsByToken());
    history.push({ t: Date.now(), usedPct: h.usedPct, available: h.available, throttled: h.throttled });
    if (history.length > HISTORY_MAX) history.shift();
  } catch { /* never throw from the sampler */ }
}
let _timer = null;
export function startTokenSampler() {
  if (_timer) return;
  _timer = setInterval(sample, Number(process.env.TOKEN_SAMPLE_MS) || 2000);
  _timer.unref?.();
  sample();
}

// Full report for the dashboard.
export function buildUsageReport() {
  const byToken = bucketsByToken();
  const owners = getTokenOwners();
  const publicPool = new Set(getPublicTokenPool());

  // Group token-owners into per-buyer rows.
  const buyers = new Map();
  for (const o of owners) {
    if (!buyers.has(o.username)) {
      buyers.set(o.username, { username: o.username, displayName: o.displayName, buyerCode: o.buyerCode || '', public: null, old: null });
    }
    const row = buyers.get(o.username);
    const tb = byToken.get(o.token) || {};
    if (o.kind === 'public') {
      row.public = {
        token: maskToken(o.token),
        inPool: publicPool.has(o.token),
        read: normBucket('publicRead', tb.publicRead),   // preview/ads-spy + presets reads
        launch: normBucket('ai', tb.ai),                 // ai-campaigns launches (3/min)
        write: normBucket('write', tb.write),
      };
    } else {
      row.old = { token: maskToken(o.token), read: normBucket('read', tb.read) };   // old-API (channels, article search, fallback)
    }
  }

  const pool = poolHealth(byToken);
  // Idlest public token = what the pool picker would grab next.
  let next = null;
  for (const o of owners) {
    if (o.kind !== 'public') continue;
    const pr = normBucket('publicRead', (byToken.get(o.token) || {}).publicRead);
    if (!next || pr.available > next.available) next = { buyer: o.displayName, available: pr.available };
  }

  // Global totals across every bucket.
  let totalGranted = 0, totalThrottled = 0;
  for (const b of snapshotBuckets()) { totalGranted += b.granted || 0; totalThrottled += b.throttled || 0; }

  return {
    buyers: [...buyers.values()],
    pool,
    pickerNext: next,
    totals: { granted: totalGranted, throttled: totalThrottled, oldPoolTokens: getOldApiTokenPool().length },
    outbound: outboundStats(),   // live outbound socket usage (inFlight/peak/total/timedOut) — leak watch
    limits: RATE_LIMITS,
    history: history.slice(),
    sampledAt: new Date().toISOString(),
  };
}
