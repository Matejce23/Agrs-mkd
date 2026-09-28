// Prompt Library -> REFERENCE creatives. Instead of generating from a prompt's text (unreliable), each
// chosen prompt's PREVIEW IMAGE is sent as the AI reference image — the same path as competitor-image
// references — with default instructions to keep its design and swap in our headline / intro / CTA.
//
// Skalio needs the reference on its file manager, so each preview is uploaded ONCE and its file-manager
// URL is kept forever in the prompt store (refHosted, keyed by a hash of the image source). Later
// launches reuse it — no re-upload per campaign.

import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { getPromptStore, getHostedRef, setHostedRef } from './promptStore.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIRS = [join(__dirname, '..', 'client', 'dist'), join(__dirname, '..', 'client', 'public')];
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };

const keyOf = (src) => createHash('sha1').update(String(src)).digest('hex');

// Bytes of a prompt image: a data URL (user upload) or a /prompts/... file shipped with the client.
function loadImage(src) {
  const s = String(src || '');
  const m = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(s);
  if (m) return { buffer: Buffer.from(m[2], 'base64'), contentType: m[1], filename: `prompt-ref${Object.keys(MIME).find((e) => MIME[e] === m[1]) || '.jpg'}` };
  if (/^\/prompts\/[\w/.-]+$/.test(s) && !s.includes('..')) {
    for (const dir of PUBLIC_DIRS) {
      const p = join(dir, s);
      if (existsSync(p)) return { buffer: readFileSync(p), contentType: MIME[extname(p).toLowerCase()] || 'image/jpeg', filename: s.split('/').pop() };
    }
  }
  return null;
}

const inflight = new Map();   // key -> Promise<url>, so parallel launches upload a given image once

async function hostedUrlFor(client, src, { language = 'en' } = {}) {
  const key = keyOf(src);
  const cached = getHostedRef(key);
  if (cached) return cached;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const img = loadImage(src);
    if (!img) throw new Error('preview image not found on the server');
    const up = await client.uploadFileFromBuffer({ ...img, vertical: 'general', language });
    if (!up?.URL) throw new Error('file manager returned no URL');
    setHostedRef(key, up.URL);
    return up.URL;
  })();
  inflight.set(key, p);
  try { return await p; } finally { inflight.delete(key); }
}

/**
 * Resolve chosen prompt ids -> [{ id, name, url }] (file-manager URLs of each prompt's first preview).
 * Prompts that can't be resolved are reported in `failed` instead of aborting the whole launch.
 */
export async function resolvePromptRefs(client, ids, opts = {}) {
  const want = [...new Set((Array.isArray(ids) ? ids : []).map(String))].slice(0, 10);
  const byId = new Map(getPromptStore().prompts.map((p) => [String(p.id), p]));
  const refs = []; const failed = [];
  for (const id of want) {
    const p = byId.get(id);
    const src = p && (p.images || []).find(Boolean);
    if (!p) { failed.push({ id, name: '', error: 'prompt no longer exists' }); continue; }
    if (!src) { failed.push({ id, name: p.name || '', error: 'prompt has no preview image' }); continue; }
    try { refs.push({ id, name: p.name || '', url: await hostedUrlFor(client, src, opts) }); }
    catch (e) { failed.push({ id, name: p.name || '', error: e.message }); }
  }
  return { refs, failed };
}
