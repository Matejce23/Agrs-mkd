// GLOBAL Prompt Library store — one shared file for ALL users (not per-user). Everyone
// reads and edits the same prompts/categories; saves are last-write-wins. Seeded once from
// promptSeeds.js on first init, then fully editable (seeds included).

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PROMPT_SEEDS, DEFAULT_PROMPT_CATEGORIES } from './promptSeeds.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const STATE_DIR = process.env.STATE_DIR || join(__dirname, '..', 'config', 'state');
const FILE = join(STATE_DIR, '_prompts.json');   // underscore = shared, not a username

function ensureDir() { if (!existsSync(STATE_DIR)) mkdirSync(STATE_DIR, { recursive: true }); }

function seed() {
  return {
    prompts: PROMPT_SEEDS.map((p) => ({ ...p })),
    categories: [...DEFAULT_PROMPT_CATEGORIES],
  };
}

function write(data) {
  ensureDir();
  writeFileSync(FILE, JSON.stringify(data, null, 2));
  return data;
}

export function getPromptStore() {
  ensureDir();
  if (!existsSync(FILE)) return write(seed());
  try {
    const s = JSON.parse(readFileSync(FILE, 'utf8'));
    const prompts = Array.isArray(s.prompts) ? s.prompts : [];
    // categories = stored list ∪ any category actually used by a prompt (so none go missing).
    const used = new Set(prompts.map((p) => p.category || 'General'));
    const stored = Array.isArray(s.categories) ? s.categories : [];
    const categories = [...new Set([...stored, ...used])].sort((a, b) => a.localeCompare(b));
    return { prompts, categories };
  } catch {
    return write(seed());
  }
}

export function savePromptStore(data) {
  const cur = getPromptStore();
  return write({
    prompts: Array.isArray(data.prompts) ? data.prompts : cur.prompts,
    categories: Array.isArray(data.categories) ? data.categories : cur.categories,
  });
}
