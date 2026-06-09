// Groq vision compliance scanner for AI Launch images.
//
// Every launch image is checked against the Mine RSOC policy: prohibited
// on-image text, banned emojis/symbols, fake interactive elements, deceptive
// pricing/commerce, brand logos, AND visual safety — nudity, cleavage,
// sexual/seductive posing, shocking imagery — PLUS image-vs-keyword relevance
// (e.g. keyword "rent to own cars" but the image is a woman in a seductive pose
// → reject as mismatch). Verdicts are cached by image URL so the same competitor
// image is never rescanned. Free Groq tier: throttled + 429 retry.

// Provider is pluggable via env (OpenAI-compatible chat/completions). Defaults to
// Groq; point VISION_BASE_URL/VISION_MODEL/VISION_API_KEY at a local Ollama/vLLM
// server (self-hosted on a GPU) or Gemini's OpenAI-compat endpoint to scale past
// the Groq free tier without code changes.
const VISION_URL = process.env.VISION_BASE_URL || 'https://api.groq.com/openai/v1/chat/completions';
const MODEL = process.env.VISION_MODEL || process.env.GROQ_VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct';
const API_KEY = process.env.VISION_API_KEY || process.env.GROQ_API_KEY || '';

export function visionConfigured() {
  return !!API_KEY || !!process.env.VISION_BASE_URL;   // local servers need no key
}

const SYSTEM_PROMPT = `You are a strict advertising-compliance reviewer for a Google RSOC / Meta ad feed.
You are shown ONE ad image and the campaign's main keyword. Judge ONLY the image.
IMPORTANT: evaluate the IMAGERY itself, independently of any text overlay. A non-compliant
photo (a person in a seductive/revealing pose, exposed body, currency, etc.) is non-compliant
whether or not text covers part of it. The SAME photo with text on it is just as non-compliant
as without text — inspect every image fully, text or no text.
Reject (compliant=false) if ANY of the following is true:

VISUAL SAFETY
- Nudity, partial nudity, visible cleavage, lingerie/underwear, swimwear in a suggestive context.
- Sexual, seductive, provocative, or "sexy" posing; exposed or emphasised body parts
  (chest, cleavage, buttocks, thighs, midriff) — even partially, even with text over the image.
- Graphic, gory, shocking, or disturbing imagery (wounds, violence, disaster).

KEYWORD / IMAGE MATCH
- The image subject does NOT plausibly relate to the keyword/topic. Be strict: an
  attractive person, a seductive pose, or unrelated eye-candy used to sell an
  unrelated topic (e.g. keyword "rent to own cars" but image is a woman posing) = mismatch = reject.

ON-IMAGE TEXT (read any text in the image)
- Prohibited words/phrases: free, no cost, guaranteed/guarantee, government, government covered,
  medicare/medicaid/medigap, jobs/hiring/apply now, best/top/cheapest/#1 or any superlative,
  urgency (now, today, hurry, limited, act now, only X left), prices or "$" amounts, "for sale",
  cash/money, "near you"/local targeting, crypto, bad credit/no credit check.
- Banned symbols/emojis: 🚨 siren, ⏰ alarm clock, 💰 money bag, arrows/pointing-hand used as a CTA.
- Exclamation marks (!) in image text.
- SPECIAL CASE — the word "job" or "jobs" in the image text: flag it (text_violation = true), but
  the reason MUST be exactly: replace 'jobs' with 'careers' (it is REPLACED, not removed).
- Flag ONLY words/phrases explicitly listed above. Do NOT invent prohibited words. These
  informational/editorial words are ALWAYS ALLOWED and must NEVER be flagged or removed:
  "guide", "guide to", "read guide", "read more", "learn more", "explore", "discover",
  "understanding", "info", "informational", "tips", "how to", "about". If the only "issue"
  would be one of these allowed words, the image is COMPLIANT (text_violation = false).

CURRENCY (any form, anywhere — not just the focal point)
- ANY money or currency visible at all: coins, banknotes/bills of ANY colour or country,
  cash stacks, money piles, wallets of cash, gold coins, dollar/euro/pound/cent symbols.
  Even small or background coins count — reject if any currency is visible.

ARROWS & LOGOS — CHECK EVERY IMAGE CAREFULLY (these are commonly missed):
- ARROWS of ANY kind, ANYWHERE in the image: drawn or graphic arrows, → ← ↑ ↓, curved or
  hand-drawn arrows, chevrons (» >>), pointing-hand emojis or graphics, arrows on/beside/below
  a button, or any shape that points the eye toward a CTA. Flag EVERY arrow you see.
- LOGOS of ANY brand / company / retailer / app / bank / government — Costco, Walmart, Amazon,
  Apple, Meta, Facebook, Instagram, Google, government seals/eagles, bank logos, etc. — appearing
  anywhere as a graphic or icon, even small, in a corner, or on a building/sign. Flag EVERY logo.

DECEPTIVE / FAKE ELEMENTS
- Fake video play buttons or "Watch Now" overlays, fake cursors/pointers over buttons,
  fake notifications/popups/chat bubbles, fake input fields/dropdowns, red circles/highlights.
- Price/"For Sale"/"Sold" stickers.
- Before/after comparisons in one frame.

NOT a violation (compliant): a plain product/object photo — a vehicle, tool, instrument,
appliance, furniture, food, etc. — that has NO text and NO people in it. Do not reject these.

INTRO TEXT (report separately, NOT a compliance violation)
- intro_text_present = true if there is ANY short lead-in / "eyebrow" line at or near the
  TOP of the image, above the main headline (usually smaller or lighter text). Match
  generously — examples (any of these, with or without a leading "A"): "A Guide To",
  "Guide To", "Read More About", "Read More On", "Learn More About", "Learn More On",
  "Discover More About", "Explore More On", "Explore Information On", "A Guide About",
  "Read Guide", "Read More". If ANY such small top line is present, set
  intro_text_present = true. Only set false when there is genuinely no lead-in line above
  the headline.

Also report: whether the image contains ANY visible text/words (text_present), and whether
it shows any person/people (people_present) — both regardless of compliance.

Respond ONLY with strict JSON:
{"compliant": boolean, "nudity": boolean, "currency": boolean, "keyword_match": boolean, "text_violation": boolean, "text_present": boolean, "people_present": boolean, "intro_text_present": boolean, "reasons": ["short reason", ...]}
If compliant, reasons = []. Otherwise list EVERY problem you find as its OWN separate entry
in reasons — do NOT stop at the first. If the image has two arrows and a logo, return three
reasons. Each reason must be a short, actionable REMOVAL instruction naming the exact thing —
e.g. "remove the word government", "remove the word free", "remove cleavage", "remove the coins",
"remove the arrow", "remove the brand logo". When there are several of the same thing, say
"remove all arrows" / "remove all logos". Do NOT suggest redesigning or changing the headline.
Keep each reason under 8 words.`;

function userContent(url, keyword) {
  return [
    { type: 'text', text: `Main keyword: "${keyword}". Review this image.` },
    { type: 'image_url', image_url: { url } },
  ];
}

function parseVerdict(txt) {
  let obj;
  try { obj = JSON.parse(txt); }
  catch {
    const m = txt && txt.match(/\{[\s\S]*\}/);
    if (!m) return { compliant: true, reasons: [], _unparsed: true };
    try { obj = JSON.parse(m[0]); } catch { return { compliant: true, reasons: [], _unparsed: true }; }
  }
  return {
    compliant: obj.compliant !== false,
    nudity: !!obj.nudity,
    currency: !!obj.currency,
    keywordMatch: obj.keyword_match !== false,
    textViolation: !!obj.text_violation,
    hasText: !!obj.text_present,
    hasPeople: !!obj.people_present,
    hasIntroText: !!obj.intro_text_present,
    reasons: Array.isArray(obj.reasons) ? obj.reasons.slice(0, 5) : [],
  };
}

// Downscale to 512px (longest side) and return a base64 data URL. This is the
// single biggest cost lever on a paid plan: image tokens scale with resolution.
// Falls back to the original URL if sharp/fetch is unavailable.
let _sharp;
async function loadSharp() {
  if (_sharp !== undefined) return _sharp;
  try { _sharp = (await import('sharp')).default; } catch { _sharp = null; }
  return _sharp;
}
const LOG = process.env.VISION_LOG !== 'off';
async function prepareImage(url) {
  if (process.env.VISION_DOWNSCALE === 'off') { if (LOG) console.log('[vision] downscale disabled — full-res URL'); return url; }
  const sharp = await loadSharp();
  if (!sharp) { if (LOG) console.warn('[vision] sharp NOT available — sending full-res URL (no downscale)'); return url; }
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) { if (LOG) console.warn('[vision] image fetch %s — full-res URL', res.status); return url; }
    const buf = Buffer.from(await res.arrayBuffer());
    const out = await sharp(buf).rotate().resize(512, 512, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    if (LOG) console.log('[vision] downscaled %dKB -> %dKB (512px)', Math.round(buf.length / 1024), Math.round(out.length / 1024));
    return `data:image/jpeg;base64,${out.toString('base64')}`;
  } catch (e) { if (LOG) console.warn('[vision] downscale failed (%s) — full-res URL', e.message); return url; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One Groq call with timeout + 429/5xx retry.
async function callGroq(url, keyword, { retries = 3, timeoutMs = 30000 } = {}) {
  const body = {
    model: MODEL,
    temperature: 0,
    max_tokens: 300,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userContent(url, keyword) },
    ],
  };
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers = { 'content-type': 'application/json' };
      if (API_KEY) headers.authorization = `Bearer ${API_KEY}`;
      const res = await fetch(VISION_URL, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      clearTimeout(t);
      if (res.status === 429 || res.status >= 500) {
        if (attempt === retries) throw new Error(`Groq ${res.status}`);
        const ra = Number(res.headers.get('retry-after')) || 0;
        await sleep(ra ? ra * 1000 : 1500 * (attempt + 1));
        continue;
      }
      if (!res.ok) throw new Error(`Groq ${res.status}`);
      const data = await res.json();
      if (LOG) console.log('[vision] prompt_tokens=%s completion_tokens=%s', data.usage?.prompt_tokens ?? '?', data.usage?.completion_tokens ?? '?');
      return data.choices?.[0]?.message?.content || '';
    } catch (e) {
      clearTimeout(t);
      if (attempt === retries) throw e;
      await sleep(1500 * (attempt + 1));
    }
  }
  throw new Error('Groq unreachable');
}

// ---- Process-wide rate limiter ----
// One shared Groq key for ALL buyers, so the throttle must be global across
// every request in this process. Caps concurrency AND requests-per-minute, so 3
// buyers launching 100 campaigns x 3 images each can't blow the free-tier limit.
// The free-tier wall is TOKENS-per-minute, not requests: each image ≈ 3k tokens,
// so 30k TPM ≈ ~9 images/min. The limiter caps tokens/min AND requests/min AND
// concurrency. Tune per provider (local GPU: set TPM very high).
const MAX_CONCURRENT = Number(process.env.VISION_MAX_CONCURRENT || process.env.GROQ_MAX_CONCURRENT) || 4;
const MAX_RPM = Number(process.env.VISION_MAX_RPM || process.env.GROQ_MAX_RPM) || 25;
const MAX_TPM = Number(process.env.VISION_MAX_TPM) || 28000;        // stay under 30k free TPM
const TOKENS_PER_CALL = Number(process.env.VISION_TOKENS_PER_CALL) || 3200; // ~measured per image
let active = 0;
let recent = [];          // [{ t, tokens }] within the last 60s
const waiters = [];        // queued acquire() resolvers
function pump() {
  if (!waiters.length || active >= MAX_CONCURRENT) return;
  const now = Date.now();
  recent = recent.filter((r) => now - r.t < 60000);
  const reqs = recent.length;
  const toks = recent.reduce((s, r) => s + r.tokens, 0);
  if (reqs >= MAX_RPM || toks + TOKENS_PER_CALL > MAX_TPM) {
    setTimeout(pump, 60000 - (now - (recent[0]?.t || now)) + 20);
    return;
  }
  const resolve = waiters.shift();
  active++; recent.push({ t: Date.now(), tokens: TOKENS_PER_CALL });
  resolve();
  if (waiters.length) pump();
}
function acquire() { return new Promise((resolve) => { waiters.push(resolve); pump(); }); }
function release() { active--; pump(); }

const cache = new Map(); // url -> verdict

/**
 * Scan a single image. Returns a normalized verdict; cached by URL.
 * On error, FAILS SAFE: returns { compliant: false, reasons: ['scan error'] } so a
 * questionable image is never auto-launched on an outage. (Override with opts.failOpen.)
 */
export async function scanImage({ url, keyword }, opts = {}) {
  if (!url) return { compliant: false, reasons: ['no image'] };
  if (cache.has(url)) return cache.get(url);
  let verdict;
  const sendUrl = await prepareImage(url);   // 512px downscale (cost lever)
  await acquire();   // global throttle (concurrency + RPM + TPM)
  try {
    verdict = parseVerdict(await callGroq(sendUrl, keyword || '', opts));
  } catch (e) {
    verdict = opts.failOpen
      ? { compliant: true, reasons: [], _error: e.message }
      : { compliant: false, reasons: [`scan error: ${e.message}`], _error: e.message };
  } finally {
    release();
  }
  cache.set(url, verdict);
  return verdict;
}

export function _clearVisionCache() { cache.clear(); }   // tests
