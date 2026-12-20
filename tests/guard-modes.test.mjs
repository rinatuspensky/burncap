import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_SETTINGS,
  DEFAULT_GUARD_MODES,
  normalizeBurnCapSettings,
  saveBurnCapSettings,
  loadBurnCapSettings,
  normalizeGuardModes,
  resolveGuardMode,
  recordGuardEvent,
  readGuardStats24h,
} from '../core/index.mjs';

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-guard-modes-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('guard-modes: defaults are block for all 4 guards and enableModelDiet is false', () => {
  assert.deepEqual(DEFAULT_GUARD_MODES, {
    fileGuard: 'block',
    antiBloatGuard: 'block',
    thrashingGuard: 'block',
    contextGuard: 'block',
  });
  assert.equal(DEFAULT_SETTINGS.enableModelDiet, false);
  const norm = normalizeBurnCapSettings({});
  assert.deepEqual(norm.guardModes, DEFAULT_GUARD_MODES);
  assert.equal(norm.enableModelDiet, false);
  assert.equal(normalizeBurnCapSettings({ enableModelDiet: true }).enableModelDiet, true);
});

test('guard-modes: legacy boolean migration and reverse sync work cleanly', () => {
  const legacy = normalizeBurnCapSettings({
    fileGuardEnabled: false,
    antiBloatGuardEnabled: false,
    thrashingGuardEnabled: true,
  });
  assert.equal(legacy.guardModes.fileGuard, 'off');
  assert.equal(legacy.guardModes.antiBloatGuard, 'off');
  assert.equal(legacy.guardModes.thrashingGuard, 'block');
  assert.equal(legacy.guardModes.contextGuard, 'block');
  assert.equal(legacy.fileGuardEnabled, false);
  assert.equal(legacy.antiBloatGuardEnabled, false);
  assert.equal(legacy.thrashingGuardEnabled, true);

  assert.equal(resolveGuardMode({ antiBloatGuardEnabled: false }, 'antiBloatGuard'), 'off');
  assert.equal(resolveGuardMode({ guardModes: { antiBloatGuard: 'warn' } }, 'antiBloatGuard'), 'warn');
  assert.deepEqual(normalizeGuardModes({ fileGuard: 'invalid' }, { fileGuardEnabled: false }), {
    fileGuard: 'off',
    antiBloatGuard: 'block',
    thrashingGuard: 'block',
    contextGuard: 'block',
  });

  withTempDir((dir) => {
    const sf = path.join(dir, 'settings.json');
    saveBurnCapSettings({ guardModes: { antiBloatGuard: 'warn' } }, sf);
    // Legacy client sending true must NOT clobber 'warn'
    saveBurnCapSettings({ antiBloatGuardEnabled: true }, sf);
    assert.equal(loadBurnCapSettings(sf).guardModes.antiBloatGuard, 'warn');
    // Legacy client sending false turns it 'off'
    saveBurnCapSettings({ antiBloatGuardEnabled: false }, sf);
    assert.equal(loadBurnCapSettings(sf).guardModes.antiBloatGuard, 'off');
    // Sending true when 'off' restores to 'block'
    saveBurnCapSettings({ antiBloatGuardEnabled: true }, sf);
    assert.equal(loadBurnCapSettings(sf).guardModes.antiBloatGuard, 'block');
  });
});

test('guard-modes: event log stores only safe keys, filters 24h window, skips corrupt JSONL, and trims > 128 KB', () => {
  withTempDir((dir) => {
    const eventsFile = path.join(dir, 'events.jsonl');
    const now = 1_750_000_000_000;

    assert.equal(recordGuardEvent({ guard: 'antiBloatGuard', mode: 'warn', action: 'warn', rule: 'large_file' }, { eventsFile, now }), true);
    assert.equal(recordGuardEvent({ guard: 'antiBloatGuard', mode: 'block', action: 'block', rule: 'C:\\secret\\path.ts' }, { eventsFile, now }), true);
    // Old event outside 24h window
    assert.equal(recordGuardEvent({ guard: 'fileGuard', mode: 'warn', action: 'warn', rule: 'large_pdf' }, { eventsFile, now: now - 25 * 3600 * 1000 }), true);
    // Corrupt line should be skipped
    fs.appendFileSync(eventsFile, '{bad json\n', 'utf8');

    const lines = fs.readFileSync(eventsFile, 'utf8').trim().split('\n').slice(0, 2).map((l) => JSON.parse(l));
    assert.deepEqual(Object.keys(lines[0]).sort(), ['action', 'guard', 'mode', 'rule', 'ts']);
    assert.equal(lines[1].rule, 'unknown');

    const stats = readGuardStats24h(eventsFile, now);
    assert.deepEqual(stats.antiBloatGuard, { warn: 1, block: 1 });
    assert.deepEqual(stats.fileGuard, { warn: 0, block: 0 });
    assert.deepEqual(stats.thrashingGuard, { warn: 0, block: 0 });
    assert.deepEqual(stats.contextGuard, { warn: 0, block: 0 });

    // Oversized log > 128 KB trims to <= 500 lines
    const bigLine = JSON.stringify({ ts: now, guard: 'contextGuard', mode: 'warn', action: 'warn', rule: 'context_hard_stop' }) + '\n';
    fs.writeFileSync(eventsFile, bigLine.repeat(1600), 'utf8');
    recordGuardEvent({ guard: 'contextGuard', mode: 'warn', action: 'warn', rule: 'context_hard_stop' }, { eventsFile, now });
    const trimmedLines = fs.readFileSync(eventsFile, 'utf8').trim().split('\n');
    assert.ok(trimmedLines.length <= 500, `expected <= 500 lines, got ${trimmedLines.length}`);
  });
});
