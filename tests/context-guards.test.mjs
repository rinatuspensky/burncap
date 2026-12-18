import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SETTINGS,
  normalizeBurnCapSettings,
  createOutcomeTracker,
  finalizeOutcome,
  aggregateOutcomeMetrics,
} from '../core/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WATCHDOG_PATH = path.resolve(__dirname, '..', 'hooks', 'context-watchdog.mjs');

test('core/settings: defaults earlyCompactMode to strict (110K), modelSwitchGuardEnabled to true, heroUnitMode to usd', () => {
  assert.equal(DEFAULT_SETTINGS.earlyCompactMode, 'strict');
  assert.equal(DEFAULT_SETTINGS.modelSwitchGuardEnabled, true);
  assert.equal(DEFAULT_SETTINGS.heroUnitMode, 'usd');

  const std = normalizeBurnCapSettings({ earlyCompactMode: 'standard', modelSwitchGuardEnabled: false });
  assert.equal(std.earlyCompactMode, 'standard');
  assert.equal(std.modelSwitchGuardEnabled, false);

  const fallback = normalizeBurnCapSettings({ earlyCompactMode: 'invalid' });
  assert.equal(fallback.earlyCompactMode, 'strict');
});

test('context-watchdog: earlyCompactMode strict warns at 115K while standard stays quiet at 115K', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-ec-'));
  const tf = path.join(tmpDir, 'transcript.jsonl');
  const strictSettings = path.join(tmpDir, 'settings-strict.json');
  const stdSettings = path.join(tmpDir, 'settings-std.json');
  fs.writeFileSync(strictSettings, JSON.stringify({ earlyCompactMode: 'strict', chatWarningsEnabled: true }), 'utf8');
  fs.writeFileSync(stdSettings, JSON.stringify({ earlyCompactMode: 'standard', chatWarningsEnabled: true }), 'utf8');

  const lines = [
    JSON.stringify({ type: 'USER_INPUT', step_index: 0, content: '<USER_REQUEST>сделай фичу</USER_REQUEST>' }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 1,
      model: 'gemini-4-neon-medium',
      input_tokens: 15_000,
      cache_read_tokens: 100_000,
      output_tokens: 500,
    }),
    JSON.stringify({ type: 'USER_INPUT', step_index: 2, content: '<USER_REQUEST>продолжай</USER_REQUEST>' }),
  ];
  fs.writeFileSync(tf, lines.join('\n'), 'utf8');

  try {
    const outStrict = JSON.parse(
      execFileSync(process.execPath, [WATCHDOG_PATH], {
        input: JSON.stringify({
          conversationId: `ec-strict-${Date.now()}`,
          transcriptPath: tf,
          lastUserInput: '<USER_REQUEST>продолжай</USER_REQUEST>',
        }),
        env: { ...process.env, BURNCAP_SETTINGS_FILE: strictSettings },
        encoding: 'utf8',
      }),
    );
    const strictMsg = outStrict?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
    assert.ok(strictMsg.includes('110K'), 'strict mode should warn at 115K mentioning 110K');

    const outStd = JSON.parse(
      execFileSync(process.execPath, [WATCHDOG_PATH], {
        input: JSON.stringify({
          conversationId: `ec-std-${Date.now()}`,
          transcriptPath: tf,
          lastUserInput: '<USER_REQUEST>продолжай</USER_REQUEST>',
        }),
        env: { ...process.env, BURNCAP_SETTINGS_FILE: stdSettings },
        encoding: 'utf8',
      }),
    );
    assert.deepEqual(outStd, {}, 'standard mode (140K) must stay quiet at 115K');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('context-watchdog: modelSwitchGuard warns once on 2+ cache-breaking model switches in >60K window and respects toggle', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-ms-'));
  const tf = path.join(tmpDir, 'transcript.jsonl');
  const enabledCfg = path.join(tmpDir, 'settings-on.json');
  const disabledCfg = path.join(tmpDir, 'settings-off.json');
  fs.writeFileSync(enabledCfg, JSON.stringify({ modelSwitchGuardEnabled: true, chatWarningsEnabled: true, earlyCompactMode: 'strict' }), 'utf8');
  fs.writeFileSync(disabledCfg, JSON.stringify({ modelSwitchGuardEnabled: false, chatWarningsEnabled: true, earlyCompactMode: 'strict' }), 'utf8');

  const lines = [
    JSON.stringify({ type: 'USER_INPUT', step_index: 0, content: '<USER_REQUEST>старт</USER_REQUEST>' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 1, model: 'gemini-4-neon-medium', input_tokens: 70_000, cache_read_tokens: 0, output_tokens: 400 }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 2, model: 'gemini-4-hydrogen-low', input_tokens: 55_000, cache_read_tokens: 20_000, output_tokens: 400 }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', step_index: 3, model: 'gemini-4-neon-medium', input_tokens: 60_000, cache_read_tokens: 20_000, output_tokens: 400 }),
    JSON.stringify({ type: 'USER_INPUT', step_index: 4, content: '<USER_REQUEST>дальше</USER_REQUEST>' }),
  ];
  fs.writeFileSync(tf, lines.join('\n'), 'utf8');

  try {
    const convId = `ms-guard-${Date.now()}`;
    const first = JSON.parse(
      execFileSync(process.execPath, [WATCHDOG_PATH], {
        input: JSON.stringify({ conversationId: convId, transcriptPath: tf, lastUserInput: '<USER_REQUEST>дальше</USER_REQUEST>' }),
        env: { ...process.env, BURNCAP_SETTINGS_FILE: enabledCfg },
        encoding: 'utf8',
      }),
    );
    const msg = first?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
    assert.ok(msg.includes('Смена модели сжигает кэш'), 'expected model-switch cache warning');

    const second = JSON.parse(
      execFileSync(process.execPath, [WATCHDOG_PATH], {
        input: JSON.stringify({ conversationId: convId, transcriptPath: tf, lastUserInput: '<USER_REQUEST>ещё</USER_REQUEST>' }),
        env: { ...process.env, BURNCAP_SETTINGS_FILE: enabledCfg },
        encoding: 'utf8',
      }),
    );
    assert.deepEqual(second, {}, 'model-switch warning must be one-shot');

    const disabled = JSON.parse(
      execFileSync(process.execPath, [WATCHDOG_PATH], {
        input: JSON.stringify({ conversationId: `ms-off-${Date.now()}`, transcriptPath: tf, lastUserInput: '<USER_REQUEST>дальше</USER_REQUEST>' }),
        env: { ...process.env, BURNCAP_SETTINGS_FILE: disabledCfg },
        encoding: 'utf8',
      }),
    );
    assert.deepEqual(disabled, {}, 'disabled modelSwitchGuardEnabled must suppress warning');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('outcome-metrics: tracks cacheRebuildUsd without double-counting errorUsd or tier2xOverpayUsd', () => {
  const tracker = createOutcomeTracker();
  // Step 1: $1.00 total, $0.50 overpay2x, $0.30 cacheRebuild, then tool error on same step -> remaining base $0.20 goes to errorUsd
  tracker.recordStep({ stepCost: 1.0, overpay2xUsd: 0.5, cacheRebuildUsd: 0.3 });
  tracker.recordToolError();
  // Step 2: clean step with $0.40 cacheRebuild
  tracker.recordStep({ stepCost: 0.8, overpay2xUsd: 0, cacheRebuildUsd: 0.4 });
  tracker.recordEdit({ filePath: 'src/a.mjs', linesAdded: 20, linesDeleted: 5 });

  const out = finalizeOutcome(tracker, { totalCost: 1.8, userTurns: 2 });
  assert.equal(out.waste.tier2xOverpayUsd, 0.5);
  assert.equal(out.waste.cacheRebuildUsd, 0.7);
  assert.equal(out.waste.cacheRebuildCount, 2);
  assert.equal(out.waste.errorUsd, 0.2);
  assert.equal(out.waste.totalUsd, 1.4);

  const agg = aggregateOutcomeMetrics([{ outcome: out, cost: 1.8 }]);
  assert.equal(agg.waste.cacheRebuildUsd, 0.7);
  assert.equal(agg.waste.cacheRebuildCount, 2);
});
