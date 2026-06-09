// Manual-article matching for AI Launch.
// Picks the article whose mainKeyword most closely matches the campaign keyword,
// falling back to the API's top (relevance-ordered) result, else null.

const STOP = new Set(['the', 'a', 'an', 'to', 'of', 'for', 'and', 'in', 'on', 'with', 'your', 'you', 'is', 'as', 'en']);

// tokenize -> lowercase alphanumeric words, drop stopwords + 1-char noise.
export function tokens(s) {
  return (s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((w) => w && w.length > 1 && !STOP.has(w));
}

// Coverage of the campaign keyword by an article keyword (0..1): how many of the
// campaign's words appear in the article's keyword. Junk hash tokens in the
// article keyword simply don't match, so they don't help or hurt.
export function score(campaignKw, articleKw) {
  const a = tokens(campaignKw);
  if (!a.length) return 0;
  const b = new Set(tokens(articleKw));
  let hit = 0;
  for (const w of a) if (b.has(w)) hit++;
  return hit / a.length;
}

// From a list of {articleId, headline, mainKeyword, feed}, choose the best match.
// Highest coverage wins; ties break toward the shorter (closer) article keyword.
// If nothing overlaps, fall back to the first result (API relevance order).
export function pickBestArticle(campaignKw, articles) {
  if (!articles || !articles.length) return null;
  let best = null;
  let bestScore = 0;
  let bestLen = Infinity;
  for (const art of articles) {
    const s = score(campaignKw, art.mainKeyword || art.headline);
    const len = tokens(art.mainKeyword || art.headline).length;
    if (s > bestScore || (s === bestScore && s > 0 && len < bestLen)) {
      best = art; bestScore = s; bestLen = len;
    }
  }
  if (best && bestScore > 0) return best;
  return articles[0];   // relevance fallback
}

// "English - en" -> { searchLang: "English", shortLang: "en" }. Also accepts
// bare codes ("EN") by mapping a few common ones.
const LANG_NAME = { en: 'English', es: 'Spanish', de: 'German', fr: 'French', it: 'Italian', pt: 'Portuguese' };
export function languageParts(language) {
  const raw = (language || 'English - en').trim();
  if (raw.includes(' - ')) {
    const [name, code] = raw.split(' - ');
    return { searchLang: name.trim(), shortLang: code.trim().toLowerCase() };
  }
  const short = raw.toLowerCase();
  return { searchLang: LANG_NAME[short] || (raw[0].toUpperCase() + raw.slice(1).toLowerCase()), shortLang: short };
}
