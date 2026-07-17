// Video Expansion render pipeline (v1 = Ken Burns). Shared backbone:
//   script (Groq gpt-oss, JSON) → TTS voiceover → keyword-matched Pexels stock → Creatomate 9:16 render.
// The rendered .mp4 is then hosted on Skalio's file-manager by the caller so a campaign creative can
// reference it. Everything external is env-gated (videoConfig.js) and fails with a clear message.
//
// Cost is tiny: gpt-oss script (pennies), TTS (≈free), Pexels (free), Creatomate (pennies/render).

import {
  JSON2VIDEO_API_KEY, PEXELS_API_KEY,
  SCRIPT_MODEL, SCRIPT_API_KEY, SCRIPT_URL,
  TTS_PROVIDER, TTS_MODEL, TTS_VOICE, TTS_API_KEY, TTS_URL, TTS_FORMAT, TTS_CONTENT_TYPE,
  SCENES_PER_VIDEO, videoConfigured, missingVideoConfig,
  SUB_STYLE, SUB_FONT, SUB_SIZE, SUB_BOX_COLOR, SUB_WORD_COLOR, SUB_LINE_COLOR, SUB_POSITION, SUB_MAX_WORDS,
  VIDEO_WIDTH, VIDEO_HEIGHT, VIDEO_QUALITY,
} from './videoConfig.js';

const VLOG = (...a) => { if (process.env.VIDEO_DEBUG !== 'off') console.log('[video]', ...a); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Compliance guardrail baked into the SCRIPT prompt (cheaper than post-filtering): the RSOC banned-words
// policy applies to spoken + on-screen text too. Kept short; the image pipeline has the full list.
const SCRIPT_SYSTEM = `You write SHORT (~20-30 second, ~55-75 word) voiceover scripts for Facebook/Instagram 9:16 videos that drive RSOC search-arbitrage traffic to an informational article.

ON-TOPIC (critical): the ENTIRE script — voiceover, captions AND scene queries — must be specifically about the campaign's exact angle. When an ARTICLE HEADLINE is provided, that headline IS the angle — sell THAT specific story (e.g. "unsold hot tubs" → the script is about unsold/overstock hot tubs, not hot tubs in general). Never drift into generic "searching online", "browsing the web", laptops, or Google — those are off-topic and wrong.

STYLE (match this closely): punchy, vivid, benefit-driven — a scroll-stopping short-video hook, NOT a dry explainer. Open with a bold reframe or contrast, then build momentum, then a soft CTA. Short evocative sentences. Convey that it's a trend people are moving toward. Example of the exact tone/length wanted:
"It's not just a walker — it's a revolution in senior mobility. Across America, seniors are choosing a device that's sleek, quiet, and built for effortless movement. It's transforming how people walk, and it's gaining attention. Learn more in the article."
Mirror that structure and energy for THIS campaign's angle. End with a soft CTA such as "Learn more in the article." Keep it ~55-70 words.

HARD COMPLIANCE — the following words/phrases are STRICTLY PROHIBITED in the voiceover, captions AND scene queries, no matter the context, in no shape or form, no exceptions:
funded, fully funded, instant, pricing, approved, now, right now, government, covered, buy, sell, shop, deals, cash, money, free, paid, budget, cheap, today, near you, near your area, in your city, in your area, in your place, bad credit, low credit, guarantee, immediately, action now, action, future, funding, best, most, top, greatest, perfect, amazing, claim now, only today, close, near, no deposit, no down payment, limited offers, get yours, register inside, claim it, dont miss, start training, apply, get now, sign up, buy now, debt, jobs, job, wages, wage, hours, openings, for sale, quick, fast, only, limited, enhanced, guaranteed, tomorrow, near me, near your, deals, clearance, immediately, price, cost, Amazon, Apple, Google, Microsoft, Macy's, Gucci, Rolex, low rent.
Also avoid any medical/financial CLAIMS or promises, urgency, superlatives, or "you qualify". Keep it neutral, informational and factual.

LANGUAGE: write everything in the requested campaign language.

OUTPUT: reply with ONLY a JSON object:
{"voiceover":"the full narration as one paragraph","captions":["short on-screen caption 1","caption 2","caption 3","caption 4"],"sceneQueries":["stock footage search 1","search 2","search 3","search 4","search 5","search 6"]}
- captions: 3-5 punchy lines that mirror the narration beats (each < 8 words).
- sceneQueries: literal, SAFE, on-topic stock-photo search phrases in ENGLISH (Pexels searches best in English), one per scene, concrete nouns/scenes — no brands, no text-in-image.`;

// Compliance blocklist — these words/phrases must NOT appear in the voiceover, captions OR scene queries
// (Facebook + Google AFS policy). Strict, whole-word. Brand names here also keep off-topic brand images
// (e.g. a Google search screenshot) out of the stock results.
const BANNED_PHRASES = [
  'fully funded', 'funded', 'funding', 'instant', 'pricing', 'approved', 'right now', 'now', 'government', 'covered',
  'buy now', 'buy', 'sell', 'shop', 'deals', 'deal', 'cash', 'money', 'free', 'paid', 'budget', 'cheap', 'today',
  'near you', 'near your area', 'near your', 'near me', 'in your city', 'in your area', 'in your place', 'bad credit',
  'low credit', 'guaranteed', 'guarantee', 'immediately', 'action now', 'action', 'future', 'best', 'most', 'top',
  'greatest', 'perfect', 'amazing', 'claim now', 'claim it', 'only today', 'close', 'near', 'no deposit',
  'no down payment', 'limited offers', 'limited', 'get yours', 'get now', 'register inside', "don't miss", 'dont miss',
  'start training', 'apply', 'sign up', 'debt', 'jobs', 'job', 'wages', 'wage', 'hours', 'openings', 'for sale',
  'quick', 'fast', 'only', 'enhanced', 'tomorrow', 'clearance', 'clearence', 'price', 'cost', 'amazon', 'apple',
  'google', 'microsoft', "macy's", 'gucci', 'rolex', 'low rent',
  'discount', 'discounts', 'sale', 'sales', 'bargain', 'promo',   // extra sales-pitch words
];
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const BANNED_RE = new RegExp('\\b(' + [...BANNED_PHRASES].sort((a, b) => b.length - a.length).map(reEsc).join('|') + ')\\b', 'gi');
const findBanned = (text) => { const s = new Set(); for (const m of String(text || '').matchAll(BANNED_RE)) s.add(m[0].toLowerCase()); return [...s]; };
const scrubBanned = (text) => String(text || '').replace(BANNED_RE, '').replace(/\s{2,}/g, ' ').replace(/\s+([.,!?;:])/g, '$1').replace(/^[\s,;.-]+/, '').trim();

// One model call → parsed { voiceover, captions[], sceneQueries[] }.
async function callScriptModel(userContent, mainKeyword) {
  const reasoning = /gpt-oss|o1|o3|o4|deepseek-r/i.test(SCRIPT_MODEL);
  const body = {
    model: SCRIPT_MODEL, temperature: 0.7, max_tokens: reasoning ? 2048 : 700,
    messages: [{ role: 'system', content: SCRIPT_SYSTEM }, { role: 'user', content: userContent }],
    response_format: { type: 'json_object' },
  };
  if (reasoning) body.reasoning_effort = 'low';
  for (let attempt = 0; attempt <= 2; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(SCRIPT_URL, { method: 'POST', signal: ctrl.signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${SCRIPT_API_KEY}` }, body: JSON.stringify(body) });
      clearTimeout(t);
      if ((res.status === 429 || res.status >= 500) && attempt < 2) { await sleep(1500 * (attempt + 1)); continue; }
      if (!res.ok) { const e = new Error(`script ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`); e.status = res.status; throw e; }
      const data = await res.json();
      const parsed = JSON.parse(data.choices?.[0]?.message?.content || '{}');
      const script = {
        voiceover: String(parsed.voiceover || '').trim(),
        captions: (Array.isArray(parsed.captions) ? parsed.captions : []).map((s) => String(s).trim()).filter(Boolean).slice(0, 6),
        sceneQueries: (Array.isArray(parsed.sceneQueries) ? parsed.sceneQueries : []).map((s) => String(s).trim()).filter(Boolean).slice(0, SCENES_PER_VIDEO),
      };
      if (!script.voiceover) { const e = new Error('script model returned no voiceover'); e.status = 502; throw e; }
      if (!script.sceneQueries.length) script.sceneQueries = [String(mainKeyword || '').trim() || 'lifestyle'];
      return script;
    } catch (e) { clearTimeout(t); if (attempt === 2) throw e; await sleep(1500 * (attempt + 1)); }
  }
  throw new Error('script unreachable');
}

// 1) SCRIPT — regenerates up to 3× if any banned word slips through, then scrubs as a last resort.
export async function generateScript({ mainKeyword, articleTitle, prompt, language = 'English' } = {}) {
  if (!SCRIPT_API_KEY) { const e = new Error('script model not configured (GROQ_API_KEY)'); e.status = 400; throw e; }
  VLOG(`script gen: article="${articleTitle || ''}" kw="${mainKeyword || ''}" lang="${language}" brief="${prompt || ''}"`);
  const baseUser = [
    articleTitle ? `Campaign article headline (THIS is the exact angle — the video must sell this specific angle): "${articleTitle}"` : '',
    `Campaign main keyword / topic: ${mainKeyword}`,
    `Campaign language: ${language}`,
    prompt ? `Extra creator brief: ${prompt}` : '',
    '', 'Return the JSON object only.',
  ].filter(Boolean).join('\n');

  let last = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const feedback = last ? `\n\nYour previous version used these PROHIBITED words: ${last.bad.join(', ')}. Rewrite the ENTIRE script (voiceover, captions AND sceneQueries) so NONE of those appear — keep the same angle and energy, just choose compliant wording.` : '';
    const script = await callScriptModel(baseUser + feedback, mainKeyword);
    const bad = findBanned([script.voiceover, ...script.captions, ...script.sceneQueries].join('  \n  '));
    if (!bad.length) { VLOG(`script clean (attempt ${attempt + 1}): ${script.voiceover.length} chars, ${script.captions.length} captions, ${script.sceneQueries.length} scenes`); return script; }
    VLOG(`script attempt ${attempt + 1} banned=[${bad.join(', ')}] — regenerating`);
    last = { script, bad };
  }
  // Still not clean → scrub the offending words out (voiceover reads slightly terse but is compliant).
  VLOG(`script still had banned words after 3 tries [${last.bad.join(', ')}] — scrubbing`);
  return {
    voiceover: scrubBanned(last.script.voiceover),
    captions: last.script.captions.map(scrubBanned).filter(Boolean),
    sceneQueries: last.script.sceneQueries.map(scrubBanned).filter(Boolean).length ? last.script.sceneQueries.map(scrubBanned).filter(Boolean) : [String(mainKeyword || '').trim() || 'lifestyle'],
  };
}

// 2) TTS — OpenAI-compatible /audio/speech (works for both Groq playai-tts and OpenAI tts). Returns an mp3 Buffer.
export async function synthesizeVoiceover(text, { voice } = {}) {
  if (!TTS_API_KEY) { const e = new Error(`TTS not configured (${TTS_PROVIDER} key)`); e.status = 400; throw e; }
  const body = { model: TTS_MODEL, voice: voice || TTS_VOICE, input: String(text || '').slice(0, 4000), response_format: TTS_FORMAT };
  for (let attempt = 0; attempt <= 2; attempt++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch(TTS_URL, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TTS_API_KEY}` },
        body: JSON.stringify(body),
      });
      clearTimeout(t);
      if ((res.status === 429 || res.status >= 500) && attempt < 2) { await sleep(2000 * (attempt + 1)); continue; }
      if (!res.ok) { const e = new Error(`tts ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`); e.status = res.status; throw e; }
      const buf = Buffer.from(await res.arrayBuffer());
      VLOG(`tts ok: ${buf.length} bytes (${TTS_PROVIDER}/${TTS_MODEL}, ${TTS_FORMAT})`);
      return buf;
    } catch (e) { clearTimeout(t); if (attempt === 2) throw e; await sleep(2000 * (attempt + 1)); }
  }
  throw new Error('tts unreachable');
}

// 3) STOCK — Pexels portrait photos, one per scene query. Falls back to the main keyword. Returns image URLs.
export async function fetchStock(queries, count = SCENES_PER_VIDEO) {
  if (!PEXELS_API_KEY) { const e = new Error('Pexels not configured (PEXELS_API_KEY)'); e.status = 400; throw e; }
  const qs = (Array.isArray(queries) && queries.length ? queries : ['lifestyle']).slice(0, count);
  const urls = [];
  const seen = new Set();
  for (const q of qs) {
    if (urls.length >= count) break;
    try {
      const u = `https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&per_page=3&orientation=portrait`;
      const res = await fetch(u, { headers: { authorization: PEXELS_API_KEY } });
      if (!res.ok) { VLOG(`pexels ${res.status} for "${q}"`); continue; }
      const data = await res.json();
      for (const p of (data.photos || [])) {
        const src = p?.src?.large2x || p?.src?.large || p?.src?.original;
        if (src && !seen.has(src)) { seen.add(src); urls.push(src); break; }
      }
    } catch (e) { VLOG(`pexels fail "${q}": ${e.message}`); }
  }
  // Top up from the first query if some scenes came back empty, so the template always has enough images.
  if (urls.length < count && qs[0]) {
    try {
      const res = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(qs[0])}&per_page=${count}&orientation=portrait`, { headers: { authorization: PEXELS_API_KEY } });
      if (res.ok) { const data = await res.json(); for (const p of (data.photos || [])) { const src = p?.src?.large2x || p?.src?.large; if (src && !seen.has(src)) { seen.add(src); urls.push(src); if (urls.length >= count) break; } } }
    } catch { /* best effort */ }
  }
  VLOG(`stock ok: ${urls.length}/${count} images`);
  if (!urls.length) { const e = new Error('no stock footage found'); e.status = 502; throw e; }
  return urls;
}

// 4) RENDER — JSON2Video. We BUILD the 9:16 Ken Burns movie JSON in code (no dashboard template needed):
// one scene per stock image with an alternating zoom-in/zoom-out pan, the voiceover as a movie-wide audio
// track, and an auto-transcribed burned-in subtitles element (synced to the VO). Then poll until done.
export async function renderJson2Video({ voiceoverUrl, images = [], language = 'English', estSeconds = 24 } = {}) {
  if (!JSON2VIDEO_API_KEY) { const e = new Error('JSON2Video not configured (JSON2VIDEO_API_KEY)'); e.status = 400; throw e; }
  if (!images.length) { const e = new Error('no images to render'); e.status = 400; throw e; }
  const langCode = (String(language).includes(' - ') ? String(language).split(' - ')[1] : 'en').toLowerCase();
  const perScene = Math.max(2.5, Math.min(6, Number(estSeconds) / images.length || 4));

  const movie = {
    resolution: 'custom', width: VIDEO_WIDTH, height: VIDEO_HEIGHT, quality: VIDEO_QUALITY,
    scenes: images.map((src, i) => ({
      duration: perScene,
      // resize:cover fills the whole 9:16 canvas (no letterbox bars); zoom = Ken Burns pan.
      elements: [{ type: 'image', src, duration: perScene, resize: 'cover', zoom: i % 2 === 0 ? 3 : -3 }],
    })),
    elements: [
      { type: 'audio', src: voiceoverUrl },
      // Auto-transcribed captions: BIG, ALL-CAPS, trendy CapCut look — a coloured box that jumps word-by-word
      // (boxed-word) in a modern Google Font, lower-third. All values env-overridable (VIDEO_SUB_*).
      { type: 'subtitles', language: langCode, settings: {
        style: SUB_STYLE, position: SUB_POSITION, 'all-caps': true, 'font-family': SUB_FONT, 'font-size': SUB_SIZE,
        'word-color': SUB_WORD_COLOR, 'line-color': SUB_LINE_COLOR, 'box-color': SUB_BOX_COLOR,
        'shadow-color': '#000000', 'outline-color': '#000000', 'outline-width': 4, 'max-words-per-line': SUB_MAX_WORDS,
      } },
    ],
  };

  const start = await fetch('https://api.json2video.com/v2/movies', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': JSON2VIDEO_API_KEY },
    body: JSON.stringify(movie),
  });
  if (!start.ok) { const e = new Error(`json2video start ${start.status}: ${(await start.text().catch(() => '')).slice(0, 200)}`); e.status = start.status; throw e; }
  const started = await start.json();
  const projectId = started.project || started.id || started?.movie?.project;
  if (!projectId) { const e = new Error(`json2video returned no project id: ${JSON.stringify(started).slice(0, 200)}`); e.status = 502; throw e; }
  VLOG(`json2video project ${projectId} queued`);

  // Poll GET /v2/movies?project=<id> — Ken Burns renders are quick; cap at ~4 min.
  for (let i = 0; i < 60; i++) {
    await sleep(4000);
    const res = await fetch(`https://api.json2video.com/v2/movies?project=${encodeURIComponent(projectId)}`, { headers: { 'x-api-key': JSON2VIDEO_API_KEY } });
    if (!res.ok) { VLOG(`poll ${res.status} (${projectId})`); continue; }
    const r = await res.json();
    const m = r.movie || r;
    if ((m.status === 'done' || m.status === 'ready') && m.url) { VLOG(`render ok ${projectId} after ~${(i + 1) * 4}s`); return m.url; }
    if (m.status === 'error' || m.status === 'failed') { const e = new Error(`json2video render failed: ${m.message || m.error || 'unknown'}`); e.status = 502; throw e; }
  }
  const e = new Error('json2video render timed out'); e.status = 504; throw e;
}

// Host the throwaway voiceover on a TEMPORARY public host (litterbox / catbox) — it returns a TRUE
// direct-file URL (e.g. https://litter.catbox.moe/xxxx.wav) that JSON2Video can download and analyze,
// and it auto-expires in 1h, so it never clutters Skalio's file-manager. (tmpfiles.org's /dl links did
// not serve a clean raw file to JSON2Video, causing "Error analyzing file after download".)
async function hostTempAudio(buffer, filename, contentType) {
  const form = new FormData();
  form.append('reqtype', 'fileupload');
  form.append('time', '1h');
  form.append('fileToUpload', new Blob([buffer], { type: contentType }), filename);
  const res = await fetch('https://litterbox.catbox.moe/resources/internals/api.php', { method: 'POST', body: form });
  if (!res.ok) throw new Error(`litterbox ${res.status}`);
  const url = (await res.text()).trim();
  if (!/^https?:\/\/\S+$/.test(url)) throw new Error(`litterbox bad response: ${url.slice(0, 120)}`);
  return url;
}

/**
 * Full pipeline for ONE video. Returns { fileUrl, script } — fileUrl is a ready-to-use video creative URL.
 */
export async function renderVideoForTask(client, { mainKeyword, articleTitle, prompt, language = 'English', templateKey = 'ken-burns', vertical = 'general' } = {}) {
  if (!videoConfigured(templateKey)) { const e = new Error(`Video not configured — missing: ${missingVideoConfig(templateKey).join(', ')}`); e.status = 400; throw e; }
  const langCode = (String(language).includes(' - ') ? String(language).split(' - ')[1] : 'en').toLowerCase();
  const slug = String(mainKeyword || 'video').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40);

  const script = await generateScript({ mainKeyword, articleTitle, prompt, language });

  // Voiceover → host it so the renderer can fetch it. Prefer the temporary host (keeps the file-manager
  // clean); fall back to a Skalio upload only if the temp host is unreachable.
  const voBuf = await synthesizeVoiceover(script.voiceover, {});
  let voUrl;
  try {
    voUrl = await hostTempAudio(voBuf, `vo-${slug}.${TTS_FORMAT}`, TTS_CONTENT_TYPE);
    VLOG(`voiceover hosted (temp): ${voUrl}`);
  } catch (e) {
    const vo = await client.uploadFileFromBuffer({ buffer: voBuf, filename: `vo-${slug}-${Date.now()}.${TTS_FORMAT}`, contentType: TTS_CONTENT_TYPE, vertical, language: langCode });
    voUrl = vo.URL;
    VLOG(`temp audio host failed (${e.message}) — used Skalio upload: ${voUrl}`);
  }

  const images = await fetchStock(script.sceneQueries, SCENES_PER_VIDEO);
  // Estimate VO length (~150 wpm) so scene durations roughly span the voiceover.
  const estSeconds = Math.max(12, Math.min(45, (String(script.voiceover).split(/\s+/).filter(Boolean).length / 150) * 60));
  const renderUrl = await renderJson2Video({ voiceoverUrl: voUrl, images, language, estSeconds });

  // Host the finished .mp4 on Skalio's file-manager (Skalio's async pipeline wants a file-manager file for
  // video ads). The render is kept small (720p) so it fits the public /files upload cap. If the upload is
  // still rejected (e.g. too large), fall back to the JSON2Video URL directly.
  try {
    const file = await client.uploadFileFromUrl({ url: renderUrl, filename: `vid-${slug}-${Date.now()}.mp4`, contentType: 'video/mp4', vertical, language: langCode });
    VLOG(`video hosted (skalio file-manager): ${file.URL}`);
    return { fileUrl: file.URL, script };
  } catch (e) {
    VLOG(`Skalio video upload failed (${e?.status} ${e?.message}) — falling back to JSON2Video direct URL`);
    return { fileUrl: renderUrl, script };
  }
}
