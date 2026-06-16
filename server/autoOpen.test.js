// Auto Open Articles resolver + manual-article store. Uses a temp STATE_DIR so it never
// touches real per-user state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STATE_DIR = mkdtempSync(join(tmpdir(), 'skalio-autoopen-'));

const { recordWarmArticles, getWarmArticles, clearWarmArticles } = await import('./rulesStore.js');
const { gatherWarmUrls } = await import('./autoOpen.js');

// Fake client: campaign-logs -> clone-template (agrsaid) -> articles map.
function makeClient({ logs = [], templates = {}, articles = [] } = {}) {
  return {
    getCampaignLogs: async ({ page = 1 }) => (page === 1
      ? { data: logs, pagination: { total: logs.length, page: 1, pageSize: 100 } }
      : { data: [], pagination: { total: logs.length, page, pageSize: 100 } }),
    listArticles: async ({ page = 1 }) => (page === 1
      ? { data: articles, pagination: { total: articles.length, page: 1, pageSize: 100 } }
      : { data: [], pagination: { total: articles.length, page, pageSize: 100 } }),
    getCloneTemplate: async (id) => templates[id] || {},
  };
}

test('AI campaigns resolve via campaign-logs -> clone-template -> articles map', async () => {
  const u = 'u_ai';
  const client = makeClient({
    logs: [{ campaignId: 'c1' }, { campaignId: 'c2' }],
    templates: { c1: { agrsaid: 'AG1' }, c2: { data: { agrsaid: 'AG2' } } },   // both top-level + nested shapes
    articles: [
      { agrsaid: 'AG1', articleUrl: 'https://x.com/dcg/1/a' },
      { agrsaid: 'AG2', articleUrl: 'https://x.com/dcg/2/b' },
    ],
  });
  const { urls, counts } = await gatherWarmUrls(client, u, { from: '2026-06-16', to: '2026-06-16' });
  assert.deepEqual(urls.sort(), ['https://x.com/dcg/1/a', 'https://x.com/dcg/2/b']);
  assert.equal(counts.completed, 2);
  assert.equal(counts.ai, 2);
  assert.equal(counts.unresolved, 0);
});

test('manual store covers an OLD reused article not in the date-ranged articles map', async () => {
  const u = 'u_oldmanual';
  // captured at launch (older article — articleUrl known, but won't be in today's /articles pull)
  recordWarmArticles(u, [{ articleUrl: 'https://m.com/old-article', agrsaid: 'OLD1', feed: 'mine', keyword: 'kw' }]);
  const client = makeClient({
    logs: [{ campaignId: 'cm' }],
    templates: { cm: { agrsaid: 'OLD1' } },
    articles: [],   // empty: the reused article was created days ago, not in range
  });
  const { urls, counts } = await gatherWarmUrls(client, u, { from: '2026-06-16', to: '2026-06-16' });
  assert.ok(urls.includes('https://m.com/old-article'));
  assert.equal(counts.manual, 1);
  assert.equal(counts.unresolved, 0);   // resolved via the store fallback, not "missed"
});

test('a URL in both the manual store and the AI resolution is de-duplicated', async () => {
  const u = 'u_dupe';
  recordWarmArticles(u, [{ articleUrl: 'https://x.com/dcg/9/dup', agrsaid: 'AG9', feed: 'tarzo', keyword: 'kw' }]);
  const client = makeClient({
    logs: [{ campaignId: 'c9' }],
    templates: { c9: { agrsaid: 'AG9' } },
    articles: [{ agrsaid: 'AG9', articleUrl: 'https://x.com/dcg/9/dup' }],
  });
  const { urls, counts } = await gatherWarmUrls(client, u, { from: '2026-06-16', to: '2026-06-16' });
  assert.deepEqual(urls, ['https://x.com/dcg/9/dup']);   // once, not twice
  assert.equal(counts.total, 1);
});

test('campaign with an unresolvable agrsaid is counted, not crashed', async () => {
  const u = 'u_unres';
  const client = makeClient({
    logs: [{ campaignId: 'cok' }, { campaignId: 'cbad' }],
    templates: { cok: { agrsaid: 'AGok' }, cbad: { agrsaid: 'MISSING' } },
    articles: [{ agrsaid: 'AGok', articleUrl: 'https://x.com/ok' }],
  });
  const { urls, counts } = await gatherWarmUrls(client, u, { from: '2026-06-16', to: '2026-06-16' });
  assert.deepEqual(urls, ['https://x.com/ok']);
  assert.equal(counts.unresolved, 1);
  assert.equal(counts.ai, 1);
});

test('warm store is date-filtered and clearable', async () => {
  const u = 'u_dates';
  recordWarmArticles(u, [{ articleUrl: 'https://a/1', agrsaid: 'A', ts: '2026-06-10T08:00:00.000Z' }]);
  recordWarmArticles(u, [{ articleUrl: 'https://a/2', agrsaid: 'B', ts: '2026-06-16T08:00:00.000Z' }]);
  assert.equal(getWarmArticles(u, { from: '2026-06-16', to: '2026-06-16' }).length, 1);
  assert.equal(getWarmArticles(u).length, 2);
  const { cleared } = clearWarmArticles(u, { from: '2026-06-16', to: '2026-06-16' });
  assert.equal(cleared, 1);
  assert.equal(getWarmArticles(u).length, 1);   // the 06-10 entry survives
});

test('no completed campaigns + no store = empty result (no crash)', async () => {
  const client = makeClient({ logs: [], articles: [] });
  const { urls, counts } = await gatherWarmUrls(client, 'u_empty', { from: '2026-06-16', to: '2026-06-16' });
  assert.deepEqual(urls, []);
  assert.equal(counts.total, 0);
});
