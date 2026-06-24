// Background AI-launch jobs (in-memory, per user).
//
// Why: a launch of 100-300 campaigns takes many minutes; holding one HTTP request
// open that long hits the proxy timeout (524). Instead the launch endpoint enqueues
// here and returns instantly; this fires the campaigns in the background with bounded
// concurrency and tracks progress, which the UI polls.
//
// Persistence: in-memory only. It survives tab close / refresh (the server keeps the
// job), but NOT a server restart (a deploy/crash stops an in-flight job — by design).
// Merge: a new launch while one is running APPENDS to that job (total grows).

import { launchOne } from './launchRunner.js';
import { runExpansionTask } from './expansionRun.js';

// Unified runner: AI-Expansion items (item.__expand) run an expansion task; everything else is a normal
// AI-launch. ONE dispatcher means expansion + launch share a buyer's job without the merge overwriting
// each other's runner — so firing expansions while a competitor launch runs just appends to the batch.
const defaultLaunchOne = (client, item, ctx) => (item && item.__expand) ? runExpansionTask(client, item) : launchOne(client, item, ctx);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CONCURRENCY = Math.max(1, Number(process.env.LAUNCH_CONCURRENCY) || 6);
const STAGGER = Number(process.env.LAUNCH_THROTTLE_MS ?? 150);          // ms between starts per worker
const DONE_TTL = Number(process.env.LAUNCH_JOB_TTL_MS) || 300000;       // keep a finished job 5 min for the UI

const jobs = new Map(); // username -> job

const emptyCounts = () => ({ none: 0, credit: 0, employment: 0, housing: 0 });

const feedsOf = (ctx) => Math.max(1, (ctx?.feeds?.length) || 1);
const langsOf = (ctx) => Math.max(1, (ctx?.languages?.length) || 1);
// Real campaigns per preview item = feeds × target languages (each launches its own campaign).
const unitsOf = (ctx) => feedsOf(ctx) * langsOf(ctx);

function publicView(j) {
  const remaining = j.queue.reduce((s, q) => s + ((Array.isArray(q.item.launchFeeds) ? q.item.launchFeeds.length : feedsOf(q.ctx)) * langsOf(q.ctx)), 0);   // campaigns still queued (per-item feeds)
  return {
    id: j.id, status: j.status, total: j.total, launched: j.launched, failed: j.failed,
    skipped: j.skipped, remaining, processed: j.launched + j.failed + j.skipped,
    categoryCounts: j.categoryCounts, startedAt: j.startedAt, finishedAt: j.finishedAt,
    results: j.results.slice(-60),
  };
}

export function getActiveJob(username) {
  const j = jobs.get(username);
  return j ? publicView(j) : null;
}

/**
 * Enqueue a launch batch. If a job is already running for this user, the items are
 * appended (merged) into it; otherwise a new job starts.
 * @param items  array of preview items (keyword, category, images, fixCreatives, geo)
 * @param ctx    launchOne context: { opts, presetFor, language, feeds }
 * @param hooks  { onFailed(keyword), onDone(jobView) }
 * @param runner injectable launcher (defaults to launchOne) — for tests
 */
export function enqueueLaunch(username, client, items, ctx, hooks = {}, runner = defaultLaunchOne, options = {}) {
  let job = jobs.get(username);
  if (!job || job.status !== 'running') {
    job = {
      id: `job_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, username,
      status: 'running', total: 0, launched: 0, failed: 0, skipped: 0,
      results: [], categoryCounts: emptyCounts(),
      startedAt: new Date().toISOString(), finishedAt: null,
      queue: [], active: 0, client, hooks, runner, concurrency: CONCURRENCY,
    };
    jobs.set(username, job);
  }
  job.client = client; job.hooks = hooks; job.runner = runner;   // refresh (token/hooks may change)
  if (options.concurrency) job.concurrency = Math.max(1, Math.min(Number(options.concurrency), 20)); // live control
  // total = real campaigns. With per-feed launch counts, each item may go to a SUBSET of feeds
  // (item.launchFeeds), so count per item rather than items × all-feeds.
  const langs = langsOf(ctx);
  for (const item of items) {
    job.queue.push({ item, ctx });
    const nf = Array.isArray(item.launchFeeds) ? item.launchFeeds.length : feedsOf(ctx);
    job.total += nf * langs;
  }
  pump(job);
  return job.id;
}

function pump(job) {
  const cap = job.concurrency || CONCURRENCY;
  const want = Math.min(cap, job.queue.length) - job.active;
  for (let i = 0; i < want; i++) { job.active++; worker(job); }
}

async function worker(job) {
  while (job.queue.length) {
    if (job.active > (job.concurrency || CONCURRENCY)) break; // shed workers if the cap was lowered live
    const { item, ctx } = job.queue.shift();
    const units = (Array.isArray(item.launchFeeds) ? item.launchFeeds.length : feedsOf(ctx)) * langsOf(ctx);   // per-item feeds (per-feed launch counts)
    if (STAGGER) await sleep(STAGGER);
    // Per-campaign progress: launchOne calls onCampaign() as EACH (language × feed-group) submits,
    // so the bar ticks up live instead of jumping when the whole keyword finishes. We clone ctx per
    // item so concurrent workers don't share the callback. Counts added here are reconciled below so
    // runners that DON'T call onCampaign (e.g. tests) still get the full amount once.
    let incLaunched = 0, incFailed = 0;
    const itemCtx = { ...ctx, onCampaign: (l = 0, f = 0) => { incLaunched += l; incFailed += f; job.launched += l; job.failed += f; } };
    let res;
    try { res = await job.runner(job.client, item, itemCtx); }
    catch (e) { res = { keyword: item.keyword, category: item.category || 'none', ok: false, error: e.message }; }
    job.results.push(res);
    // Count REAL campaigns (feeds × languages). campaignsLaunched/Total come from launchOne; fall back to units.
    const total = res.campaignsTotal ?? units;
    if (res.skipped) { job.skipped += total; }
    else {
      const launched = res.campaignsLaunched ?? (res.ok ? total : 0);
      const failed = Math.max(0, total - launched);
      // Add only what onCampaign didn't already count (normally 0; full amount if it wasn't used).
      job.launched += Math.max(0, launched - incLaunched);
      job.failed += Math.max(0, failed - incFailed);
      if (launched > 0) { const c = res.category || 'none'; job.categoryCounts[c] = (job.categoryCounts[c] || 0) + 1; }
    }
    if (!res.ok && job.hooks?.onFailed) { try { job.hooks.onFailed(item.sourceKey || item.keyword); } catch { /* */ } }
    // Capture manual-article landing URLs as each campaign completes (NOT via onDone, which only
    // sees the last 60 results) so Auto Open Articles can warm them later.
    if (res.ok && res.warmArticles?.length && job.hooks?.onWarmArticles) { try { job.hooks.onWarmArticles(res.warmArticles); } catch { /* */ } }
  }
  job.active--;
  if (job.active === 0 && job.queue.length === 0) finish(job);
}

function finish(job) {
  if (job.status !== 'running') return;
  job.status = 'done';
  job.finishedAt = new Date().toISOString();
  if (job.hooks?.onDone) { try { job.hooks.onDone(publicView(job)); } catch { /* */ } }
  const t = setTimeout(() => { if (jobs.get(job.username) === job) jobs.delete(job.username); }, DONE_TTL);
  if (t.unref) t.unref();   // don't keep the process alive just for cleanup
}

export function _clearJobs() { jobs.clear(); }   // tests
