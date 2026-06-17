// Auto Open Articles resolver — batched sources (articles list + performance links + manual store),
// no per-campaign clone-template. Uses a temp STATE_DIR so it never touches real per-user state.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STATE_DIR = mkdtempSync(join(tmpdir(), 'skalio-autoopen-'));
process.env.AUTO_OPEN_DEBUG = 'off';

const { recordWarmArticles, getWarmArticles, clearWarmArticles } = await import('./rulesStore.js');
const { gatherWarmUrls } = await import('./autoOpen.js');

// Fake client: paginated articles + performance + campaign-logs (count only).
function makeClient({ articles = [], perfRows = [], completed = 0 } = {}) {
  const page1 = (rows, key = 'data') => ({ [key]: rows, pagination: { total: rows.length, page: 1, pageSize: rows.length >= 100 ? 100 : 200 } });
  const empty = (key = 'data') => ({ [key]: [], pagination: { total: 0, page: 2, pageSize: 100 } });
  return {
    listArticles: async ({ page = 1 }) => (page === 1 ? page1(articles) : empty()),
    queryPublicPerformance: async ({ page = 1 }) => (page === 1 ? page1(perfRows) : empty()),
    getCampaignLogs: async ({ page = 1 }) => (page === 1 ? { data: Array.from({ length: completed }, (_, i) => ({ campaignId: `c${i}` })), pagination: { total: completed, page: 1, pageSize: 100 } } : empty()),
  };
}

const RANGE = { from: '2026-06-17', to: '2026-06-17' };

test('articles list supplies the day\'s fresh launch URLs', async () => {
  const client = makeClient({
    articles: [{ agrsaid: 'A1', articleUrl: 'https://x/dcg/1/a' }, { agrsaid: 'A2', articleUrl: 'https://x/dcg/2/b' }],
    completed: 2,
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_articles', RANGE);
  assert.deepEqual(urls.sort(), ['https://x/dcg/1/a', 'https://x/dcg/2/b']);
  assert.equal(counts.articles, 2);
  assert.equal(counts.completed, 2);
});

test('performance links cover OLDER reused articles not in the articles list', async () => {
  const client = makeClient({
    articles: [{ agrsaid: 'A1', articleUrl: 'https://x/dcg/today/a' }],         // fresh
    perfRows: [
      { campaign_id: '120111', rsoc_link: 'https://x/dcg/today/a' },            // dup of fresh -> deduped
      { campaign_id: '120222', rsoc_link: 'https://old.com/dcg/55/reused' },    // older reused article
      { campaign_id: '120333', article_link: 'https://old.com/dcg/56/another' },// alternate field name
    ],
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_perf', RANGE);
  assert.ok(urls.includes('https://old.com/dcg/55/reused'));
  assert.ok(urls.includes('https://old.com/dcg/56/another'));
  assert.equal(counts.articles, 1);
  assert.equal(counts.perf, 2);          // the two older ones (the dup was already counted as an article)
  assert.equal(counts.total, 3);
});

test('manual store is unioned and de-duplicated', async () => {
  recordWarmArticles('u_manual', [{ articleUrl: 'https://m/only-store', agrsaid: 'M1' }]);
  const client = makeClient({ articles: [{ agrsaid: 'A1', articleUrl: 'https://m/only-store' }, { agrsaid: 'A2', articleUrl: 'https://x/new' }] });
  const { urls, counts } = await gatherWarmUrls(client, 'u_manual', RANGE);
  assert.equal(urls.length, 2);                       // store url + new article url, deduped
  assert.equal(counts.manual, 1);
  assert.equal(counts.articles, 1);                   // the overlapping one counted under manual, not double
});

test('empty everywhere = no urls, no crash', async () => {
  const client = makeClient({});
  const { urls, counts } = await gatherWarmUrls(client, 'u_empty', RANGE);
  assert.deepEqual(urls, []);
  assert.equal(counts.total, 0);
});

test('a failing performance query degrades gracefully (articles still warm)', async () => {
  const client = makeClient({ articles: [{ agrsaid: 'A1', articleUrl: 'https://x/dcg/1/a' }] });
  client.queryPublicPerformance = async () => { throw Object.assign(new Error('boom'), { status: 500 }); };
  const { urls, counts } = await gatherWarmUrls(client, 'u_perffail', RANGE);
  assert.deepEqual(urls, ['https://x/dcg/1/a']);
  assert.equal(counts.perf, 0);
});

test('warm store date filter + clear still work', async () => {
  const u = 'u_dates';
  recordWarmArticles(u, [{ articleUrl: 'https://a/1', agrsaid: 'A', ts: '2026-06-10T08:00:00.000Z' }]);
  recordWarmArticles(u, [{ articleUrl: 'https://a/2', agrsaid: 'B', ts: '2026-06-17T08:00:00.000Z' }]);
  assert.equal(getWarmArticles(u, { from: '2026-06-17', to: '2026-06-17' }).length, 1);
  assert.equal(clearWarmArticles(u, { from: '2026-06-17', to: '2026-06-17' }).cleared, 1);
  assert.equal(getWarmArticles(u).length, 1);
});
