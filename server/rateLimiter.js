// Per-token Skalio rate limiter. The API caps requests PER TOKEN per minute:
//   reads 120/min, writes 20/min, AI (createAIcampaign) 3/min.
// We keep one token-bucket per (token, category) so each buyer's own limits are
// tracked independently. Buckets allow a burst up to the per-minute limit, then
// refill steadily — so a preview can fire its reads quickly until the cap, and AI
// launches are paced to ~1 every 20s. Limits are env-overridable for tuning/tests.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const RATE_LIMITS = {
  read: Number(process.env.SKALIO_READ_PER_MIN || 120),
  // Public API reads: capped a bit UNDER Skalio's hard 120/min/token limit so a fast bursty preview
  // always leaves headroom for the status ping + concurrent calls on the same token (hitting exactly
  // 120 gets the token 429'd, which read as the New API being "down"). Still effectively a 100-burst.
  publicRead: Number(process.env.SKALIO_PUBLIC_READ_PER_MIN || 100),
  write: Number(process.env.SKALIO_WRITE_PER_MIN || 20),
  // Launches (ai-campaigns): paced to 2/min so one buyer's launch batch leaves more gaps for everyone
  // else's reads on Skalio's shared backend. Override via SKALIO_AI_PER_MIN.
  ai: Number(process.env.SKALIO_AI_PER_MIN || 2),
};

// Token bucket. capacity = burst (the per-minute limit); refills at limit/windowMs.
// Acquisitions are serialized through a promise chain so the token math never races
// under concurrency (the launch pool fires many at once).
class Bucket {
  constructor(limit, windowMs = 60000) {
    this.capacity = Math.max(1, limit);
    this.ratePerMs = this.capacity / windowMs;   // tokens regained per ms
    this.tokens = this.capacity;
    this.last = Date.now();
    this.chain = Promise.resolve();
    // Live monitoring counters (in-memory only, reset on restart). No API load.
    this.granted = 0;        // total slots consumed (requests sent) through this bucket
    this.throttled = 0;      // total 429s observed for this token+category
    this.lastAt = 0;         // last time a slot was granted (epoch ms)
    this.waited = 0;         // total times a caller had to wait for budget (self-throttle hits)
  }

  acquire() {
    // serialize so concurrent callers don't double-spend the same token
    const next = this.chain.then(() => this.#take());
    this.chain = next.catch(() => {});
    return next;
  }

  async #take() {
    let waitedHere = false;
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(this.capacity, this.tokens + (now - this.last) * this.ratePerMs);
      this.last = now;
      if (this.tokens >= 1) { this.tokens -= 1; this.granted += 1; this.lastAt = now; if (waitedHere) this.waited += 1; return; }
      waitedHere = true;
      const waitMs = Math.ceil((1 - this.tokens) / this.ratePerMs);
      await sleep(waitMs);
    }
  }

  // Current available budget WITHOUT consuming a slot — the live "how idle is this token" signal.
  peek() {
    const now = Date.now();
    return Math.min(this.capacity, this.tokens + (now - this.last) * this.ratePerMs);
  }

  note429() { this.throttled += 1; }

  stats() {
    return { capacity: this.capacity, available: this.peek(), granted: this.granted, throttled: this.throttled, waited: this.waited, lastAt: this.lastAt };
  }
}

const buckets = new Map();   // `${token}:${category}` -> Bucket

function bucketFor(token, category) {
  const cat = RATE_LIMITS[category] != null ? category : 'read';
  const key = `${token || 'anon'}:${cat}`;
  let b = buckets.get(key);
  if (!b) { b = new Bucket(RATE_LIMITS[cat]); buckets.set(key, b); }
  return b;
}

// Block until a slot is free for this token + category ('read' | 'write' | 'ai').
export function acquireRate(token, category = 'read') {
  return bucketFor(token, category).acquire();
}

// Available budget for a token+category right now (no consume) — used to pick the idlest token.
export function peekRate(token, category = 'read') {
  return bucketFor(token, category).peek();
}

// Record a server 429 against a token+category (for live monitoring).
export function note429(token, category = 'read') {
  bucketFor(token, category).note429();
}

// Snapshot ALL live buckets (token+category) with their counters — read straight from memory, no API
// calls. Powers the admin token-usage dashboard. Only tokens that have been used appear here.
export function snapshotBuckets() {
  const out = [];
  for (const [key, b] of buckets) {
    const i = key.lastIndexOf(':');
    out.push({ token: key.slice(0, i), category: key.slice(i + 1), ...b.stats() });
  }
  return out;
}

// Test helpers
export function _resetBuckets() { buckets.clear(); }
export const _Bucket = Bucket;
