// User store for Phase 1: reads config/users.json (gitignored).
// Each user maps a website login to a buyer's Skalio token + ad accounts.
// Phase 2 swaps this for Postgres (same getUser/verify interface).

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
// USERS_FILE lets Render point at a Secret File / persistent-disk copy.
const USERS_PATH = process.env.USERS_FILE || join(__dirname, '..', 'config', 'users.json');

let cache = null;
function load() {
  if (cache) return cache;
  if (!existsSync(USERS_PATH)) {
    console.warn('[store] config/users.json not found — copy config/users.example.json and fill it in.');
    cache = [];
    return cache;
  }
  cache = JSON.parse(readFileSync(USERS_PATH, 'utf8'));
  return cache;
}

export function verifyCredentials(username, password) {
  const u = load().find((x) => x.username === username);
  if (!u || u.password !== password) return null;
  return publicUser(u);
}

export function getUserByUsername(username) {
  const u = load().find((x) => x.username === username);
  return u ? fullUser(u) : null;
}

export function listUsers() {
  return load().map((u) => u.username);
}

// All valid public (skl_live_) tokens across buyers + env — the shared read pool. Ad Spy and article
// search are the same data for every buyer here, so preview READS can borrow idle tokens' budget.
// Deduped; only used for shared reads (never for launches or per-buyer reads like performance).
// All valid OLD-API tokens (skalioToken JWTs) across users — the ARTICLE-search pool. All buyers share
// the same article library, so article reads spread across these tokens for ~3× throughput (each token
// is a separate serial lane on the Old API). Deduped. Used ONLY for article search.
export function getOldApiTokenPool() {
  const out = new Set();
  for (const u of load()) {
    const t = u.skalioToken;
    if (t && !t.startsWith('PASTE_') && String(t).split('.').length === 3) out.add(t);   // looks like a JWT
  }
  return [...out];
}

// Token -> owner mapping for the admin live-monitor (server-side only; tokens masked before display).
// One entry per (token, kind) across all users. kind: 'public' (skl_live_) | 'old' (JWT).
export function getTokenOwners() {
  const out = [];
  for (const u of load()) {
    const name = u.displayName || u.username;
    if (u.skalioPublicToken && u.skalioPublicToken.startsWith('skl_live_')) {
      out.push({ token: u.skalioPublicToken, kind: 'public', username: u.username, displayName: name, buyerCode: u.buyerCode });
    }
    if (u.skalioToken && !String(u.skalioToken).startsWith('PASTE_') && String(u.skalioToken).split('.').length === 3) {
      out.push({ token: u.skalioToken, kind: 'old', username: u.username, displayName: name, buyerCode: u.buyerCode });
    }
  }
  const env = process.env.SKALIO_PUBLIC_TOKEN;
  if (env && env.startsWith('skl_live_') && !out.some((o) => o.token === env)) {
    out.push({ token: env, kind: 'public', username: '(env)', displayName: 'Shared (env)', buyerCode: '' });
  }
  return out;
}

export function getPublicTokenPool() {
  const out = new Set();
  for (const u of load()) {
    const t = u.skalioPublicToken;
    if (t && t.startsWith('skl_live_')) out.add(t);
  }
  const env = process.env.SKALIO_PUBLIC_TOKEN;
  if (env && env.startsWith('skl_live_')) out.add(env);
  return [...out];
}

// Safe to send to the client.
function publicUser(u) {
  return { username: u.username, displayName: u.displayName || u.username, buyerCode: u.buyerCode };
}
// Full record (includes token) — server-side only.
function fullUser(u) {
  return {
    username: u.username,
    displayName: u.displayName || u.username,
    buyerCode: u.buyerCode,
    skalioToken: u.skalioToken,
    // Public API token (skl_live_…) — only used to upload reference images to the
    // file-manager (POST /public/v1/files) for AI-creative reference launches.
    skalioPublicToken: u.skalioPublicToken || '',
    skalioUserId: u.skalioUserId || '', // AI-campaign account id (from presets URL) — for preset listing
    adAccountIds: u.adAccountIds || [],
  };
}
