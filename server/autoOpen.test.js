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
  assert.match(urls[0], /\/senior-walk-in-tubs$/, 'resolved the EXACT article');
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
  process.env.AUTO_OPEN_DOMAIN_SWAP = 'on';
  try {
  const { MINE_DOMAINS } = await import('./launchConfig.js');
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [{ campaign_id: '120111', rsoc_link: 'https://www.owlsintel.com/some-article?channel=1&x=1' }],
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_swap', RANGE);
  assert.equal(urls.length, 1);
  const swapped = urls[0];
  assert.equal(counts.swapped, 1);
  assert.match(swapped, /\/some-article\?channel=1&x=1$/, 'article path + query preserved');
  assert.ok(!swapped.startsWith('https://www.owlsintel.com/'), 'launched domain was replaced');
  const host = swapped.replace(/^https?:\/\//, '').split('/')[0];
  assert.ok(MINE_DOMAINS.includes(host) && host !== 'www.owlsintel.com', 'alternate is another mine domain');
  } finally { delete process.env.AUTO_OPEN_DOMAIN_SWAP; }
});

test('domain swap — unrecognised domain is left unchanged', async () => {
  process.env.AUTO_OPEN_DOMAIN_SWAP = 'on';
  try {
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [{ campaign_id: '120111', rsoc_link: 'https://x/dcg/1/a' }],
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_noswap', RANGE);
  assert.deepEqual(urls, ['https://x/dcg/1/a']);
  assert.equal(counts.swapped, 0);
  } finally { delete process.env.AUTO_OPEN_DOMAIN_SWAP; }
});

test('domain swap — path-carrying tarzo domain (www.atv.com/dcg) matches before a bare host would', async () => {
  process.env.AUTO_OPEN_DOMAIN_SWAP = 'on';
  try {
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
  } finally { delete process.env.AUTO_OPEN_DOMAIN_SWAP; }
});


// ---- Sep 2026: open the campaign's EXACT final link (no domain swap by default) ----
const FINAL = 'https://www.all-you-search.com/ireland-scholarships-without-ielts-your-complete-2026-primer?channel=40000&st=bluen&as=l';

test('default: the performance rsoc_link (the exact final link) is opened verbatim — no domain swap', async () => {
  const client = makeClient({ logs: [{ facebookCampaignId: '120111' }], perfRows: [{ campaign_id: '120111', rsoc_link: FINAL }] });
  const { urls, counts } = await gatherWarmUrls(client, 'u_exact', RANGE);
  assert.deepEqual(urls, [FINAL]);
  assert.equal(counts.perf, 1);
  assert.equal(counts.swapped, 0);
});

test('performance rows match on the Skalio campaign id too (external_campaign_id)', async () => {
  const client = makeClient({
    logs: [{ campaignId: '9b8c7c70-uuid-497272', facebookCampaignId: '52589857407757' }],
    perfRows: [{ campaign_id: '120999999999999999', external_campaign_id: '9b8c7c70-uuid-497272', rsoc_link: FINAL }],
  });
  const { urls } = await gatherWarmUrls(client, 'u_ext', RANGE);
  assert.deepEqual(urls, [FINAL]);
});

test('performance is read from the launch date THROUGH TODAY (campaigns start the day after launch)', async () => {
  let asked;
  const client = makeClient({ logs: [{ facebookCampaignId: '120111' }], perfRows: [{ campaign_id: '120111', rsoc_link: FINAL }] });
  const orig = client.queryPublicPerformance;
  client.queryPublicPerformance = async (q) => { asked = asked || q; return orig(q); };
  await gatherWarmUrls(client, 'u_window', { from: '2026-09-01', to: '2026-09-01' });
  assert.equal(asked.startDate, '2026-09-01');
  assert.ok(asked.endDate > '2026-09-01', `endDate should reach today, got ${asked.endDate}`);
  assert.ok(asked.groupBy.includes('external_campaign_id'));
});

test('no traffic yet: article rebuilt on the LAUNCHED domain with st/as from the template (no channel)', async () => {
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [],
    templates: { '120111': { agrsaid: 'AG1', feed: 'mine', domain: '[www.all-you-search.com](https://www.all-you-search.com)', articleStyle: 'bluen', adsCategory: 'low' } },
    searchById: { AG1: { agrsaid: 'AG1', articleUrl: 'https://www.owlsintel.com/ireland-scholarships-without-ielts-your-complete-2026-primer' } },
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_rebuild', RANGE);
  assert.deepEqual(urls, ['https://www.all-you-search.com/ireland-scholarships-without-ielts-your-complete-2026-primer?st=bluen&as=l']);
  assert.equal(counts.noChannel, 1);
});

test('a perf row with only a bare article_link is not treated as the final link', async () => {
  const client = makeClient({
    logs: [{ facebookCampaignId: '120111' }],
    perfRows: [{ campaign_id: '120111', article_link: 'https://www.owlsintel.com/a' }],
    templates: { '120111': { agrsaid: 'AG1', feed: 'mine', domain: 'www.all-you-search.com', articleStyle: 'bluen', adsCategory: 'l' } },
    searchById: { AG1: { agrsaid: 'AG1', articleUrl: 'https://www.owlsintel.com/a' } },
  });
  const { urls, counts } = await gatherWarmUrls(client, 'u_bare', RANGE);
  assert.deepEqual(urls, ['https://www.all-you-search.com/a?st=bluen&as=l']);
  assert.equal(counts.perf, 0);
});

// ---- creation log (old API, dashboard "Campaign Details") -> exact link for no-traffic campaigns ----
const { finalLinksFromCreationLog } = await import('./autoOpen.js');
const CREATION_LOG = {
  success: true, process_id: 'b845ff81', status: 'COMPLETED',
  logs: [
    { details: { feed: 'mine', complete_feed_campaign_response: { AGRS_CID: 'x', link: null } } },
    { details: { feed_campaign_request: { adsCategory: 'l', articleStyle: 'bluen' } } },
    { details: { complete_feed_campaign_response: {
      link: 'https://www.yourinsightvault.com/divorce-support-2026-directory',
      channelId: '23411', styleId: 'bluen', feedName: 'mm-rsoc', feedType: 'Mine - RSOC' } } },
    { details: { complete_results: [{ feedCampaign: {
      link: 'https://www.yourinsightvault.com/divorce-support-2026-directory',
      channelId: '23411', styleId: 'bluen', feedName: 'mm-rsoc', feedType: 'Mine - RSOC' } }] } },
  ],
  originalRequestData: { adsCategory: 'l', articleStyle: 'bluen' },
};

test('creation log -> exact Mine final link with channel/st/as (deduped)', () => {
  assert.deepEqual(finalLinksFromCreationLog(CREATION_LOG),
    ['https://www.yourinsightvault.com/divorce-support-2026-directory?channel=23411&st=bluen&as=l']);
});

test('creation log: non-Mine feed or missing channel yields nothing', () => {
  assert.deepEqual(finalLinksFromCreationLog({ logs: [{ details: { complete_feed_campaign_response: { link: 'https://t.com/a', channelId: '5', feedType: 'Tarzo - RSOC', feedName: 'tz-rsoc' } } }] }), []);
  assert.deepEqual(finalLinksFromCreationLog({ logs: [{ details: { feed: 'mine', complete_feed_campaign_response: { link: 'https://m.com/a', feedType: 'Mine - RSOC' } } }] }), []);
  assert.deepEqual(finalLinksFromCreationLog(null), []);
});

test('no-traffic campaign opens the creation-log link (channel included), not the base article', async () => {
  let clones = 0;
  const client = makeClient({
    logs: [{ campaignId: 'b845ff81', facebookCampaignId: '120111' }],
    perfRows: [],
    templates: { '120111': { agrsaid: 'A1', feed: 'mine', domain: 'www.yourinsightvault.com', articleStyle: 'bluen', adsCategory: 'low' } },
    searchById: { A1: { agrsaid: 'A1', articleUrl: 'https://www.yourinsightvault.com/divorce-support-2026-directory' } },
    onClone: () => { clones++; },
  });
  client.token = 'jwt';
  const asked = [];
  client.getCreationLog = async (pid) => { asked.push(pid); return CREATION_LOG; };
  const { urls, counts } = await gatherWarmUrls(client, 'u_creation', RANGE);
  assert.deepEqual(asked, ['b845ff81']);
  assert.deepEqual(urls, ['https://www.yourinsightvault.com/divorce-support-2026-directory?channel=23411&st=bluen&as=l']);
  assert.equal(counts.perf, 1); assert.equal(counts.fromLogs, 1); assert.equal(counts.noChannel, 0);
  assert.equal(clones, 0, 'clone-template not needed');
});

test('creation log failure or no JWT falls back to clone-template', async () => {
  const mk = () => makeClient({
    logs: [{ campaignId: 'p1', facebookCampaignId: '120111' }],
    perfRows: [],
    templates: { '120111': { agrsaid: 'A1' } },
    searchById: { A1: { agrsaid: 'A1', articleUrl: 'https://x/base' } },
  });
  const failing = mk(); failing.token = 'jwt';
  failing.getCreationLog = async () => { const e = new Error('boom'); e.status = 500; throw e; };
  const r1 = await gatherWarmUrls(failing, 'u_cl_fail', RANGE);
  assert.deepEqual(r1.urls, ['https://x/base']); assert.equal(r1.counts.noChannel, 1);

  const noJwt = mk(); let called = false;
  noJwt.getCreationLog = async () => { called = true; return CREATION_LOG; };
  const r2 = await gatherWarmUrls(noJwt, 'u_cl_nojwt', RANGE);
  assert.equal(called, false); assert.deepEqual(r2.urls, ['https://x/base']);
});

test('bare Mine rsoc_link (no channel) is NOT exact — creation log supplies the channel', async () => {
  const client = makeClient({
    logs: [{ campaignId: 'p9', facebookCampaignId: '120999' }],
    perfRows: [{ campaign_id: '120999', rsoc_link: 'https://articlespeaks.com/modern-bathroom-2026-check' }],
  });
  client.token = 'jwt';
  client.getCreationLog = async () => ({ logs: [{ details: { complete_feed_campaign_response: {
    link: 'https://articlespeaks.com/modern-bathroom-2026-check', channelId: '40000', styleId: 'bluen', feedType: 'Mine - RSOC' } } }],
    originalRequestData: { adsCategory: 'l' } });
  const { urls, counts } = await gatherWarmUrls(client, 'u_bare_mine', RANGE);
  assert.deepEqual(urls, ['https://articlespeaks.com/modern-bathroom-2026-check?channel=40000&st=bluen&as=l']);
  assert.equal(counts.fromLogs, 1);
});

test('non-Mine rsoc_link without channel stays exact (its own format)', async () => {
  let asked = false;
  const client = makeClient({
    logs: [{ campaignId: 'p8', facebookCampaignId: '120888' }],
    perfRows: [{ campaign_id: '120888', rsoc_link: 'https://unknown-feed.example/dcg/1/a' }],
  });
  client.token = 'jwt'; client.getCreationLog = async () => { asked = true; return {}; };
  const { urls } = await gatherWarmUrls(client, 'u_nonmine', RANGE);
  assert.deepEqual(urls, ['https://unknown-feed.example/dcg/1/a']);
  assert.equal(asked, false);
});
