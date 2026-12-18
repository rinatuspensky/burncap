import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getStepTieredInfo,
  buildTierThresholdSpans,
  buildOverageSegments,
  isCostlyModelSwitch,
  detectCostSpikes,
  detectContextSpikes,
  buildStallSpans,
  msToChartPct,
} from '../sidecars/hud/assets/js/chart-burn.js';

test('Hydrogen High over 200K produces NO threshold span and NO red overage cap, even when followed by Neon Med', () => {
  const pts = [
    { modelId: 'gemini-4-hydrogen-high', tierMult: 1, win: 120000 },
    { modelId: 'gemini-4-hydrogen-high', tierMult: 1, win: 210000 },
    { modelId: 'gemini-4-hydrogen-high', tierMult: 1, win: 228300 },
    { modelId: 'gemini-4-neon-medium', tierMult: 2, tierThreshold: 200000, win: 55000, compacted: true },
    { modelId: 'gemini-4-neon-medium', tierMult: 2, tierThreshold: 200000, win: 66000 },
  ];

  const { spans, distinctThresholds } = buildTierThresholdSpans(pts);
  assert.equal(spans.length, 1);
  assert.deepEqual(spans[0], { start: 3, end: 4, threshold: 200000, mult: 2 });
  assert.equal(distinctThresholds.length, 1);
  assert.equal(distinctThresholds[0].threshold, 200000);

  const xAt = (i) => (i / (pts.length - 1)) * 1000;
  const yLeft = (v) => 290 - (v / 250000) * 272;
  const overage = buildOverageSegments(pts, xAt, yLeft, 1000);
  assert.equal(overage.hasOverage, false);
  assert.equal(overage.fillPaths.length, 0);
  assert.equal(overage.strokePaths.length, 0);
});

test('Neon Med crossing 200K produces exact red overage fill & stroke only on overage interval', () => {
  const pts = [
    { modelId: 'gemini-4-neon-medium', tierMult: 2, tierThreshold: 200000, win: 180000 },
    { modelId: 'gemini-4-neon-medium', tierMult: 2, tierThreshold: 200000, win: 220000 },
    { modelId: 'gemini-4-neon-medium', tierMult: 2, tierThreshold: 200000, win: 240000 },
    { modelId: 'gemini-4-neon-medium', tierMult: 2, tierThreshold: 200000, win: 160000, compacted: true },
  ];

  const xAt = (i) => (i / (pts.length - 1)) * 1000;
  const yLeft = (v) => 290 - (v / 260000) * 272;
  const overage = buildOverageSegments(pts, xAt, yLeft, 1000);

  assert.equal(overage.hasOverage, true);
  assert.equal(overage.fillPaths.length, 1);
  assert.equal(overage.strokePaths.length, 1);
  assert.ok(overage.fillPaths[0].startsWith('M166.7,'));
  assert.ok(overage.fillPaths[0].endsWith(' Z'));
});

test('Switching from Hydrogen (220K) to Neon (225K) starts red overage only on Neon', () => {
  const pts = [
    { modelId: 'gemini-4-hydrogen-high', tierMult: 1, win: 220000 },
    { modelId: 'gemini-4-neon-medium', tierMult: 2, tierThreshold: 200000, win: 225000 },
    { modelId: 'gemini-4-neon-medium', tierMult: 2, tierThreshold: 200000, win: 245000 },
  ];

  const xAt = (i) => (i / (pts.length - 1)) * 1000;
  const yLeft = (v) => 290 - (v / 260000) * 272;
  const overage = buildOverageSegments(pts, xAt, yLeft, 1000);

  assert.equal(overage.hasOverage, true);
  assert.equal(overage.fillPaths.length, 1);
  assert.ok(overage.fillPaths[0].startsWith('M500.0,'));
});

test('getStepTieredInfo falls back cleanly by modelId without leaking other models', () => {
  assert.deepEqual(getStepTieredInfo({ modelId: 'gemini-4-hydrogen-high' }), { threshold: 0, mult: 1 });
  assert.deepEqual(getStepTieredInfo({ modelId: 'gemini-4-neon-medium' }), { threshold: 200000, mult: 2 });
  assert.deepEqual(getStepTieredInfo({ modelId: 'claude-haiku-5-5' }), { threshold: 100000, mult: 5 });
  assert.deepEqual(getStepTieredInfo({ modelId: 'gpt-5.3-codex' }), { threshold: 272000, mult: 2 });
});

test('detects costly model switches, cost spikes, context spikes, and stall spans', () => {
  const pts = [
    { idx: 1, win: 30000, inp: 30000, stepCost: 0.05, cumCost: 0.05 },
    { idx: 2, win: 65000, inp: 35000, inpSpike: true, stepCost: 0.08, cumCost: 0.13, error: true },
    { idx: 3, win: 90000, inp: 25000, stepCost: 0.30, cumCost: 0.43, switched: true, cacheRebuildUsd: 0.18, error: true },
    { idx: 4, win: 95000, inp: 5000, stepCost: 0.04, cumCost: 0.47, rework: true },
    { idx: 5, win: 215000, inp: 120000, inpSpike: true, stepCost: 0.45, cumCost: 0.92, overpayUsd: 0.22 },
  ];

  assert.equal(isCostlyModelSwitch(pts[2]), true);
  assert.equal(isCostlyModelSwitch({ switched: true, cacheRebuildUsd: 0, inpCacheRebuild: 2000 }), false);

  const costSpikes = detectCostSpikes(pts);
  assert.equal(costSpikes.length, 2);
  assert.equal(costSpikes[0].i, 2);
  assert.equal(costSpikes[0].reason, 'rebuild');
  assert.equal(costSpikes[1].i, 4);
  assert.equal(costSpikes[1].reason, 'overpay');

  const ctxSpikes = detectContextSpikes(pts);
  assert.ok(ctxSpikes.some((s) => s.i === 1));
  assert.ok(ctxSpikes.some((s) => s.i === 4));

  const stalls = buildStallSpans(pts);
  assert.deepEqual(stalls, [
    { start: 1, end: 2, kind: 'error', count: 2 },
    { start: 3, end: 3, kind: 'rework', count: 1 },
  ]);
});

test('msToChartPct maps background timestamp onto step-index axis accurately', () => {
  const pts = [
    { ts: '2026-12-18T18:48:00Z' },
    { ts: '2026-12-18T18:58:00Z' },
    { ts: '2026-12-18T19:00:00Z' },
    { ts: '2026-12-18T19:02:00Z' },
    { ts: '2026-12-18T19:12:00Z' },
  ];
  // 18:59:00 is halfway between step 1 (25%) and step 2 (50%) -> 37.5%
  const pct = msToChartPct(Date.parse('2026-12-18T18:59:00Z'), pts);
  assert.equal(Number(pct.toFixed(1)), 37.5);
});
