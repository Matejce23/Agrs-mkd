import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCampaign } from './ruleEngine.js';

const ctx = { now: new Date('2026-06-03T18:00:00Z'), timezone: 'Europe/Skopje' };
const day = (roi, cost) => ({ date: 'd', roi, cost, net_profit: cost * (roi / 100) });
const camp = (o) => ({ campaignId: 'x', adSetId: 'a', name: 'n', status: 'ACTIVE', ...o });

test('69-day winner on a weak day -> HOLD (below 30% scale bar)', () => {
  const c = camp({ budget: 13, targetRoas: 1.0, daysRunning: 69 });
  const d = [day(10.56, 10.4), day(53.57, 12.3), day(44.19, 13.7), day(12.73, 14.2),
    day(41.65, 12.8), day(13.66, 11.7), day(26.45, 10.4), day(13.85, 11.4)];
  const s = evaluateCampaign(c, d, ctx);
  assert.equal(s.action, 'monitor');
  assert.match(s.reason, /scale bar/);
});

test('Modest scale at 30% ROI: $5 -> $10, Target ROAS 50% -> 60%', () => {
  const s = evaluateCampaign(camp({ budget: 5, targetRoas: 0.5, daysRunning: 2 }), [day(35, 4.5), day(40, 5)], ctx);
  assert.equal(s.action, 'push');
  assert.equal(s.proposed.budget, 10);
  assert.equal(s.proposed.targetRoas, 0.6);
});

test('Aggressive scale at >=40% ROI: $5 -> $15', () => {
  const s = evaluateCampaign(camp({ budget: 5, targetRoas: 0.6, daysRunning: 2 }), [day(45, 4.5), day(40, 5)], ctx);
  assert.equal(s.action, 'push');
  assert.equal(s.proposed.budget, 15);
  assert.equal(s.mode, 'aggressive');
});

test('$3 modest scale -> $8', () => {
  const s = evaluateCampaign(camp({ budget: 3, targetRoas: 0.5, daysRunning: 2 }), [day(32, 2.7), day(35, 3)], ctx);
  assert.equal(s.proposed.budget, 8);
});

test('KILL: $1 spent with -100% ROI', () => {
  assert.equal(evaluateCampaign(camp({ budget: 5, targetRoas: 0.5, daysRunning: 1 }), [day(-100, 1.5)], ctx).action, 'close');
});

test('KILL: $2+ spent with -50% ROI', () => {
  assert.equal(evaluateCampaign(camp({ budget: 5, targetRoas: 0.5, daysRunning: 2 }), [day(-60, 2.5), day(-40, 2)], ctx).action, 'close');
});

test('KILL: 4 days stuck at breakeven (no traction)', () => {
  const s = evaluateCampaign(camp({ budget: 5, targetRoas: 0.5, daysRunning: 4 }), [day(3, 5), day(4, 5), day(2, 5), day(5, 5)], ctx);
  assert.equal(s.action, 'close');
  assert.match(s.reason, /traction/);
});

test('REDUCE / CLOSE on consecutive losing days', () => {
  const s = evaluateCampaign(camp({ budget: 20, targetRoas: 1.0, daysRunning: 3 }), [day(-10, 20), day(-15, 20), day(-12, 20)], ctx);
  assert.ok(['reduce', 'close'].includes(s.action));
});

test('RAISE_TROAS when spending but profit thin (<10%)', () => {
  const s = evaluateCampaign(camp({ budget: 13, targetRoas: 1.0, daysRunning: 3 }), [day(7, 12), day(8, 12), day(6, 12)], ctx);
  assert.equal(s.action, 'raise_troas');
  assert.equal(s.proposed.targetRoas, 1.1);
});

test('Underspending proven winner -> monitor', () => {
  const s = evaluateCampaign(camp({ budget: 13, targetRoas: 1.1, daysRunning: 40 }), [day(40, 4), day(45, 5), day(38, 5), day(41, 5)], ctx);
  assert.equal(s.action, 'monitor');
  assert.match(s.reason, /spending/);
});

test('Paused campaigns are not optimized', () => {
  assert.equal(evaluateCampaign(camp({ status: 'Permanently Off', budget: 5, targetRoas: 0.5, daysRunning: 8 }), [day(-90, 5)], ctx).action, 'monitor');
});
