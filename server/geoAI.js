// AI geo targeting for AI Launch. Given a campaign's main keyword, a cheap fast
// LLM returns the countries where a search-arbitrage RSOC offer actually makes
// sense — so we don't blindly copy a competitor's tier-3 geo for an offer that
// doesn't exist there (e.g. a Costco offer in a country with no Costco).
//
// Uses the same Groq (OpenAI-compatible) endpoint as the vision scanner, with a
// small fast text model. Results are cached by keyword.

const GEO_URL = process.env.VISION_BASE_URL || 'https://api.groq.com/openai/v1/chat/completions';
const GEO_MODEL = process.env.GEO_MODEL || 'llama-3.1-8b-instant';
const API_KEY = process.env.VISION_API_KEY || process.env.GROQ_API_KEY || '';

export function geoAIConfigured() {
  return !!API_KEY || !!process.env.VISION_BASE_URL;
}

const SYSTEM = 'You are a media buyer for search-arbitrage RSOC (Google AFS) traffic on Meta. '
  + 'Given a campaign main keyword, reply with ONLY the 2-letter ISO country codes of the '
  + 'countries where this exact offer makes sense to advertise — where the product/service/'
  + 'brand actually exists and has search demand. Lowercase, comma-separated, no spaces, no '
  + 'explanation, no other text. Example reply: us,au,ca,gb';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cache = new Map(); // normalized keyword -> [ISO codes]

// Pull 2-letter codes out of a model reply, uppercase + dedupe.
export function parseCodes(text) {
  if (!text) return [];
  const out = [];
  const seen = new Set();
  for (const m of String(text).toLowerCase().matchAll(/\b([a-z]{2})\b/g)) {
    const c = m[1].toUpperCase();
    if (!seen.has(c)) { seen.add(c); out.push(c); }
  }
  return out.slice(0, 25);
}

async function callModel(keyword, { retries = 2, timeoutMs = 15000 } = {}) {
  const body = {
    model: GEO_MODEL, temperature: 0, max_tokens: 60,
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: `Main keyword: ${keyword}` }],
  };
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const headers = { 'content-type': 'application/json' };
      if (API_KEY) headers.authorization = `Bearer ${API_KEY}`;
      const res = await fetch(GEO_URL, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
      clearTimeout(t);
      if (res.status === 429 || res.status >= 500) {
        if (attempt === retries) throw new Error(`geo ${res.status}`);
        await sleep(1000 * (attempt + 1)); continue;
      }
      if (!res.ok) throw new Error(`geo ${res.status}`);
      const data = await res.json();
      return data.choices?.[0]?.message?.content || '';
    } catch (e) {
      clearTimeout(t);
      if (attempt === retries) throw e;
      await sleep(1000 * (attempt + 1));
    }
  }
  throw new Error('geo unreachable');
}

/**
 * Countries for a keyword (cached). Returns [] on failure so the caller can fall
 * back to the competitor geo.
 */
export async function geoForKeyword(keyword, opts = {}) {
  const key = (keyword || '').trim().toLowerCase();
  if (!key) return [];
  if (cache.has(key)) return cache.get(key);
  let codes = [];
  try { codes = parseCodes(await callModel(keyword, opts)); } catch { codes = []; }
  cache.set(key, codes);
  return codes;
}

export function _clearGeoCache() { cache.clear(); }
