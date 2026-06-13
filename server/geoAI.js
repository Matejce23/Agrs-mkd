// AI geo targeting for AI Launch. Given a campaign's main keyword, a cheap fast
// LLM returns the countries where a search-arbitrage RSOC offer actually makes
// sense — so we don't blindly copy a competitor's tier-3 geo for an offer that
// doesn't exist there (e.g. a Costco offer in a country with no Costco).
//
// Uses the same Groq (OpenAI-compatible) endpoint as the vision scanner, with a
// small fast text model. Results are cached by keyword.

const GEO_URL = process.env.VISION_BASE_URL || 'https://api.groq.com/openai/v1/chat/completions';
// gpt-oss-120b: strong reasoning, JSON mode, cheap; great for precise geo. Override via GEO_MODEL.
// (Groq decommissions older llama models often — if this 404s, set GEO_MODEL to a current one.)
const GEO_MODEL = process.env.GEO_MODEL || 'openai/gpt-oss-120b';
const API_KEY = process.env.VISION_API_KEY || process.env.GROQ_API_KEY || '';

export function geoAIConfigured() {
  return !!API_KEY || !!process.env.VISION_BASE_URL;
}

const SYSTEM = `You are an expert media buyer for RSOC search-arbitrage (Google AFS / Related Search on Content) traffic bought on Meta (Facebook/Instagram).

HOW THE MONEY WORKS: you pay Meta per click; the user lands on a search-results page; revenue appears ONLY if Google AFS advertisers are actively bidding on these search terms IN THAT COUNTRY. A country is worth targeting ONLY if BOTH are true there: (1) real search demand for this topic, and (2) the advertisers / brands / programs behind it actually operate there. If the offer's advertiser base is country-locked, or the brand/program/service does not exist in a country, that country earns ~nothing — NEVER include it. A wrong country is pure wasted spend, so be precise, not broad.

YOUR TASK: given a campaign keyword and its language, return ONLY the countries where this exact offer can realistically monetise, ranked best first.

DECISION RULES (vertical-aware expansion):
1) COUNTRY-LOCKED -> return ONLY the single source country:
   - Country-specific government / benefits / regulated programs (US: Medicare, Medicaid, SNAP/EBT, VA loans, Section 8, Social Security, FAFSA; UK: PIP, Universal Credit, NHS; AU: Centrelink; etc.).
   - Country-specific regulated financial products (state/nation-specific loans, national pension/tax/insurance schemes).
   - Local / regional services where the advertiser is geographically fixed (HVAC, roofing, plumbing, local dealerships, regional law firms, "near me" services).
   - Brands / retailers that only operate in certain countries -> include only those countries.
2) GLOBALLY-ADVERTISED verticals -> return the set of countries (in the campaign language) with strong advertiser pools: mainstream insurance, banks, credit cards, consumer loans; online education / universities; consumer electronics, major auto brands, global SaaS/apps; health, supplements, medical devices; travel; mainstream ecommerce. Advertisers exist nearly everywhere; RPC is lower outside the source market but volume is real.
3) Prefer DEEP advertiser pools (scale fast, safe). For English: the large anglophone markets us, gb, ca, au, nz, ie (za where relevant). Avoid THIN pools (small LATAM/EU markets, narrow sub-niches) unless the offer is clearly global there.
4) LANGUAGE GATE: only return countries where the campaign language is the everyday search language (the ad + landing page are in that language). English -> anglophone countries; Spanish -> es,mx,ar,co,cl,pe (+us for US-Hispanic); German -> de,at,ch; French -> fr,be,ca; Portuguese -> br,pt; Italian -> it; Dutch -> nl,be. Never return a country whose people won't search in the campaign language.

OUTPUT: reply with ONLY a JSON object of the form {"countries":["us","gb"]} — lowercase 2-letter ISO 3166-1 codes, ranked best first, max 8, no other keys or text. Country-locked offer = exactly one code. When genuinely global/uncertain, default to the primary markets of the campaign language.

EXAMPLES:
medicare advantage plans 2026 / English -> {"countries":["us"]}
va home loans / English -> {"countries":["us"]}
universal credit application / English -> {"countries":["gb"]}
local roofing replacement / English -> {"countries":["us"]}
best vpn 2026 / English -> {"countries":["us","gb","ca","au","nz","ie"]}
online mba programs / English -> {"countries":["us","gb","ca","au"]}
car insurance quotes / English -> {"countries":["us","gb","ca","au"]}
electric suv deals / English -> {"countries":["us","gb","ca","au","nz"]}
seguro de coche barato / Spanish -> {"countries":["es","mx","ar","co","cl"]}`;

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
  return out.slice(0, 10);
}

async function callModel(keyword, ctx = {}, { retries = 2, timeoutMs = 15000 } = {}) {
  const language = ctx.language || 'English';
  const lines = [`Campaign language: ${language}`, `Main keyword: ${keyword}`];
  if (ctx.category && ctx.category !== 'none') lines.push(`Meta special-ad category: ${ctx.category}`);
  lines.push('', 'Reply with the JSON object of country codes only.');
  // gpt-oss / reasoning models: use JSON mode (clean {"countries":[...]} so the parser never
  // mistakes prose words for codes) + low reasoning effort + more token headroom. Other models
  // get the plain path. parseCodes() reads codes out of either shape.
  const reasoning = /gpt-oss|o1|o3|o4|deepseek-r/i.test(GEO_MODEL);
  const body = {
    model: GEO_MODEL, temperature: 0, max_tokens: reasoning ? 1024 : 80,
    messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: lines.join('\n') }],
  };
  if (reasoning) { body.response_format = { type: 'json_object' }; body.reasoning_effort = 'low'; }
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
  const kw = (keyword || '').trim();
  if (!kw) return [];
  const language = opts.language || 'English';
  const category = opts.category || 'none';
  // Geo depends on the campaign language + category, so cache on all three.
  const key = `${kw.toLowerCase()}|${language.toLowerCase()}|${category}`;
  if (cache.has(key)) return cache.get(key);
  let codes = [];
  try { codes = parseCodes(await callModel(kw, { language, category }, opts)); } catch { codes = []; }
  cache.set(key, codes);
  return codes;
}

export function _clearGeoCache() { cache.clear(); }
