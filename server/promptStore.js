// GLOBAL Prompt Library store — one shared file for ALL users (not per-user). Everyone
// reads and edits the same prompts/categories; saves are last-write-wins. Seeded once from
// promptSeeds.js on first init, then fully editable (seeds included).
//
// ONE-TIME LIBRARY IMPORT: if server/prompt-library.json exists (an export of the RSOC prompt_library
// table: { prompts:[{ id, name, category, note, prompt, previews:[file] }] }), its prompts are merged in
// ONCE — appended after everything already in the library (oldest-first display puts them below),
// duplicates skipped (same prompt text or same name). Preview files are expected in
// client/public/prompts/library/ and served at /prompts/library/<file>. The store records the import
// so it never runs twice (deleting an imported prompt keeps it deleted).

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PROMPT_SEEDS, DEFAULT_PROMPT_CATEGORIES } from './promptSeeds.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATE_DIR = process.env.STATE_DIR || join(__dirname, '..', 'config', 'state');
const FILE = join(STATE_DIR, '_prompts.json');   // underscore = shared, not a username
const IMPORT_FILE = process.env.PROMPT_IMPORT_FILE || join(__dirname, 'prompt-library.json');
const IMPORT_KEY = 'rsoc_prompt_library_v1';
const IMAGE_DIRS = [
  join(__dirname, '..', 'client', 'dist', 'prompts', 'library'),
  join(__dirname, '..', 'client', 'public', 'prompts', 'library'),
];

function ensureDir() { if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true }); }

function seed() {
  return {
    prompts: PROMPT_SEEDS.map((p) => ({ ...p })),
    categories: [...DEFAULT_PROMPT_CATEGORIES],
    imports: [],
    refHosted: {},
  };
}

function write(data) {
  ensureDir();
  writeFileSync(FILE, JSON.stringify(data, null, 2));
  return data;
}

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const imageExists = (file) => IMAGE_DIRS.some((d) => existsSync(join(d, file)));

// Merge the exported library into `store` (pure — returns the new store, or null if nothing to do).
export function mergeLibraryExport(store, exported, { hasImage = imageExists, now = Date.now() } = {}) {
  const rows = Array.isArray(exported?.prompts) ? exported.prompts.slice() : [];
  if (!rows.length) return null;
  rows.sort((a, b) => (Number(a.id) || 0) - (Number(b.id) || 0));   // their oldest first
  const texts = new Set(store.prompts.map((p) => norm(p.text)));
  const names = new Set(store.prompts.map((p) => norm(p.name)).filter(Boolean));
  const added = [];
  let skipped = 0;
  rows.forEach((r) => {
    const text = String(r.prompt || r.text || '').trim();
    const name = String(r.name || '').trim();
    if (!text) { skipped++; return; }
    if (texts.has(norm(text)) || (name && names.has(norm(name)))) { skipped++; return; }   // duplicate
    texts.add(norm(text)); if (name) names.add(norm(name));
    const images = (Array.isArray(r.previews) ? r.previews : [])
      .filter((f) => typeof f === 'string' && /^[\w.-]+$/.test(f) && hasImage(f))
      .slice(0, 2)
      .map((f) => `/prompts/library/${f}`);
    added.push({
      id: `lib-${r.id}`,
      name,
      category: String(r.category || 'General').trim() || 'General',
      tag: String(r.note || '').trim(),
      text,
      images,
      // after everything already in the library, in their original order
      createdAt: new Date(now + added.length).toISOString(),
    });
  });
  const categories = [...new Set([...store.categories, ...added.map((p) => p.category)])].sort((a, b) => a.localeCompare(b));
  return { store: { ...store, prompts: [...store.prompts, ...added], categories }, added: added.length, skipped };
}

function maybeImport(store) {
  if ((store.imports || []).includes(IMPORT_KEY) || !existsSync(IMPORT_FILE)) return store;
  let exported;
  try { exported = JSON.parse(readFileSync(IMPORT_FILE, 'utf8')); }
  catch (e) { console.warn(`[prompts] import file unreadable: ${e.message}`); return store; }
  const res = mergeLibraryExport(store, exported);
  // Preview images not deployed yet → wait (don't burn the one-time import on image-less cards).
  if (res && res.added && !res.store.prompts.some((p) => String(p.id).startsWith('lib-') && p.images.length)) {
    console.warn('[prompts] library import waiting: no preview images found in client/public/prompts/library/');
    return store;
  }
  const next = res ? res.store : store;
  console.log(`[prompts] library import: ${res ? res.added : 0} added, ${res ? res.skipped : 0} duplicates/empty skipped`);
  return write({ ...next, imports: [...(store.imports || []), IMPORT_KEY] });
}

export function getPromptStore() {
  ensureDir();
  if (!existsSync(FILE)) return maybeImport(write(seed()));
  try {
    const s = JSON.parse(readFileSync(FILE, 'utf8'));
    const prompts = Array.isArray(s.prompts) ? s.prompts : [];
    // categories = stored list ∪ any category actually used by a prompt (so none go missing).
    const used = new Set(prompts.map((p) => p.category || 'General'));
    const stored = Array.isArray(s.categories) ? s.categories : [];
    const categories = [...new Set([...stored, ...used])].sort((a, b) => a.localeCompare(b));
    const imports = Array.isArray(s.imports) ? s.imports : [];
    const refHosted = (s.refHosted && typeof s.refHosted === 'object') ? s.refHosted : {};
    return maybeImport({ prompts, categories, imports, refHosted });
  } catch {
    return maybeImport(write(seed()));
  }
}

export function savePromptStore(data) {
  const cur = getPromptStore();
  return write({
    prompts: Array.isArray(data.prompts) ? data.prompts : cur.prompts,
    categories: Array.isArray(data.categories) ? data.categories : cur.categories,
    imports: cur.imports || [],
    refHosted: cur.refHosted || {},
  });
}

// Prompt preview image -> its Skalio file-manager URL, uploaded ONCE and kept forever (keyed by a hash
// of the image source), so launches reference it directly instead of re-uploading every time.
export function getHostedRef(key) { return (getPromptStore().refHosted || {})[key] || ''; }
export function setHostedRef(key, url) {
  const cur = getPromptStore();
  write({ ...cur, refHosted: { ...(cur.refHosted || {}), [key]: url } });
}
