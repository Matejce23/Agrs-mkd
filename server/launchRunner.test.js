import { test } from 'node:test';
import assert from 'node:assert/strict';
import { previewBatch, runBatch, collectTargets, launchOne } from './launchRunner.js';

// Per-feed preset map (auto mode): ctx.presetFor = { feed: { category: preset } }. Tests use this shape.
const P = { presetId: 'n', presetData: {} };
const PF_ALL = { mine: { none: P }, tarzo: { none: P }, predicto: { none: P } };

test('launchOne retries transient "fetch failed" then succeeds', async () => {
  let calls = 0;
  const client = { createAICampaign: async () => { calls++; if (calls < 3) throw new Error('fetch failed'); return { processId: 'p' }; } };
  const ctx = { opts: { retries: 3, retryMs: 0 }, presetFor: PF_ALL, language: 'English - en', feeds: ['mine'] };
  const r = await launchOne(client, { keyword: 'X', category: 'none', images: [], geo: ['US'] }, ctx);
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 3);
  assert.equal(calls, 3);
});

test('launchOne gives up after 3 retries (4 attempts)', async () => {
  let calls = 0;
  const client = { createAICampaign: async () => { calls++; throw new Error('fetch failed'); } };
  const ctx = { opts: { retries: 3, retryMs: 0 }, presetFor: PF_ALL, language: 'English - en', feeds: ['mine'] };
  const r = await launchOne(client, { keyword: 'X', category: 'none', images: [], geo: ['US'] }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.error, /fetch failed/);
  assert.equal(calls, 4);
});

test('General AI launch sends the raw ads-spy reference straight through (no file-manager upload)', async () => {
  let body;
  const client = { createAICampaign: async (b) => { body = b; return { processId: 'p', data: { successful: 2 } }; } };
  const ctx = {
    opts: { creativeMode: 'ai', creativePreset: 'general', creativeInstructions: 'x', introText: 'Read more about', retries: 0, retryMs: 0 },
    presetFor: PF_ALL, language: 'English - en', feeds: ['mine'],
  };
  const item = { keyword: 'Riding Mowers Guide 2026', category: 'none', geo: ['US'],
    images: [{ id: 'scrapper-ai-1-0', URL: 'https://ms-6.adheart.me/a.jpg', name: 'WowImages', type: 'image', source: 'ads-spy' }] };
  const r = await launchOne(client, item, ctx);
  assert.equal(r.ok, true);
  const g = body.aiGenerationSettings;
  assert.equal(g.manualCreativeFiles[0].URL, 'https://ms-6.adheart.me/a.jpg');    // full ad-spy object
  assert.equal(g.manualCreativeFiles[0].source, 'ads-spy');
  assert.equal(g.creativeSettings.referenceFile.url, 'https://ms-6.adheart.me/a.jpg');
  assert.equal(g.creativeSettings.referenceFile.fileId, 'scrapper-ai-1-0');       // the scrapper id
  assert.equal(g.creativeSettings.referenceFile.size, 0);
  assert.equal(g.creativeSettings.creatives[0].referenceFile.fileId, 'scrapper-ai-1-0');   // per-creative full ref too
});

test('per-feed article mode splits into one campaign per mode-group', async () => {
  const bodies = [];
  const client = { createAICampaign: async (b) => { bodies.push(b); return { processId: `p${bodies.length}`, data: { successful: 1 } }; } };
  const ctx = { opts: { creativeMode: 'ai', creativePreset: 'general', articleModeByFeed: { tarzo: 'ai', mine: 'manual' }, retries: 0, retryMs: 0 }, presetFor: PF_ALL, language: 'English - en', feeds: ['tarzo', 'mine'] };
  const item = { keyword: 'K', category: 'none', geo: ['US'], images: [{ id: 's', URL: 'u', name: 'n', type: 'image', source: 'ads-spy' }], articleByFeed: { mine: { articleId: 'a1', articleName: 'A' } } };
  const r = await launchOne(client, item, ctx);
  assert.equal(r.ok, true);
  assert.equal(bodies.length, 2);                                   // tarzo(ai) + mine(manual) = 2 campaigns
  const byFeed = Object.fromEntries(bodies.map((b) => [b.feeds.join(','), b]));
  assert.equal(byFeed.tarzo.aiGenerationSettings.articleMode, 'ai');
  assert.deepEqual(byFeed.tarzo.articleIds, []);
  assert.equal(byFeed.mine.aiGenerationSettings.articleMode, 'manual');
  assert.deepEqual(byFeed.mine.articleIds, [{ feed: 'mine', language: 'en', articleId: 'a1', articleName: 'A' }]);
});

test('per-item AI Article override flips just that campaign to AI', async () => {
  const bodies = [];
  const client = { createAICampaign: async (b) => { bodies.push(b); return { processId: 'p', data: { successful: 1 } }; } };
  const ctx = { opts: { creativeMode: 'ai', creativePreset: 'general', articleModeByFeed: { mine: 'manual' }, retries: 0, retryMs: 0 }, presetFor: PF_ALL, language: 'English - en', feeds: ['mine'] };
  // global says mine=manual, but this item overrides mine->ai (no manual article for this kw)
  const item = { keyword: 'K', category: 'none', geo: ['US'], images: [{ id: 's', URL: 'u' }], articleModeByFeed: { mine: 'ai' } };
  const r = await launchOne(client, item, ctx);
  assert.equal(r.ok, true);
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].aiGenerationSettings.articleMode, 'ai');   // override won
});

test('New API (v1): manual multi-feed splits per feed via public client', async () => {
  const pub = [];
  const client = {
    createPublicAICampaign: async (b) => { pub.push(b); return { processId: 'p', status: 'PENDING' }; },
    createAICampaign: async () => { throw new Error('should not call internal'); },
  };
  const pidP = { presetId: 'pid', presetData: {} };
  const ctx = { opts: { apiVersion: 'v1', creativeMode: 'ai', creativePreset: 'general', articleModeByFeed: { mine: 'manual', predicto: 'manual' }, retries: 0, retryMs: 0 }, presetFor: { mine: { none: pidP }, predicto: { none: pidP } }, language: 'English - en', feeds: ['mine', 'predicto'] };
  const item = { keyword: 'K', category: 'none', geo: ['US'], images: [{ id: 's', URL: 'u' }], articleByFeed: { mine: { articleId: 'a1' }, predicto: { articleId: 'a2' } } };
  const r = await launchOne(client, item, ctx);
  assert.equal(r.ok, true);
  assert.equal(pub.length, 2);                                       // one public call per manual feed
  assert.equal(pub.find((b) => b.feed[0] === 'mine').article.id, 'a1');
  assert.equal(pub.find((b) => b.feed[0] === 'predicto').article.id, 'a2');
  assert.equal(r.campaignsTotal, 2);
});

test('uniform article mode (or none) = single campaign', async () => {
  let calls = 0;
  const client = { createAICampaign: async () => { calls++; return { processId: 'p', data: { successful: 2 } }; } };
  const ctx = { opts: { creativeMode: 'ai', creativePreset: 'general', retries: 0, retryMs: 0 }, presetFor: PF_ALL, language: 'English - en', feeds: ['predicto', 'mine'] };
  const r = await launchOne(client, { keyword: 'K', category: 'none', geo: ['US'], images: [{ id: 's', URL: 'u' }] }, ctx);
  assert.equal(r.ok, true);
  assert.equal(calls, 1);
});

const mkAd = (id, kw, img, geo = 'US, CA') => ({ id, main_keyword: kw, media_url_gcs: `["${img}"]`, page_name: 'P', description: `${kw} H`, texts: `${kw} T`, geo });

function fakeClient({ folders, adsByKeyword, onCreate } = {}) {
  const calls = { create: [] };
  return {
    calls,
    async adSpyKeywordFolders({ page }) { return page === 1 ? (folders || []) : []; },
    async adSpyKeywordAds({ keyword }) { return (adsByKeyword && adsByKeyword[keyword]) || []; },
    async createAICampaign(b) { calls.create.push(b); return onCreate ? onCreate(b) : { processId: 'p', data: { successful: 2 } }; },
  };
}

test('preview filters compliance + dedupe, gathers 3 images, counts categories', async () => {
  const folders = [
    { main_keyword: 'Free Phones', count: 50 },              // compliance-blocked (free)
    { main_keyword: 'Police Impound Suvs', count: 40 },      // none
    { main_keyword: 'Rent To Own Houses', count: 30 },       // housing (house)
    { main_keyword: 'Already Launched Kw', count: 20 },      // duplicate
    { main_keyword: 'Nursing Careers', count: 10 },          // employment
  ];
  const adsByKeyword = {
    'Police Impound Suvs': [mkAd('a1', 'Police Impound Suvs', 'https://g/1.jpg', 'US, GB'), mkAd('a2', 'x', 'https://g/2.jpg'), mkAd('a3', 'x', 'https://g/3.jpg')],
    'Rent To Own Houses': [mkAd('b1', 'x', 'https://g/4.jpg')],
    'Nursing Careers': [mkAd('c1', 'x', 'https://g/5.jpg')],
  };
  const client = fakeClient({ folders, adsByKeyword });
  // launched-set stores the padded campaign keyword ("Already Launched Kw" -> +Guide 2026)
  const r = await previewBatch(client, { quantity: 10, feeds: ['predicto', 'mine'], geoMode: 'competitor', complianceFilter: true }, { launched: new Set(['already launched kw guide 2026']), scanImage: null });

  assert.equal(r.stats.avoidedCompliance, 1);
  assert.equal(r.stats.skippedDuplicate, 1);
  assert.deepEqual(r.blocked, [{ keyword: 'Free Phones', term: 'free' }]); // deleted list w/ trigger word (cleaned, pre-padding)
  assert.deepEqual(r.duplicates, ['Already Launched Kw Guide 2026']);
  assert.equal(r.items.length, 3);
  assert.equal(r.items[0].images.length, 2);              // default 2 images per campaign
  assert.deepEqual(r.items[0].geo, ['US', 'GB']);          // competitor geo
  assert.deepEqual(r.categoryCounts, { none: 1, credit: 0, employment: 1, housing: 1 });
  assert.equal(r.perCampaignDaily, 10);                    // $5 x 2 feeds
  assert.equal(r.totalDailyBudget, 30);
  // manual templated text; headline == primary text
  for (const it of r.items) {
    assert.ok(it.primaryText.includes(it.keyword));
    assert.equal(it.headline, it.primaryText);
  }
  // special categories must use structure 1/2 ("Read More About" / "Learn More About")
  const housing = r.items.find((i) => i.category === 'housing');
  assert.match(housing.primaryText, /^(Read More About|Learn More About) /);
});

test('keyword hygiene: skip 1-word, clean junk, pad 2-3 words with Guide 2026', async () => {
  const folders = [
    { main_keyword: 'Cars', count: 50 },                          // 1 word -> skipped
    { main_keyword: 'Vev Police Suvs', count: 40 },               // junk stripped -> "Police Suvs" (2) -> + Guide 2026
    { main_keyword: 'Reliable Family Sedan Models', count: 30 },  // 4 words -> unchanged
  ];
  // ads are fetched with the UNPADDED competitor keyword (searchKw)
  const adsByKeyword = {
    'Vev Police Suvs': [mkAd('a1', 'x', 'https://g/1.jpg', 'US')],   // ads indexed under the ORIGINAL keyword
    'Reliable Family Sedan Models': [mkAd('b1', 'x', 'https://g/2.jpg', 'US')],
  };
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }), { quantity: 10, geoMode: 'competitor' }, { scanImage: null });
  assert.equal(r.stats.oneWord, 1);                            // "Cars" filtered
  const kws = r.items.map((i) => i.keyword);
  assert.ok(kws.includes('Police Suvs Guide 2026'));          // 2-word padded to 4
  assert.ok(kws.includes('Reliable Family Sedan Models'));    // 4-word untouched
  assert.equal(kws.includes('Cars'), false);
});

test('ad lookup uses the ORIGINAL keyword (trailing id/year); campaign keyword is cleaned', async () => {
  const folders = [{ main_keyword: 'South Korea Scholarships For Students In 2026 884899', count: 30 }];
  // Ad Spy indexes ads under the FULL original keyword (with the trailing junk id) — the lookup must match it.
  const adsByKeyword = { 'South Korea Scholarships For Students In 2026 884899': [mkAd('a1', 'x', 'https://g/1.jpg', 'US')] };
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }), { quantity: 1, geoMode: 'competitor' }, { scanImage: null });
  assert.equal(r.stats.noImage, 0);                                                       // NOT dropped as "no image"
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].keyword, 'South Korea Scholarships For Students In 2026');      // 884899 stripped from the campaign kw
  assert.equal(r.items[0].images.length, 1);
});

test('dedupe source key: item carries sourceKey = system keyword; launched set dedupes by it', async () => {
  const folders = [{ main_keyword: 'Police Impound Suvs', count: 40 }];
  const adsByKeyword = { 'Police Impound Suvs': [mkAd('a1', 'x', 'https://g/1.jpg', 'US')] };
  const r1 = await previewBatch(fakeClient({ folders, adsByKeyword }), { quantity: 1, geoMode: 'competitor' }, { scanImage: null });
  assert.equal(r1.items[0].sourceKey, r1.items[0].keyword);   // stable source key = the system-derived keyword
  // a launched set holding that source key dedupes it — independent of any later edit to `keyword`
  const r2 = await previewBatch(fakeClient({ folders, adsByKeyword }), { quantity: 1, geoMode: 'competitor' },
    { scanImage: null, launched: new Set([r1.items[0].sourceKey.toLowerCase()]) });
  assert.equal(r2.items.length, 0);
  assert.equal(r2.stats.skippedDuplicate, 1);
});

test('manual article: takes the FIRST search result per feed (full keyword, no re-ranking)', async () => {
  const folders = [{ main_keyword: 'Foldable Mobility Devices', count: 20 }];
  const adsByKeyword = { 'Foldable Mobility Devices': [mkAd('a1', 'x', 'https://g/1.jpg', 'US')] };
  const seen = [];
  const searchArticles = async ({ search, feed }) => {
    seen.push({ search, feed });
    if (feed === 'predicto') return [
      { articleId: 'P1', headline: 'Predicto Foldable Mobility', mainKeyword: 'foldable mobility devices' },
      { articleId: 'P2', headline: 'Other', mainKeyword: 'unrelated' },
    ];
    return [{ articleId: 'M1', headline: 'Mine Foldable Devices', mainKeyword: 'foldable mobility devices' }];
  };
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }),
    { quantity: 1, feeds: ['predicto', 'mine'], articleMode: 'manual', language: 'EN' }, { scanImage: null, searchArticles });
  const it = r.items[0];
  assert.deepEqual(it.articleByFeed.predicto, { articleId: 'P1', articleName: 'Predicto Foldable Mobility' });   // FIRST result
  assert.deepEqual(it.articleByFeed.mine, { articleId: 'M1', articleName: 'Mine Foldable Devices' });
  // searched the first 3 words of the keyword (literal), took the first result
  assert.ok(seen.every((s) => s.search === 'Foldable Mobility Devices'));
  assert.deepEqual(seen.map((s) => s.feed).sort(), ['mine', 'predicto']);
});

test('ai article mode: no article search, articleByFeed null', async () => {
  const folders = [{ main_keyword: 'Police Impound Suvs', count: 20 }];
  const adsByKeyword = { 'Police Impound Suvs': [mkAd('a1', 'x', 'https://g/1.jpg', 'US')] };
  let called = 0;
  const searchArticles = async () => { called++; return []; };
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }),
    { quantity: 1, feeds: ['predicto'], articleMode: 'ai' }, { scanImage: null, searchArticles });
  assert.equal(called, 0);
  assert.equal(r.items[0].articleByFeed, null);
});

test('background preview: onProgress streams items as they are found (non-decreasing, ends at total)', async () => {
  const folders = [
    { main_keyword: 'Police Impound Suvs', count: 40 },
    { main_keyword: 'Reliable Family Sedans', count: 30 },
  ];
  const adsByKeyword = {
    'Police Impound Suvs': [mkAd('a1', 'x', 'https://g/1.jpg', 'US')],
    'Reliable Family Sedans': [mkAd('b1', 'x', 'https://g/2.jpg', 'US')],
  };
  const counts = [];
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }),
    { quantity: 5, geoMode: 'competitor' },
    { scanImage: null, onProgress: (items) => counts.push(items.length) });
  assert.equal(r.items.length, 2);
  assert.ok(counts.length >= r.items.length);                         // streamed at least once per item
  assert.deepEqual(counts, [...counts].sort((a, b) => a - b));        // monotonically non-decreasing
  assert.equal(counts[counts.length - 1], r.items.length);            // final snapshot == total found
});

test('background preview: onPhase("articles") + onArticleTick fire during manual article matching', async () => {
  const folders = [{ main_keyword: 'Foldable Mobility Devices', count: 20 }, { main_keyword: 'Reliable Family Sedans', count: 18 }];
  const adsByKeyword = {
    'Foldable Mobility Devices': [mkAd('a1', 'x', 'https://g/1.jpg', 'US')],
    'Reliable Family Sedans': [mkAd('b1', 'x', 'https://g/2.jpg', 'US')],
  };
  // per-keyword server search: returns an article matching the searched keyword
  const searchArticles = async ({ search, feed }) => [{ articleId: `${feed}-1`, headline: search, mainKeyword: String(search || '').toLowerCase() }];
  const phases = [];
  let lastTick = 0;
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }),
    { quantity: 5, feeds: ['predicto'], articleMode: 'manual', language: 'EN' },
    { scanImage: null, searchArticles, onPhase: (p, total) => phases.push([p, total]), onArticleTick: (d) => { lastTick = d; } });
  assert.deepEqual(phases, [['articles', r.items.length]]);   // one phase switch carrying the item count
  assert.equal(lastTick, r.items.length);                      // ticked once per item
  assert.ok(r.items[0].articleByFeed && r.items[0].articleByFeed.predicto);  // matched via per-keyword search
});

test('geo template overrides competitor geo', async () => {
  const folders = [{ main_keyword: 'Police Impound Suvs', count: 40 }];
  const adsByKeyword = { 'Police Impound Suvs': [mkAd('a1', 'x', 'https://g/1.jpg', 'DE, FR')] };
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }), { quantity: 1, geoMode: 't1en' }, { scanImage: null });
  assert.deepEqual(r.items[0].geo, ['US', 'AU', 'CA', 'GB']);
});

test('vision: flagged images become gpt-image fix-creatives; compliant stay manual', async () => {
  const folders = [{ main_keyword: 'Rent To Own Cars', count: 30 }];
  const adsByKeyword = {
    'Rent To Own Cars': [
      mkAd('a1', 'x', 'https://g/govt.jpg'),     // violation + text + no intro -> remove + add intro
      mkAd('a2', 'x', 'https://g/car.jpg'),      // compliant + NO text (car) -> manual, no intro
      mkAd('a3', 'x', 'https://g/nointro.jpg'),  // compliant + text + no intro -> intro-only
    ],
  };
  const scanImage = async ({ url }) => {
    if (url.includes('govt')) return { compliant: false, hasText: true, hasIntroText: false, reasons: ['remove the word government'] };
    if (url.includes('car')) return { compliant: true, hasText: false, hasIntroText: false, reasons: [] };
    return { compliant: true, hasText: true, hasIntroText: false, reasons: [] };  // nointro.jpg
  };
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }), { quantity: 5, maxImages: 3 }, { scanImage });
  const it = r.items[0];
  assert.equal(it.images.length, 1);                                  // car stays manual
  assert.ok(it.images[0].URL.includes('car'));
  assert.equal(it.fixedCount, 2);
  assert.equal(r.stats.imageFixed, 2);
  assert.deepEqual(it.imageReview.map((x) => x.status).sort(), ['fix', 'fix', 'ok']);
  // violation + text + no intro -> remove word AND add intro; reference mode
  const govt = it.fixCreatives.find((c) => c.referenceFile.url.includes('govt'));
  assert.equal(govt.templateMode, 'reference');
  assert.equal(govt.aspectRatio, '1:1');
  assert.match(govt.instructions, /Fix only: remove the word government/);
  assert.match(govt.instructions, /Add a small intro line "Read more about"/);
  assert.equal(govt.introText, 'Read more about');
  // intro-only (compliant + text) -> add intro, no removal
  const introFix = it.fixCreatives.find((c) => c.referenceFile.url.includes('nointro'));
  assert.equal(introFix.templateMode, 'reference');
  assert.doesNotMatch(introFix.instructions, /Fix only/);
  assert.match(introFix.instructions, /Add a small intro line "Read more about"/);
  // car never became a fix creative
  assert.equal(it.fixCreatives.find((c) => c.referenceFile.url.includes('car')), undefined);
  assert.equal(it.imageReview.find((x) => x.url.includes('nointro')).reason, 'add intro text');
});

test('vision: scan-error image dropped; all-error campaign blocked', async () => {
  const folders = [{ main_keyword: 'Dental Implants', count: 20 }];
  const adsByKeyword = { 'Dental Implants': [mkAd('b1', 'x', 'https://g/e1.jpg'), mkAd('b2', 'x', 'https://g/e2.jpg')] };
  const scanImage = async () => ({ compliant: false, _error: 'network', reasons: ['scan error: network'] });
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }), { quantity: 5 }, { scanImage });
  assert.equal(r.items.length, 0);
  assert.equal(r.stats.imageRejected, 2);
  assert.match(r.blocked.find((b) => b.keyword.startsWith('Dental Implants')).term, /image:/);
});

test('runBatch launches per-category preset and records launched', async () => {
  const items = [
    { keyword: 'Police Impound Suvs', category: 'none', images: [{ id: 'i', URL: 'u' }], headline: 'H', primaryText: 'T', geo: ['US'] },
    { keyword: 'Housing Grants', category: 'housing', images: [{ id: 'i', URL: 'u' }], headline: 'H', primaryText: 'T', geo: ['US'] },
  ];
  const launched = [];
  const client = fakeClient({});
  const catPf = {
    none: { presetId: 'none-id', presetData: { campaign: { special_ad_categories: [] } } },
    housing: { presetId: 'house-id', presetData: { campaign: { special_ad_categories: ['HOUSING'] } } },
    credit: null, employment: null,
  };
  const presetForCategory = { mine: catPf, tarzo: catPf, predicto: catPf };
  const r = await runBatch(client, items, { buyer: 'mat', presetForCategory, throttleMs: 0, onLaunched: (k) => launched.push(k) });
  assert.equal(r.launched, 2);
  assert.equal(client.calls.create[1].presetId, 'house-id');
  assert.deepEqual(r.categoryCounts, { none: 1, credit: 0, employment: 0, housing: 1 });
  assert.deepEqual(launched, ['Police Impound Suvs', 'Housing Grants']);
});

test('runBatch SKIPS a special-category keyword with no matching preset (ban safety)', async () => {
  const items = [{ keyword: 'Personal Loans', category: 'credit', images: [{ id: 'i', URL: 'u' }], headline: 'H', primaryText: 'T', geo: ['US'] }];
  const client = fakeClient({});
  const catPf = { none: { presetId: 'n', presetData: {} }, credit: null, employment: null, housing: null };
  const presetForCategory = { mine: catPf, tarzo: catPf, predicto: catPf };
  const r = await runBatch(client, items, { buyer: 'mat', presetForCategory, throttleMs: 0 });
  assert.equal(r.launched, 0);
  assert.equal(client.calls.create.length, 0);
  assert.match(r.results[0].skipped, /Credit preset/);
});


// ---- Sep 2026: compliance filter off by default, per-card geo, competitor image re-host ----

test('compliance filter OFF (default): prohibited keyword is KEPT and flagged, not blocked', async () => {
  const folders = [{ main_keyword: 'Free Phones For Seniors', count: 50 }];
  const adsByKeyword = { 'Free Phones For Seniors': [mkAd('a1', 'x', 'https://g/1.jpg', 'US')] };
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }), { quantity: 5, geoMode: 'competitor' }, { scanImage: null });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].complianceTerm, 'free');
  assert.equal(r.stats.flaggedCompliance, 1);
  assert.equal(r.stats.avoidedCompliance, 0);
  assert.deepEqual(r.blocked, []);
});

test('preview cards carry competitorGeo and start on the launch-wide geo (geoMode null)', async () => {
  const folders = [{ main_keyword: 'Police Impound Suvs', count: 40 }];
  const adsByKeyword = { 'Police Impound Suvs': [mkAd('a1', 'x', 'https://g/1.jpg', 'DE, FR')] };
  const r = await previewBatch(fakeClient({ folders, adsByKeyword }), { quantity: 1, geoMode: 't1en' }, { scanImage: null });
  assert.deepEqual(r.items[0].geo, ['US', 'AU', 'CA', 'GB']);      // launch-wide template
  assert.deepEqual(r.items[0].competitorGeo, ['DE', 'FR']);        // kept for switching back
  assert.equal(r.items[0].geoMode, null);
});

const geoCtx = (geoMode) => ({ opts: { geoMode, retries: 0, retryMs: 0 }, presetFor: PF_ALL, language: 'English - en', feeds: ['mine'] });
const sentCountries = async (item, ctx) => {
  let body; const client = { createAICampaign: async (b) => { body = b; return { processId: 'p' }; } };
  await launchOne(client, { category: 'none', images: [{ id: 'i', URL: 'u' }], ...item }, ctx);
  return body.countries[0];
};

test('launch: a card with its OWN geo wins over the launch-wide template', async () => {
  const c = await sentCountries({ keyword: 'K', geo: ['DE', 'FR'], geoMode: 'custom' }, geoCtx('t1en'));
  assert.deepEqual(c, ['DE', 'FR']);
});

test('launch: a card that follows the launch-wide setting still gets the template (unchanged)', async () => {
  const c = await sentCountries({ keyword: 'K', geo: ['DE', 'FR'], geoMode: null }, geoCtx('t1en'));
  assert.deepEqual(c, ['US', 'AU', 'CA', 'GB']);
});

test('launch: per-card geo with no countries falls back to the card competitor geo', async () => {
  const c = await sentCountries({ keyword: 'K', geo: [], geoMode: 'ai', competitorGeo: ['NZ'] }, geoCtx('t1en'));
  assert.deepEqual(c, ['NZ']);
});

test('competitor IMAGE 1:1 on the New API re-hosts to the file manager first, then launches that URL', async () => {
  const { _clearMediaHostCache } = await import('./launchRunner.js');
  _clearMediaHostCache();
  const uploads = []; const sent = [];
  const client = {
    uploadFileFromUrl: async (a) => { uploads.push(a); return { id: 'f', URL: `https://storage.googleapis.com/file_manager_bucket/${uploads.length}.jpg` }; },
    createPublicAICampaign: async (b) => { sent.push(b); return { processId: 'p' }; },
  };
  const ctx = { opts: { apiVersion: 'v1', creativeMode: 'manual', buyer: 'mat', retries: 0, retryMs: 0 }, presetFor: PF_ALL, language: 'English - en', feeds: ['mine'] };
  const item = { keyword: 'K', category: 'none', geo: ['US'],
    images: [{ URL: 'https://ms-6.adheart.me/a.jpg' }, { URL: 'https://ms-6.adheart.me/v.mp4' }] };   // video on the card is ignored
  const r = await launchOne(client, item, ctx);
  assert.equal(r.ok, true);
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0].url, 'https://ms-6.adheart.me/a.jpg');
  assert.match(uploads[0].filename, /\.jpg$/);
  assert.equal(uploads[0].contentType, undefined);                       // source content-type is used for images
  assert.deepEqual(sent[0].creative, { mode: 'manual', files: [{ URL: 'https://storage.googleapis.com/file_manager_bucket/1.jpg' }] });
  // cached: a second keyword with the same competitor image does not upload again
  await launchOne(client, { ...item, keyword: 'K2' }, ctx);
  assert.equal(uploads.length, 1);
});

test('competitor IMAGE 1:1: upload failure fails that keyword with a clear reason, nothing launched', async () => {
  const { _clearMediaHostCache } = await import('./launchRunner.js');
  _clearMediaHostCache();
  const sent = [];
  const client = {
    uploadFileFromUrl: async () => { const e = new Error('Skalio file upload -> 401: invalid_token'); e.status = 401; throw e; },
    createPublicAICampaign: async (b) => { sent.push(b); return { processId: 'p' }; },
  };
  const ctx = { opts: { apiVersion: 'v1', creativeMode: 'manual', buyer: 'mat', retries: 0, retryMs: 0 }, presetFor: PF_ALL, language: 'English - en', feeds: ['mine'] };
  const r = await launchOne(client, { keyword: 'K', category: 'none', geo: ['US'], images: [{ URL: 'https://g/x.jpg' }] }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.error, /image re-host failed: .*401/);
  assert.equal(sent.length, 0);
});

test('competitor IMAGE 1:1 on the OLD API is untouched (no upload, ads-spy files as before)', async () => {
  let uploads = 0; let body;
  const client = { uploadFileFromUrl: async () => { uploads++; return { URL: 'x' }; }, createAICampaign: async (b) => { body = b; return { processId: 'p' }; } };
  const ctx = { opts: { creativeMode: 'manual', retries: 0, retryMs: 0 }, presetFor: PF_ALL, language: 'English - en', feeds: ['mine'] };
  await launchOne(client, { keyword: 'K', category: 'none', geo: ['US'], images: [{ id: 'i', URL: 'https://g/x.jpg', type: 'image' }] }, ctx);
  assert.equal(uploads, 0);
  assert.equal(body.aiGenerationSettings.manualCreativeFiles[0].URL, 'https://g/x.jpg');
});
