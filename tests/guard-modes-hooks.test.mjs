import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_GUARD_MODES,
  recordGuardEvent,
  readGuardStats24h,
} from '../core/index.mjs';
import { evaluateReadFileGuard, evaluateSqlGuard } from '../hooks/token-guard.mjs';
import { handleThrashingPreTool, handleThrashingPreInvocation } from '../hooks/thrashing-guard.mjs';
import { createHudServer } from '../sidecars/hud/server.mjs';
import { buildHudJsBundle } from '../sidecars/hud/assets-handler.mjs';

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-guard-hooks-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('token-guard: warn mode allows without blocking and logs events; parses string and snake_case line ranges', () => {
  const defaultCfg = {
    fileGuardEnabled: true,
    antiBloatGuardEnabled: true,
    maxPdfMb: 2,
    maxMediaMb: 5,
    lang: 'ru',
  };
  withTempDir((dir) => {
    const eventsFile = path.join(dir, 'events.jsonl');
    const bigFile = path.join(dir, 'big.ts');
    fs.writeFileSync(bigFile, Array.from({ length: 600 }, (_, i) => `export const line_${i} = "${'x'.repeat(30)}";`).join('\n'));
    const pdf = path.join(dir, 'report.pdf');
    fs.writeFileSync(pdf, Buffer.alloc(3 * 1024 * 1024));

    assert.equal(evaluateReadFileGuard({ Path: bigFile, StartLine: '1', EndLine: '250' }, defaultCfg, { eventsFile }).decision, 'allow');
    assert.equal(evaluateReadFileGuard({ Path: bigFile, start_line: 1, end_line: 250 }, defaultCfg, { eventsFile }).decision, 'allow');
    assert.equal(evaluateReadFileGuard({ Path: bigFile, StartLine: 'abc', EndLine: '250' }, defaultCfg, { eventsFile }).decision, 'deny');
    assert.equal(evaluateReadFileGuard({ Path: bigFile, StartLine: '1', EndLine: '400' }, defaultCfg, { eventsFile }).decision, 'deny');

    const warnCfg = {
      ...defaultCfg,
      guardModes: { fileGuard: 'warn', antiBloatGuard: 'warn', thrashingGuard: 'block', contextGuard: 'block' },
    };
    assert.equal(evaluateReadFileGuard({ Path: pdf }, warnCfg, { eventsFile }).decision, 'allow');
    assert.equal(evaluateReadFileGuard({ Path: bigFile }, warnCfg, { eventsFile }).decision, 'allow');
    assert.equal(
      evaluateSqlGuard({ ServerName: 'main', Arguments: { query: 'SELECT * FROM orders LIMIT 5' } }, warnCfg, { eventsFile }).decision,
      'allow',
    );

    const stats = readGuardStats24h(eventsFile);
    assert.equal(stats.fileGuard.warn, 1);
    assert.equal(stats.antiBloatGuard.warn, 2);
    assert.equal(stats.antiBloatGuard.block, 2);
  });
});

test('thrashing-guard: warn mode never denies/force_asks, appends soft warning and logs events', () => {
  withTempDir((dir) => {
    const stateFile = path.join(dir, 'state.json');
    const eventsFile = path.join(dir, 'events.jsonl');
    const convId = 'conv-warn-mode';
    const warnCfg = {
      lang: 'ru',
      guardModes: { fileGuard: 'block', antiBloatGuard: 'block', thrashingGuard: 'warn', contextGuard: 'block' },
    };
    const editInput = { conversation_id: convId, tool_name: 'edit_file', tool_input: { Path: '/repo/src/x.ts' } };

    for (let i = 0; i < 5; i++) {
      const res = handleThrashingPreTool(editInput, { settings: warnCfg, stateFile, eventsFile });
      assert.equal(res.decision, 'allow');
    }
    const stats = readGuardStats24h(eventsFile);
    assert.equal(stats.thrashingGuard.warn, 2);
    assert.equal(stats.thrashingGuard.block, 0);

    const preInv = handleThrashingPreInvocation({ conversation_id: convId }, { settings: warnCfg, stateFile });
    assert.equal(preInv.injectSteps?.length, 1);
    assert.match(preInv.injectSteps[0].content, /x\.ts/);
  });
});

test('server: /api/settings exposes guardModes, enableModelDiet, guardStats24h and bundles settings-panel.js', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-gm-srv-'));
  const settingsPath = path.join(dir, 'settings.json');
  const guardEventsPath = path.join(dir, 'events.jsonl');
  recordGuardEvent({ guard: 'thrashingGuard', mode: 'warn', action: 'warn', rule: 'file_edit_diagnose' }, { eventsFile: guardEventsPath });
  recordGuardEvent({ guard: 'thrashingGuard', mode: 'block', action: 'block', rule: 'file_edit_hard' }, { eventsFile: guardEventsPath });

  const bundle = buildHudJsBundle(path.resolve('sidecars', 'hud', 'assets'));
  assert.match(bundle, /\/\/ --- settings-panel\.js ---/);

  const srv = createHudServer({ port: 0, settingsPath, guardEventsPath, allowNoAuth: true, liveQuotaFetcher: async () => null });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const base = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const s1 = await (await fetch(`${base}/api/settings`)).json();
  assert.equal(s1.settings.enableModelDiet, false);
  assert.deepEqual(s1.settings.guardModes, DEFAULT_GUARD_MODES);
  assert.deepEqual(s1.guardStats24h.thrashingGuard, { warn: 1, block: 1 });

  const s2 = await (await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guardModes: { antiBloatGuard: 'warn' }, enableModelDiet: true }),
  })).json();
  assert.equal(s2.ok, true);
  assert.equal(s2.settings.guardModes.antiBloatGuard, 'warn');
  assert.equal(s2.settings.antiBloatGuardEnabled, true);
  assert.equal(s2.settings.enableModelDiet, true);
});
