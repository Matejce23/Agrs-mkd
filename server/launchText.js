// Manual primary-text + headline generator. The user always uses manual text
// (AI text templates are unreliable for compliance). Headline is a 1:1 copy of
// the primary text. Structures + rules come from the "bot ai" guide.
//
//   Special categories (Housing/Credit/Employment) MUST use Structure 1 or 2.
//   No-Special may use any structure (randomised).

const tails = {
  s1: ['Learn More', 'Info Guide', 'Informational Guide'],   // Read More About …
  s2: ['Read More', 'Info Guide', 'Informational Guide'],     // Learn More About …
  s3: ['Read More', 'Learn More', 'Informational Guide'],     // Discover More About …
  s4: ['Read More', 'Info Guide', 'Informational Guide'],     // A Guide About …
};

function variants(keyword) {
  const k = keyword;
  const out = [];
  for (const t of tails.s1) out.push({ s: 1, text: `Read More About ${k} - ${t}` });
  for (const t of tails.s2) out.push({ s: 2, text: `Learn More About ${k} - ${t}` });
  for (const t of tails.s3) out.push({ s: 3, text: `Discover More About ${k} - ${t}` });
  for (const t of tails.s4) out.push({ s: 4, text: `A Guide About ${k} - ${t}` });
  out.push({ s: 5, text: `${k} - Informational Guide` });
  return out;
}

const SPECIAL = new Set(['housing', 'credit', 'employment']);

/**
 * @param {string} keyword   main keyword (cased as it should appear)
 * @param {string} category  'housing'|'credit'|'employment'|'none'
 * @param {Function} rng      0..1 random source (injectable for tests)
 * @returns {{primaryText:string, headline:string, structure:number}}
 */
export function buildAdText(keyword, category = 'none', rng = Math.random) {
  const all = variants((keyword || '').trim());
  const pool = SPECIAL.has(category) ? all.filter((v) => v.s === 1 || v.s === 2) : all;
  const pick = pool[Math.floor(rng() * pool.length) % pool.length];
  return { primaryText: pick.text, headline: pick.text, structure: pick.s };
}
