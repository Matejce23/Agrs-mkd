// Auto Open Articles resolver — STRICTLY gated to campaign-logs campaigns. Resolves each via the
// performance report (batched), falling back to clone-template only for zero-delivery campaigns.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STATE_DIR = mkdtempSync(join(tmpdir(), 'skalio-autoopen-'));
process.env.AUTO_OPEN_DEBUG = 'off';

const { recordWarmArticles } = await import('./rulesStore.js');
const { gatherWarmUrls } = await import('./autoOpen.js');

function makeClient({ logs = [], perfRows = [], articles = [], templates = {} } = {}) {
  const pg = (rows) => ({ data: rows, pagination: { total: rows.length, page: 1, pageSize: 200 } });
  const empty = { data: [], pagination: { total: 0, page: 2, pageSize: 100 } };
  return {
    getCampaignLogs: async ({ page = 1 }) => (page === 1 ? pg(logs) : empty),
    queryPublicPerformance: async ({ page = 1 }) => (page === 1 ? pg(perfRows) : empty),
    listArticles: async ({ page = 1 }) => (page === 1 ? pg(articles) : empty),
    getCloneTemplate: async (id) => templates[id] || {},
  };
}
const RANGE = { from: '2026-06-17', to: '2026-06-17' };

test('only camps-log campaigns are warmed — extra articles are ignored', async () => {
  const client = makeClient({
    logs: [{ campaignId: 'u1', facebookCampaignId: '120111' }, { campaignId: 'u2', facebookCampaignId: '120222' }],
    perfRows: [
      { campaign_id: '120111', rsoc_link: 'https://x/dcg/1/a' },
      { campaign_id: '120222', rsoc_link: 'https://x/dcg/2/b' },
      { campaign_id: '120999', rsoc_link: 'https://x/dcg/9/NOT-A-CAMPAIGN' },   // not in camps-log -> ignored
    ],
    articles: [{ agrsaid: 'Z', articleUrl: 'https://x/dcg/extra/UNRELATED' }],   // 106-articles case -> ignored
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_strict', RANGE);
  assert.deepEqual(urls.sort(), ['https://x/dcg/1/a', 'https://x/dcg/2/b']);   // exactly the 2 campaigns
  assert.equal(counts.completed, 2);
  assert.equal(counts.perf, 2);
  assert.equal(counts.total, 2);
});

test('zero-delivery campaign falls back to clone-template -> articles map', async () => {
  const client = makeClient({
    logs: [{ campaignId: 'u1', facebookCampaignId: '120111' }, { campaignId: 'u2', facebookCampaignId: '120222' }],
    perfRows: [{ campaign_id: '120111', rsoc_link: 'https://x/active' }],        // only u1 has delivery
    templates: { '120222': { agrsaid: 'AG2' } },                                  // u2 resolved via clone-template
    articles: [{ agrsaid: 'AG2', articleUrl: 'https://x/fresh-u2' }],
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_fallback', RANGE);
  assert.deepEqual(urls.sort(), ['https://x/active', 'https://x/fresh-u2']);
  assert.equal(counts.perf, 1);
  assert.equal(counts.template, 1);
  assert.equal(counts.unresolved, 0);
});

test('manual store resolves an OLD reused article in the fallback (agrsaid not in today map)', async () => {
  recordWarmArticles('u_oldmanual', [{ articleUrl: 'https://m/old', agrsaid: 'OLD1' }]);
  const client = makeClient({
    logs: [{ campaignId: 'u1', facebookCampaignId: '120111' }],
    perfRows: [],                                  // no delivery
    templates: { '120111': { agrsaid: 'OLD1' } },  // agrsaid only resolvable via the store
    articles: [],                                  // not in today's articles
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_oldmanual', RANGE);
  assert.ok(urls.includes('https://m/old'));
  assert.equal(counts.template, 1);
});

test('campaign with no fbId and no delivery is unresolved (not crashed)', async () => {
  const client = makeClient({
    logs: [{ campaignId: 'uuid-only-494912' }],   // no facebookCampaignId
    perfRows: [],
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_nofb', RANGE);
  assert.deepEqual(urls, []);
  assert.equal(counts.unresolved, 1);
});

test('no completed campaigns = empty, no crash', async () => {
  const client = makeClient({ logs: [] });
  const { urls, counts } = await gatherWarmUrls(client, 'u_empty', RANGE);
  assert.deepEqual(urls, []);
  assert.equal(counts.total, 0);
});

test('duplicate landing url across campaigns is de-duplicated', async () => {
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }, { facebookCampaignId: '120222' }],
    perfRows: [{ campaign_id: '120111', rsoc_link: 'https://x/same' }, { campaign_id: '120222', rsoc_link: 'https://x/same' }],
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_dupe', RANGE);
  assert.deepEqual(urls, ['https://x/same']);
  assert.equal(counts.total, 1);
});
