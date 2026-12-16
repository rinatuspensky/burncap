import test from 'node:test';
import assert from 'node:assert/strict';
import { MS_5H, MS_7D, getModelPool, resolvePoolWindows } from '../core/quota-windows.mjs';

const H = 3600 * 1000;
const D = 24 * H;
const T0 = Date.UTC(2026, 11, 10, 12, 0, 0); // 2026-12-10 12:00 UTC

test('quota-windows: active calibrated window tracks only steps after calibratedAt (immune to rolling drop-off)', () => {
  const calibratedAt = T0;
  const resetAt = T0 + 3 * H;
  const nowMs = T0 + 2 * H;

  const { pools, calibrationChanged } = resolvePoolWindows({
    steps: [
      // Old step that would fall out of a rolling 5h window (4h before T0 = 6h before nowMs)
      { effMs: T0 - 4 * H, baseModel: 'gemini-3-pro', stepQuota: 50 },
      // Step after calibration: 15 units out of 150 = +10%
      { effMs: T0 + 30 * 60 * 1000, baseModel: 'gemini-3-pro', stepQuota: 15 },
    ],
    poolCalibration: {
      gemini: {
        '5h': { usedPct: 30, base: 50, resetAt, calibratedAt },
      },
    },
    quotaLimits: { window5h: 150, window7d: 1000, claudeWindow7d: 1000 },
    nowMs,
  });

  assert.equal(calibrationChanged, false);
  assert.equal(pools.gemini['5h'].usedPct, 40); // 30% + 10%, did NOT lose calibration when old step dropped out
  assert.equal(pools.gemini['5h'].resetAt, resetAt);
  assert.equal(pools.gemini['5h'].rolledOver, false);
});

test('quota-windows: 7d window auto-rolls forward on fixed 7d cadence and excludes previous week steps', () => {
  const oldResetAt = T0;
  const nowMs = T0 + 2 * D; // 2 days into the new weekly window

  const { pools, updatedCalibration, calibrationChanged } = resolvePoolWindows({
    steps: [
      // Previous week's heavy usage (1 day before reset) — MUST NOT leak into the new week
      { effMs: oldResetAt - 1 * D, baseModel: 'gemini-3-pro', stepQuota: 400 },
      // New week usage (1 day after reset): 100 units out of 1000 = 10%
      { effMs: oldResetAt + 1 * D, baseModel: 'gemini-3-pro', stepQuota: 100 },
    ],
    poolCalibration: {
      gemini: {
        '7d': { usedPct: 80, base: 400, resetAt: oldResetAt, calibratedAt: oldResetAt - 2 * D },
      },
    },
    quotaLimits: { window5h: 150, window7d: 1000, claudeWindow7d: 1000 },
    nowMs,
  });

  assert.equal(calibrationChanged, true);
  assert.equal(pools.gemini['7d'].rolledOver, true);
  assert.equal(pools.gemini['7d'].usedPct, 10);
  assert.equal(pools.gemini['7d'].usedQuota, 100);
  assert.equal(pools.gemini['7d'].resetAt, oldResetAt + MS_7D);
  assert.equal(updatedCalibration.gemini['7d'].resetAt, oldResetAt + MS_7D);
  assert.equal(updatedCalibration.gemini['7d'].calibratedAt, oldResetAt);
  assert.equal(updatedCalibration.gemini['7d'].usedPct, 0);
});

test('quota-windows: 7d window advances cleanly across multiple missed weeks', () => {
  const oldResetAt = T0;
  const nowMs = T0 + 16 * D; // 2 weeks + 2 days later

  const { pools, updatedCalibration } = resolvePoolWindows({
    steps: [{ effMs: T0 + 15 * D, baseModel: 'claude-sonnet-4', stepQuota: 50 }],
    poolCalibration: {
      claude: {
        '7d': { usedPct: 90, base: 500, resetAt: oldResetAt, calibratedAt: oldResetAt - D },
      },
    },
    quotaLimits: { window5h: 150, window7d: 1000, claudeWindow7d: 1000 },
    nowMs,
  });

  assert.equal(pools.claude['7d'].resetAt, oldResetAt + 3 * MS_7D);
  assert.equal(pools.claude['7d'].windowStart, oldResetAt + 2 * MS_7D);
  assert.equal(pools.claude['7d'].usedPct, 5);
  assert.equal(updatedCalibration.claude['7d'].resetAt, oldResetAt + 3 * MS_7D);
});

test('quota-windows: 5h window goes idle at 0% after resetAt and auto-starts on first new step', () => {
  const oldResetAt = T0;

  // 1) 10 minutes after reset, no new activity yet -> idle 0%, old steps excluded, anchor kept
  const idleRes = resolvePoolWindows({
    steps: [{ effMs: oldResetAt - 1 * H, baseModel: 'gemini-3-pro', stepQuota: 90 }],
    poolCalibration: {
      gemini: {
        '5h': { usedPct: 60, base: 90, resetAt: oldResetAt, calibratedAt: oldResetAt - 2 * H },
      },
    },
    quotaLimits: { window5h: 150, window7d: 1000, claudeWindow7d: 1000 },
    nowMs: oldResetAt + 10 * 60 * 1000,
  });

  assert.equal(idleRes.pools.gemini['5h'].usedPct, 0);
  assert.equal(idleRes.pools.gemini['5h'].usedQuota, 0);
  assert.equal(idleRes.pools.gemini['5h'].idle, true);
  assert.equal(idleRes.pools.gemini['5h'].resetAt, 0);
  assert.equal(idleRes.updatedCalibration.gemini['5h'].resetAt, oldResetAt);

  // 2) User sends a message at T0 + 20m -> new 5h window starts automatically [T0+20m, T0+5h20m)
  const firstNewStepMs = oldResetAt + 20 * 60 * 1000;
  const activeRes = resolvePoolWindows({
    steps: [
      { effMs: oldResetAt - 1 * H, baseModel: 'gemini-3-pro', stepQuota: 90 },
      { effMs: firstNewStepMs, baseModel: 'gemini-3-pro', stepQuota: 15 },
      { effMs: firstNewStepMs + 10 * 60 * 1000, baseModel: 'gemini-3-pro', stepQuota: 15 },
    ],
    poolCalibration: idleRes.updatedCalibration,
    quotaLimits: { window5h: 150, window7d: 1000, claudeWindow7d: 1000 },
    nowMs: firstNewStepMs + 30 * 60 * 1000,
  });

  assert.equal(activeRes.calibrationChanged, true);
  assert.equal(activeRes.pools.gemini['5h'].idle, false);
  assert.equal(activeRes.pools.gemini['5h'].usedQuota, 30);
  assert.equal(activeRes.pools.gemini['5h'].usedPct, 20); // 30 / 150 = 20%
  assert.equal(activeRes.pools.gemini['5h'].resetAt, firstNewStepMs + MS_5H);
  assert.equal(activeRes.updatedCalibration.gemini['5h'].resetAt, firstNewStepMs + MS_5H);
  assert.equal(activeRes.updatedCalibration.gemini['5h'].calibratedAt, firstNewStepMs);
});

test('quota-windows: getModelPool classifies gemini/neon/hydrogen/carbon vs claude/gpt', () => {
  assert.equal(getModelPool('Gemini 4 Neon'), 'gemini');
  assert.equal(getModelPool('Hydrogen (Med)'), 'gemini');
  assert.equal(getModelPool('claude-sonnet-4-5'), 'claude');
  assert.equal(getModelPool('gpt-5'), 'claude');
});

test('quota-windows: claude pool uses separate claudeWindow5h/claudeWindow7d limits', () => {
  const nowMs = Date.UTC(2026, 3, 10, 12, 0, 0);
  const res = resolvePoolWindows({
    steps: [
      { effMs: nowMs - 10 * 60 * 1000, baseModel: 'Claude Sonnet 5.5', stepQuota: 7 },
      { effMs: nowMs - 10 * 60 * 1000, baseModel: 'Gemini 4 Hydrogen', stepQuota: 15 },
    ],
    poolCalibration: {},
    quotaLimits: { window5h: 150, window7d: 1000, claudeWindow5h: 14, claudeWindow7d: 50 },
    nowMs,
  });

  assert.equal(res.pools.claude['5h'].usedPct, 50); // 7 / 14 = 50%
  assert.equal(res.pools.claude['7d'].usedPct, 14); // 7 / 50 = 14%
  assert.equal(res.pools.gemini['5h'].usedPct, 10); // 15 / 150 = 10%
  assert.equal(res.pools.gemini['7d'].usedPct, 1.5); // 15 / 1000 = 1.5%
});
