import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateTokenGuard, evaluateReadFileGuard, evaluateSqlGuard } from '../hooks/token-guard.mjs';

const DEFAULT_CFG = {
  fileGuardEnabled: true,
  antiBloatGuardEnabled: true,
  maxPdfMb: 2,
  maxMediaMb: 5,
  lang: 'ru',
};

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-token-guard-'));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('token-guard: blocks whole-file read > 20 KB without StartLine..EndLine', () => {
  withTempDir((dir) => {
    const bigFile = path.join(dir, 'big.ts');
    fs.writeFileSync(bigFile, Array.from({ length: 600 }, (_, i) => `export const line_${i} = "${'x'.repeat(30)}";`).join('\n'));

    const denied = evaluateReadFileGuard({ Path: bigFile }, DEFAULT_CFG);
    assert.equal(denied.decision, 'deny');
    assert.match(denied.reason, /burncap-anti-bloat/);

    const allowed = evaluateReadFileGuard({ Path: bigFile, StartLine: 1, EndLine: 120 }, DEFAULT_CFG);
    assert.equal(allowed.decision, 'allow');

    const disabled = evaluateReadFileGuard({ Path: bigFile }, { ...DEFAULT_CFG, antiBloatGuardEnabled: false });
    assert.equal(disabled.decision, 'allow');
  });
});

test('token-guard: asks confirmation for heavy PDF and media files', () => {
  withTempDir((dir) => {
    const pdf = path.join(dir, 'report.pdf');
    fs.writeFileSync(pdf, Buffer.alloc(3 * 1024 * 1024));

    const asked = evaluateReadFileGuard({ Path: pdf }, DEFAULT_CFG);
    assert.equal(asked.decision, 'force_ask');
    assert.match(asked.reason, /report\.pdf/);

    const allowedIfHigherLimit = evaluateReadFileGuard({ Path: pdf }, { ...DEFAULT_CFG, maxPdfMb: 5 });
    assert.equal(allowedIfHigherLimit.decision, 'allow');

    const allowedIfDisabled = evaluateReadFileGuard({ Path: pdf }, { ...DEFAULT_CFG, fileGuardEnabled: false });
    assert.equal(allowedIfDisabled.decision, 'allow');
  });
});

test('token-guard: blocks raw step dumps and minified single-line JSON', () => {
  withTempDir((dir) => {
    const dumpDir = path.join(dir, '.system_generated', 'steps', '12');
    fs.mkdirSync(dumpDir, { recursive: true });
    const dumpFile = path.join(dumpDir, 'output.txt');
    fs.writeFileSync(dumpFile, 'line\n'.repeat(300));

    const deniedDump = evaluateReadFileGuard({ Path: dumpFile }, DEFAULT_CFG);
    assert.equal(deniedDump.decision, 'deny');

    const allowedNarrowDump = evaluateReadFileGuard({ Path: dumpFile, StartLine: 1, EndLine: 80 }, DEFAULT_CFG);
    assert.equal(allowedNarrowDump.decision, 'allow');

    const minJson = path.join(dir, 'payload.json');
    fs.writeFileSync(minJson, JSON.stringify({ items: Array.from({ length: 400 }, (_, i) => ({ id: i, v: 'a'.repeat(40) })) }));

    const deniedMinJson = evaluateReadFileGuard({ Path: minJson, StartLine: 1, EndLine: 10 }, DEFAULT_CFG);
    assert.equal(deniedMinJson.decision, 'deny');
    assert.match(deniedMinJson.reason, /burncap-anti-bloat/);
  });
});

test('token-guard: blocks SQL SELECT * and unbounded SELECT, allows explicit LIMIT <= 50 and COUNT(*)', () => {
  const star = evaluateSqlGuard({ ServerName: 'main', Arguments: { query: 'SELECT * FROM orders LIMIT 10' } }, DEFAULT_CFG);
  assert.equal(star.decision, 'deny');
  assert.match(star.reason, /SELECT \*/);

  const unbounded = evaluateSqlGuard({ ServerName: 'main', Arguments: { query: 'SELECT id, status FROM orders' } }, DEFAULT_CFG);
  assert.equal(unbounded.decision, 'deny');

  const tooBigLimit = evaluateSqlGuard({ ServerName: 'main', Arguments: { query: 'SELECT id FROM orders LIMIT 200' } }, DEFAULT_CFG);
  assert.equal(tooBigLimit.decision, 'deny');

  const ok = evaluateSqlGuard({ ServerName: 'main', Arguments: { query: 'SELECT id, status FROM orders LIMIT 25' } }, DEFAULT_CFG);
  assert.equal(ok.decision, 'allow');

  const countStar = evaluateSqlGuard({ ServerName: 'main', Arguments: { query: 'SELECT COUNT(*) FROM orders' } }, DEFAULT_CFG);
  assert.equal(countStar.decision, 'allow');

  const viaDispatcher = evaluateTokenGuard(
    { tool_name: 'call_mcp_tool', tool_input: { ServerName: 'natasha', Arguments: { sql: 'SELECT * FROM calls' } } },
    DEFAULT_CFG,
  );
  assert.equal(viaDispatcher.decision, 'deny');
});
