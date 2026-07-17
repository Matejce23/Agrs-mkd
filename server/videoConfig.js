// Video Expansion config — the "cheap trio" backbone (script → TTS → captions → 9:16 render), v1 ships
// ONLY template 1 (Ken Burns stock slideshow). Render provider is JSON2Video (cheaper than Creatomate);
// we build the movie JSON in code, so NO dashboard template is required — just an API key.
//
// Everything external is env-gated so the feature degrades gracefully (a missing key = a clear
// "not configured" error, never a crash) and nothing secret is hardcoded.
//
// Required env (put in .env / Render Secret Files — gitignored, NEVER committed):
//   JSON2VIDEO_API_KEY   — JSON2Video render API key (https://json2video.com, header x-api-key)
//   PEXELS_API_KEY       — Pexels stock-photo API key (Ken Burns footage)
//   GROQ_API_KEY         — already set; drives the gpt-oss script model + (default) TTS
// Optional env:
//   VIDEO_SCRIPT_MODEL   (default openai/gpt-oss-120b on Groq)
//   VIDEO_TTS_PROVIDER   (groq | openai, default groq) + VIDEO_TTS_MODEL / VIDEO_TTS_VOICE
//   VIDEO_TTS_API_KEY    (falls back to GROQ_API_KEY / OPENAI_API_KEY per provider)
//   VIDEO_MAX_PER_RUN    (hard cap on rendered videos per Expand click, default 25 — spend guard)
//   VIDEO_SCENES         (stock images per Ken Burns video, default 6)

export const JSON2VIDEO_API_KEY = process.env.JSON2VIDEO_API_KEY || '';
export const PEXELS_API_KEY = process.env.PEXELS_API_KEY || '';

export const SCRIPT_MODEL = process.env.VIDEO_SCRIPT_MODEL || 'openai/gpt-oss-120b';
export const SCRIPT_API_KEY = process.env.VISION_API_KEY || process.env.GROQ_API_KEY || '';
export const SCRIPT_URL = process.env.VISION_BASE_URL || 'https://api.groq.com/openai/v1/chat/completions';

export const TTS_PROVIDER = (process.env.VIDEO_TTS_PROVIDER || 'groq').toLowerCase();
// Groq retired playai-tts (Dec 2025) → Orpheus (canopylabs/orpheus-v1-english), voices: troy/hannah/austin/…
export const TTS_MODEL = process.env.VIDEO_TTS_MODEL || (TTS_PROVIDER === 'openai' ? 'gpt-4o-mini-tts' : 'canopylabs/orpheus-v1-english');
export const TTS_VOICE = process.env.VIDEO_TTS_VOICE || (TTS_PROVIDER === 'openai' ? 'alloy' : 'troy');
// Orpheus defaults to wav; OpenAI TTS does mp3. Output format + matching content type flow to the uploader.
export const TTS_FORMAT = (process.env.VIDEO_TTS_FORMAT || (TTS_PROVIDER === 'openai' ? 'mp3' : 'wav')).toLowerCase();
export const TTS_CONTENT_TYPE = TTS_FORMAT === 'wav' ? 'audio/wav' : (TTS_FORMAT === 'ogg' ? 'audio/ogg' : 'audio/mpeg');
export const TTS_API_KEY = process.env.VIDEO_TTS_API_KEY
  || (TTS_PROVIDER === 'openai' ? (process.env.OPENAI_API_KEY || '') : (process.env.GROQ_API_KEY || ''));
export const TTS_URL = TTS_PROVIDER === 'openai'
  ? 'https://api.openai.com/v1/audio/speech'
  : 'https://api.groq.com/openai/v1/audio/speech';

export const MAX_VIDEOS_PER_RUN = Math.max(1, Number(process.env.VIDEO_MAX_PER_RUN) || 25);
export const SCENES_PER_VIDEO = Math.max(3, Math.min(10, Number(process.env.VIDEO_SCENES) || 6));

// Render size/quality. Kept modest so the finished .mp4 fits Skalio's public /files upload (its endpoint
// runs on Vercel ≈4.5 MB body cap). 720×1280 9:16 at high quality is small (Ken Burns compresses well) and
// looks sharp on mobile. Bump via env if your uploads stay small; drop VIDEO_QUALITY to 'medium'/'low' if
// they 413. (There's also a fallback to the JSON2Video URL if the upload is rejected.)
export const VIDEO_WIDTH = Math.max(360, Number(process.env.VIDEO_WIDTH) || 720);
export const VIDEO_HEIGHT = Math.max(640, Number(process.env.VIDEO_HEIGHT) || 1280);
export const VIDEO_QUALITY = process.env.VIDEO_QUALITY || 'high';   // low | medium | high

// Caption look (CapCut-style by default). All env-overridable so the look can be tuned without a code change.
// SUB_STYLE: 'boxed-word' (box jumps word-by-word), 'boxed-line', or 'classic' (outlined). SUB_FONT: any
// Google Font name (Montserrat, Poppins, Anton, Bebas Neue…). SUB_BOX_COLOR: the highlight box color.
export const SUB_STYLE = process.env.VIDEO_SUB_STYLE || 'boxed-word';
export const SUB_FONT = process.env.VIDEO_SUB_FONT || 'Montserrat';
export const SUB_SIZE = Math.max(40, Number(process.env.VIDEO_SUB_SIZE) || 72);   // sized for 720-wide canvas
export const SUB_BOX_COLOR = process.env.VIDEO_SUB_BOX_COLOR || '#7C3AED';   // vivid purple highlight
export const SUB_WORD_COLOR = process.env.VIDEO_SUB_WORD_COLOR || '#FFFFFF';
export const SUB_LINE_COLOR = process.env.VIDEO_SUB_LINE_COLOR || '#FFFFFF';
export const SUB_POSITION = process.env.VIDEO_SUB_POSITION || 'bottom-center';
export const SUB_MAX_WORDS = Math.max(1, Number(process.env.VIDEO_SUB_MAX_WORDS) || 3);

// v1 template registry. Only Ken Burns is live; the others are documented placeholders so the UI + history
// already know their labels when we add them. Ken Burns is built as a movie JSON in code (no template id).
export const VIDEO_TEMPLATES = {
  'ken-burns': { key: 'ken-burns', label: 'Ken Burns (stock slideshow)', live: true },
  // Future (not selectable yet): 'kinetic-text', 'search-demo', 'ai-cinematic', 'avatar'.
};

export const LIVE_TEMPLATES = Object.values(VIDEO_TEMPLATES).filter((t) => t.live).map((t) => t.key);

// Is the whole pipeline runnable for this template? (script + TTS + stock + render keys present)
export function videoConfigured(key = 'ken-burns') {
  return !!SCRIPT_API_KEY && !!TTS_API_KEY && !!PEXELS_API_KEY && !!JSON2VIDEO_API_KEY && LIVE_TEMPLATES.includes(key);
}

// Human-readable list of what's missing (for a clear task-failure message / UI note).
export function missingVideoConfig(key = 'ken-burns') {
  const miss = [];
  if (!SCRIPT_API_KEY) miss.push('GROQ_API_KEY (script model)');
  if (!TTS_API_KEY) miss.push(`${TTS_PROVIDER.toUpperCase()} TTS key`);
  if (!PEXELS_API_KEY) miss.push('PEXELS_API_KEY');
  if (!JSON2VIDEO_API_KEY) miss.push('JSON2VIDEO_API_KEY');
  if (!LIVE_TEMPLATES.includes(key)) miss.push(`template ${key} (not live)`);
  return miss;
}
