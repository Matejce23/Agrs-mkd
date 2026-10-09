// Classification + compliance + geo templates for AI Launch.
// Rules are the authoritative spec from the "bot ai" guide. Matching is
// word-boundary (with optional trailing -s) so a banned WORD is caught anywhere
// in the keyword without firing mid-word (e.g. "now" ≠ "snow", "top" ≠ "laptop").

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// \bterm\b  OR  \bterms\b  (whole word, allow simple plural)
const word = (t) => new RegExp('\\b' + esc(t) + 's?\\b', 'i');
const anyWord = (text, terms) => terms.some((t) => word(t).test(text));
// leading-boundary match: \bterm — catches term/terms/terming/termX but not mid-word
// (e.g. "work" matches work/working/workforce but NOT network/artwork/homework)
const lead = (t) => new RegExp('\\b' + esc(t), 'i');
const anyLead = (text, terms) => terms.some((t) => lead(t).test(text));

// ---- GEO templates ----
export const GEO_TEMPLATES = {
  competitor: null,
  t1en: ['US', 'AU', 'CA', 'GB'],
  t1: ['US', 'AU', 'CA', 'GB', 'IE', 'NZ', 'AT', 'BE', 'CH', 'DE', 'FI', 'DK', 'FR', 'LU', 'NL', 'NO', 'SE'],
  // Added from "Countries Target" list — stored 1:1 (exact). resolveGeo() dedupes
  // at selection time, so any internal overlap never sends duplicate codes.
  t1t2eu: ['AT', 'AU', 'BE', 'CA', 'CH', 'DE', 'DK', 'FI', 'FR', 'GB', 'IE', 'JP', 'LU', 'NL', 'NO', 'NZ', 'SE', 'US', 'AE', 'BG', 'BR', 'CL', 'CO', 'CZ', 'EE', 'GR', 'HR', 'HU', 'LT', 'LV', 'MX', 'MY', 'PL', 'RO', 'SK', 'TR', 'ZA', 'AT', 'BE', 'CH', 'DE', 'DK', 'ES', 'FI', 'FR', 'GB', 'IE', 'LU', 'NL', 'NO', 'PT', 'SE'],
  worldwide: ['AD', 'AE', 'AL', 'AM', 'AO', 'AR', 'AT', 'AU', 'AW', 'AZ', 'BA', 'BB', 'BD', 'BE', 'BG', 'BH', 'BI', 'BJ', 'BN', 'BO', 'BR', 'BS', 'BW', 'CA', 'CD', 'CF', 'CG', 'CH', 'CI', 'CL', 'CM', 'CO', 'CR', 'CW', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DO', 'DZ', 'EC', 'EE', 'EG', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FR', 'GA', 'GB', 'GE', 'GH', 'GM', 'GN', 'GQ', 'GR', 'GT', 'GY', 'HK', 'HN', 'HR', 'HT', 'HU', 'IE', 'IL', 'IN', 'IQ', 'IS', 'IT', 'JM', 'JO', 'JP', 'KE', 'KG', 'KH', 'KW', 'KZ', 'LA', 'LB', 'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MG', 'MK', 'ML', 'MM', 'MN', 'MR', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ', 'NA', 'NE', 'NG', 'NI', 'NL', 'NO', 'NP', 'NZ', 'OM', 'PA', 'PE', 'PG', 'PH', 'PK', 'PL', 'PR', 'PT', 'PY', 'QA', 'RO', 'RS', 'RW', 'SA', 'SE', 'SI', 'SK', 'SL', 'SN', 'SR', 'SV', 'TD', 'TG', 'TJ', 'TM', 'TN', 'TR', 'TT', 'TZ', 'UA', 'UG', 'US', 'UY', 'UZ', 'VE', 'VN', 'ZA', 'ZM', 'ZW'],
  worldwideEs: ['AR', 'BO', 'BR', 'CL', 'CO', 'CR', 'DO', 'EC', 'ES', 'GT', 'HN', 'MX', 'NI', 'PA', 'PE', 'PY', 'SV', 'UY', 'VE'],
  t2: ['AE', 'BG', 'BR', 'CL', 'CO', 'CZ', 'EE', 'GR', 'HR', 'HU', 'LT', 'LV', 'MX', 'MY', 'PL', 'RO', 'SK', 'TR', 'ZA'],
  europe: ['AT', 'BE', 'CH', 'DE', 'DK', 'ES', 'FI', 'FR', 'GB', 'IE', 'LU', 'NL', 'NO', 'PT', 'SE'],
  t1fr: ['BE', 'CA', 'CH', 'FR'],
  t1de: ['AT', 'CH', 'DE', 'LI', 'LU'],
  t1nl: ['BE', 'NL'],
  latam: ['AR', 'BO', 'BR', 'CL', 'CO', 'CR', 'DO', 'EC', 'GT', 'HN', 'MX', 'NI', 'PA', 'PE', 'PY', 'SV', 'UY'],
};
export function resolveGeo(geoMode, competitorGeo) {
  // Templates are stored 1:1 from the source file; dedupe only here, when one is
  // actually chosen, so a single launch never carries duplicate country codes.
  if (geoMode && GEO_TEMPLATES[geoMode]) return [...new Set(GEO_TEMPLATES[geoMode])];
  return [...new Set(competitorGeo || [])];
}

// Multi-language geo: when a campaign is launched in an EXTRA language (not the scrape language),
// the geo is forced to that language's own markets (the scrape language keeps the UI geo option).
// Hardcoded per language code. es/fr/de/nl mirror the worldwideEs / t1fr / t1de / t1nl sets.
export const LANG_GEO = {
  en: ['US', 'GB', 'CA', 'AU', 'NZ', 'IE'],
  es: ['AR', 'BO', 'BR', 'CL', 'CO', 'CR', 'DO', 'EC', 'ES', 'GT', 'HN', 'MX', 'NI', 'PA', 'PE', 'PY', 'SV', 'UY', 'VE'],
  fr: ['BE', 'CA', 'CH', 'FR'],
  de: ['AT', 'CH', 'DE', 'LI', 'LU'],
  nl: ['BE', 'NL'],
  it: ['IT', 'CH'],
  pt: ['BR', 'PT'],
  ja: ['JP'],
  ko: ['KR'],
  sv: ['SE'],
  ar: ['AE', 'SA', 'QA', 'KW', 'BH', 'OM', 'EG', 'JO'],
  tr: ['TR'],
  ru: ['RU', 'KZ', 'BY'],
  hi: ['IN'],
  no: ['NO'],
  da: ['DK'],
  fi: ['FI'],
  he: ['IL'],
  el: ['GR', 'CY'],
  ro: ['RO', 'MD'],
  pl: ['PL'],
  hu: ['HU'],
  bg: ['BG'],
  cs: ['CZ'],
};
// Geo for one launch language. Scrape language keeps its (UI-selected) geo; extras use LANG_GEO.
export function geoForLanguage(lang, scrapeLang, scrapeGeo) {
  if (!lang || lang === scrapeLang) return scrapeGeo;
  const code = (String(lang).includes(' - ') ? String(lang).split(' - ')[1] : String(lang)).trim().toLowerCase();
  const g = LANG_GEO[code];
  return (g && g.length) ? g : scrapeGeo;
}

// ---- Special-ad-category classification (Auto-tROAS) ----
// Authoritative rules:
//   • "lawyer" anywhere        -> ALWAYS No Special (overrides everything)
//   • House/Housing/Home(s)/Apartment(s)/Rent/Rent-To-Own -> Housing
//       (this also routes "Housing Grants" and "Home Loan" -> Housing as required)
//   • Grants / Scholarships / Loans / Insurance / Credit / Mortgage -> Credit (FB "Financial products & services")
//   • Financing / finance / payments / payment plans -> Credit (same FB category: a payment plan or
//     financing offer IS a financial service, even when the product itself is a trailer or a hot tub)
//   • Careers / Jobs / Training / Visa -> Employment
//   • otherwise -> No Special
// Per the bot-ai guide: Housing triggers ONLY on house/apartment words.
export const HOUSING_TERMS = ['house', 'apartment', 'housing']; // house(s), apartment(s), housing
export const CREDIT_TERMS = [
  'scholarship', 'loan', 'mortgage', 'insurance', 'credit', 'rent to own', 'rent-to-own', 'lease to own', 'lease-to-own',
  'grant', 'pay monthly', 'installment', 'pay', 'funding', 'funded',
  // 'payment' covers "payment plans" and "monthly payments". NOTE: plain 'pay' above is whole-word
  // (\bpays?\b) so it does NOT match "payments" — that gap put financing offers in No-special.
  'payment',
  'assistance program', 'trial', 'clinical trial',
  // Government programs/benefits/aid are financial assistance -> Credit (FB "Financial products & services").
  // Housing words still win ("government housing" -> Housing), and "lawyer" still forces No special.
  'government',
];
// leading-boundary credit terms: "financ" catches finance / finances / financing / financed /
// financial (and the French "financement"), which whole-word matching misses entirely. Meta treats
// financing and payment-plan offers as Financial Products & Services, so they must not stay No-special.
export const CREDIT_LEAD = ['financ'];
export const EMPLOYMENT_TERMS = ['career', 'job', 'training', 'visa'];
// leading-boundary employment terms: "work" catches work/working/workforce and
// phrases like "Work In Spain As Construction" (but not network/artwork).
export const EMPLOYMENT_LEAD = ['work'];

// Competitor tracking junk to strip from the main keyword (whole word, any case).
export const JUNK_WORDS = ['vev', 'p2c', 'blge1315', 'arz', 'crp', 'en', 'a29t', 'es', 'm', 'de', 'fr', 'nl', 'pt', 'check'];
// Remove junk tokens + any multi-digit number (except 2026). Collapse whitespace.
export function cleanMainKeyword(kw) {
  let s = kw || '';
  for (const w of JUNK_WORDS) s = s.replace(new RegExp(`\\b${w}\\b`, 'gi'), ' ');
  s = s.replace(/\b\d{2,}\b/g, (m) => (m === '2026' ? m : ' '));   // drop 012434, 1315, 2025 … keep 2026
  return s.replace(/\s+/g, ' ').trim();
}

// "job" -> "career", "jobs" -> "careers" in the main keyword (preserve leading case).
// Prohibited word on-keyword is rewritten rather than deleted.
export function normalizeMainKeyword(kw) {
  const cap = (m, word) => (m[0] === m[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word);
  return (kw || '')
    .replace(/\bjobs\b/gi, (m) => cap(m, 'careers'))
    .replace(/\bjob\b/gi, (m) => cap(m, 'career'));
}

export function classifyCategory(keyword) {
  const k = (keyword || '').toLowerCase();
  if (word('lawyer').test(k)) return 'none';        // lawyer override (incl. "housing lawyers")
  if (anyWord(k, HOUSING_TERMS)) return 'housing';  // housing words first -> handles grants/loan exceptions
  if (anyWord(k, CREDIT_TERMS) || anyLead(k, CREDIT_LEAD)) return 'credit';
  if (anyWord(k, EMPLOYMENT_TERMS) || anyLead(k, EMPLOYMENT_LEAD)) return 'employment';
  return 'none';
}

export const CATEGORY_LABEL = { none: 'No special', credit: 'Credit', employment: 'Employment', housing: 'Housing' };
// Accepted name fragments (any one) for matching a buyer's preset to a category.
// Matched against the preset name with spaces/dashes removed, lowercased.
export const CATEGORY_PRESET_MATCH = {
  housing: ['housing', 'house'],
  credit: ['credit'],
  employment: ['employment', 'employ', 'job'],
  none: ['nospecial', 'none', 'nospecialcategory', 'regular'],
};

// ---- Compliance filter (auto-deleted main keywords) ----
// Exact prohibited list from the guide. "Strictly prohibited, no exceptions."
export const DISALLOWED_TERMS = [
  // urgency / scarcity / CTA pressure
  'now', 'right now', 'today', 'tomorrow', 'immediately', 'instant', 'quick', 'fast', 'only', 'only today',
  'action', 'action now', 'claim now', 'claim it', 'get yours', 'get now', 'dont miss', 'sign up', 'apply',
  'register inside', 'start training', 'limited', 'limited offers', 'close', 'near', 'near you', 'near me',
  'near your', 'near your area', 'in your area', 'in your city', 'in your place', 'in you area',
  // money / commerce
  'buy', 'buy now', 'sell', 'shop', 'deals', 'clearance', 'clearence', 'for sale', 'cash', 'money', 'paid',
  'price', 'pricing', 'cost', 'cheap', 'budget', 'low rent', 'no deposit', 'no down payment',
  // credit / finance pressure
  'debt', 'bad credit', 'low credit', 'funded', 'fully funded', 'funding', 'wage', 'wages', 'hours',
  // employment promo (NOTE: 'jobs'/'job' are NOT deleted — they're rewritten to careers)
  'roles', 'openings',
  // claims / superlatives / endorsement
  'free', 'guarantee', 'guaranteed', 'approved', 'best', 'most', 'top', 'greatest', 'perfect', 'amazing',
  'enhanced', 'future', 'government', 'covered',
  // NOTE: retailer/brand names (Costco, Amazon, Apple, etc.) are intentionally
  // NOT banned — those keywords are allowed to launch.
];
export function complianceBlock(keyword) {
  const k = (keyword || '').toLowerCase();
  for (const t of DISALLOWED_TERMS) {
    if (word(t).test(k)) return t;
  }
  return null;
}
