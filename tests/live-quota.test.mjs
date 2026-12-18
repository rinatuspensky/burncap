import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  parseQuotaSummaryResponse,
  fetchLiveAntigravityQuota,
  resetLiveQuotaCache,
} from '../adapters/agents/antigravity/live-quota.mjs';

test('live-quota: parses shared Gemini/Claude pools and missing remainingFraction as 0 (exhausted)', () => {
  const nowMs = Date.parse('2026-12-18T18:30:00Z');
  const payload = {
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          buckets: [
            { bucketId: 'gemini-weekly', window: 'weekly', remainingFraction: 0.15661512, resetTime: '2026-12-20T06:00:35Z' },
            { bucketId: 'gemini-5h', window: '5h', remainingFraction: 0.79530036, resetTime: '2026-12-18T21:00:18Z' },
          ],
        },
        {
          displayName: 'Claude and GPT models',
          buckets: [
            // Protobuf JSON omits 0 default -> exhausted pool!
            { bucketId: '3p-weekly', window: 'weekly', resetTime: '2026-12-22T15:46:06Z' },
            { bucketId: '3p-5h', window: '5h', remainingFraction: 1 },
          ],
        },
      ],
      description: 'Quota is consumed proportionally to the cost of the tokens.',
    },
  };

  const parsed = parseQuotaSummaryResponse(payload, nowMs);
  assert.ok(parsed);
  assert.equal(parsed.source, 'live-rpc');
  assert.equal(parsed.pools.gemini['7d'].usedPct, 84.3);
  assert.equal(parsed.pools.gemini['5h'].usedPct, 20.5);
  assert.equal(parsed.pools.claude['7d'].usedPct, 100);
  assert.equal(parsed.pools.claude['5h'].usedPct, 0);
  assert.equal(parsed.pools.claude['5h'].idle, true);
  assert.ok(parsed.pools.gemini['5h'].windowStart > 0);
});

test('live-quota: dedicated model quota goes to extraPools and future start stays unplaced', () => {
  const nowMs = Date.parse('2026-12-18T18:30:00Z');
  const payload = {
    response: {
      groups: [
        {
          displayName: 'Gemini 4 Argon',
          buckets: [
            { window: 'weekly', remainingFraction: 0.7, resetTime: '2026-12-30T00:00:00Z' },
          ],
        },
      ],
    },
  };
  const parsed = parseQuotaSummaryResponse(payload, nowMs);
  assert.ok(parsed);
  assert.equal(parsed.extraPools.length, 1);
  assert.equal(parsed.extraPools[0].label, 'G. Argon · 7d');
  assert.equal(parsed.extraPools[0].usedPct, 30);
  assert.equal(parsed.extraPools[0].windowStart, 0);
});

test('live-quota: fetches from local daemon HTTP descriptor and caches result', async () => {
  resetLiveQuotaCache();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bc-live-quota-'));
  const daemonDir = path.join(tmpDir, 'antigravity', 'daemon');
  fs.mkdirSync(daemonDir, { recursive: true });

  let hits = 0;
  const server = http.createServer((req, res) => {
    hits += 1;
    assert.equal(req.headers['x-codeium-csrf-token'], 'test-csrf-123');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        response: {
          groups: [
            {
              displayName: 'Gemini Models',
              buckets: [
                { window: '5h', remainingFraction: 0.8, resetTime: '2026-12-18T21:00:00Z' },
              ],
            },
          ],
        },
      }),
    );
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    fs.writeFileSync(
      path.join(daemonDir, `hub_${port}.json`),
      JSON.stringify({ httpPort: port, csrfToken: 'test-csrf-123' }),
      'utf8',
    );
    const first = await fetchLiveAntigravityQuota({ geminiDir: tmpDir, cacheTtlMs: 15_000 });
    const second = await fetchLiveAntigravityQuota({ geminiDir: tmpDir, cacheTtlMs: 15_000 });
    assert.ok(first);
    assert.equal(first.pools.gemini['5h'].usedPct, 20);
    assert.equal(second.pools.gemini['5h'].usedPct, 20);
    assert.equal(hits, 1);
  } finally {
    resetLiveQuotaCache();
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
