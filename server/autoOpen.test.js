// Auto Open Articles resolver — STRICTLY gated to campaign-logs campaigns. Resolves each via the
// performance report (batched), falling back to clone-template + /articles?search=<agrsaid> for
// zero-delivery / older-reused-article campaigns. Shared agrsaids resolve once (cache).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.STATE_DIR = mkdtempSync(join(tmpdir(), 'skalio-autoopen-'));
process.env.AUTO_OPEN_DEBUG = 'off';

const { recordWarmArticles } = await import('./rulesStore.js');
const { gatherWarmUrls } = await import('./autoOpen.js');

function makeClient({ logs = [], perfRows = [], articles = [], templates = {}, searchById = {}, onClone } = {}) {
  const pg = (rows) => ({ data: rows, pagination: { total: rows.length, page: 1, pageSize: 200 } });
  const empty = { data: [], pagination: { total: 0, page: 2, pageSize: 100 } };
  return {
    getCampaignLogs: async ({ page = 1 }) => (page === 1 ? pg(logs) : empty),
    queryPublicPerformance: async ({ page = 1 }) => (page === 1 ? pg(perfRows) : empty),
    listArticles: async ({ page = 1, search }) => {
      if (search) { const a = searchById[search]; return pg(a ? [a] : []); }   // search filters by agrsaid
      return page === 1 ? pg(articles) : empty;
    },
    getCloneTemplate: async (id) => { if (onClone) await onClone(id); return templates[id] || {}; },
  };
}
const RANGE = { from: '2026-06-17', to: '2026-06-17' };

test('only camps-log campaigns are warmed — extra articles/perf rows are ignored', async () => {
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }, { facebookCampaignId: '120222' }],
    perfRows: [
      { campaign_id: '120111', rsoc_link: 'https://x/dcg/1/a' },
      { campaign_id: '120222', rsoc_link: 'https://x/dcg/2/b' },
      { campaign_id: '120999', rsoc_link: 'https://x/dcg/9/NOT-A-CAMPAIGN' },
    ],
    articles: [{ agrsaid: 'Z', articleUrl: 'https://x/dcg/extra/UNRELATED' }],
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_strict', RANGE);
  assert.deepEqual(urls.sort(), ['https://x/dcg/1/a', 'https://x/dcg/2/b']);
  assert.equal(counts.total, 2);
});

test('OLDER reused article resolves via /articles?search=<agrsaid> (not in today map)', async () => {
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [],                                            // zero delivery
    templates: { '120111': { agrsaid: 'a9fa-493959' } },     // older article id
    articles: [],                                            // not in today's pull
    searchById: { 'a9fa-493959': { agrsaid: 'a9fa-493959', articleUrl: 'https://old/dcg/55/reused' } },
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_search', RANGE);
  assert.deepEqual(urls, ['https://old/dcg/55/reused']);
  assert.equal(counts.template, 1);
  assert.equal(counts.unresolved, 0);
});

test('shared agrsaid across campaigns resolves once and de-duplicates', async () => {
  let searches = 0;
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }, { facebookCampaignId: '120222' }, { facebookCampaignId: '120333' }],
    perfRows: [],
    templates: { '120111': { agrsaid: 'SHARED' }, '120222': { agrsaid: 'SHARED' }, '120333': { agrsaid: 'SHARED' } },
    searchById: { SHARED: { agrsaid: 'SHARED', articleUrl: 'https://x/shared' } },
  });
  const orig = client.listArticles;
  client.listArticles = async (a) => { if (a.search) searches++; return orig(a); };
  const { urls, counts } = await gatherWarmUrls(client, 'u_shared', RANGE);
  assert.deepEqual(urls, ['https://x/shared']);
  assert.equal(counts.total, 1);
  assert.equal(searches, 1, 'shared agrsaid searched once (cached)');
});

test('clone-template retries on 5xx then succeeds', async () => {
  let calls = 0;
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [],
    templates: { '120111': { agrsaid: 'AG' } },
    searchById: { AG: { agrsaid: 'AG', articleUrl: 'https://x/after-retry' } },
    onClone: async () => { calls++; if (calls < 2) { const e = new Error('timeout'); e.status = 504; throw e; } },
  });
  const { urls } = await gatherWarmUrls(client, 'u_retry', RANGE);
  assert.deepEqual(urls, ['https://x/after-retry']);
  assert.equal(calls, 2);
});

test('performance link short-circuits (no clone-template needed)', async () => {
  let cloned = false;
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [{ campaign_id: '120111', rsoc_link: 'https://x/live' }],
    onClone: async () => { cloned = true; },
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_perf', RANGE);
  assert.deepEqual(urls, ['https://x/live']);
  assert.equal(counts.perf, 1);
  assert.equal(cloned, false);
});

test('reused article NOT owned by this buyer resolves via the shared (old-API) library, exact AGRSAID only', async () => {
  // /public/v1/articles is scoped to the token's own buyers, so it returns nothing for another buyer's article.
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [],
    templates: { '120111': { agrsaid: 'FOREIGN-494968', feed: 'mine', language: 'English - en', articleTitle: 'Senior Walk In Tubs' } },
    searchById: {},                                   // not visible to this token
  });
  const seen = [];
  client.searchArticles = async (q) => {
    seen.push(q);
    return [
      { articleId: 'SOMETHING-ELSE', articleUrl: 'https://x/WRONG' },            // same title, different article
      { articleId: 'FOREIGN-494968', articleUrl: 'https://www.owlsintel.com/senior-walk-in-tubs' },
    ];
  };
  const { urls, counts } = await gatherWarmUrls(client, 'u_foreign', RANGE);
  assert.equal(counts.shared, 1);
  assert.equal(counts.unresolved, 0);
  assert.equal(urls.length, 1);
  assert.match(urls[0], /\/senior-walk-in-tubs$/, 'resolved the EXACT article (then domain-swapped)');
  assert.deepEqual(seen[0], { search: 'Senior Walk In Tubs', feed: 'mine', language: 'English', limit: 10 });
});

test('a single UNRELATED search hit is never warmed (old behaviour warmed it)', async () => {
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [],
    templates: { '120111': { agrsaid: 'WANTED' } },
    searchById: { WANTED: { agrsaid: 'SOME-OTHER-ARTICLE', articleUrl: 'https://x/wrong-article' } },
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_wrong', RANGE);
  assert.deepEqual(urls, []);
  assert.equal(counts.unresolved, 1);
});

test('no completed campaigns = empty, no crash', async () => {
  const { urls, counts } = await gatherWarmUrls(makeClient({ logs: [] }), 'u_empty', RANGE);
  assert.deepEqual(urls, []);
  assert.equal(counts.total, 0);
});

test('domain swap — a known feed domain is re-hosted onto a DIFFERENT domain in the same feed, path kept', async () => {
  const { MINE_DOMAINS } = await import('./launchConfig.js');
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [{ campaign_id: '120111', rsoc_link: 'https://www.owlsintel.com/some-article?x=1' }],
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_swap', RANGE);
  assert.equal(urls.length, 1);
  const swapped = urls[0];
  assert.equal(counts.swapped, 1);
  assert.match(swapped, /\/some-article\?x=1$/, 'article path + query preserved');
  assert.ok(!swapped.startsWith('https://www.owlsintel.com/'), 'launched domain was replaced');
  const host = swapped.replace(/^https?:\/\//, '').split('/')[0];
  assert.ok(MINE_DOMAINS.includes(host) && host !== 'www.owlsintel.com', 'alternate is another mine domain');
});

test('domain swap — unrecognised domain is left unchanged', async () => {
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [{ campaign_id: '120111', rsoc_link: 'https://x/dcg/1/a' }],
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_noswap', RANGE);
  assert.deepEqual(urls, ['https://x/dcg/1/a']);
  assert.equal(counts.swapped, 0);
});

test('domain swap — path-carrying tarzo domain (www.atv.com/dcg) matches before a bare host would', async () => {
  const { TARZO_DOMAINS } = await import('./launchConfig.js');
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [{ campaign_id: '120111', rsoc_link: 'https://www.atv.com/dcg/99/boots' }],
  });
  const { urls } = await gatherWarmUrls(client, 'u_tarzo', RANGE);
  const swapped = urls[0];
  assert.match(swapped, /\/99\/boots$/, 'article path preserved after the /dcg domain prefix');
  const prefix = swapped.replace(/^https?:\/\//, '');
  const alt = TARZO_DOMAINS.find((d) => prefix.startsWith(d + '/'));
  assert.ok(alt && alt !== 'www.atv.com/dcg', 'alternate is a different tarzo /dcg domain');
});
