import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { formatStatusLine } from '../bin/token-hud.mjs';
import { analyzeConversation, formatChatCard } from '../lib/analyzer.mjs';
import { listAllSessions } from '../lib/adapters/index.mjs';
import { loadPricing } from '../lib/pricing.mjs';

test('Claude Code adapter parses JSONL fixture and computes P1 metrics (Baseline Tax, Context Stock, statusline)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-hud-cc-'));
  const claudeDir = path.join(root, 'projects');
  const projDir = path.join(claudeDir, '-Users-dev-repos-checkout-api');
  fs.mkdirSync(projDir, { recursive: true });

  const sessionId = 'cc112233-4455-6677-8899-aabbccddeeff';
  const now = new Date().toISOString();
  const lines = [
    {
      type: 'user',
      cwd: '/Users/dev/repos/checkout-api',
      timestamp: now,
      message: { role: 'user', content: 'Refactor stripe webhook handler and run tests' },
    },
    {
      type: 'assistant',
      timestamp: now,
      message: {
        model: 'claude-sonnet-4-5-20250929',
        usage: { input_tokens: 24000, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 900 },
        content: [
          { type: 'thinking', thinking: 'Let me inspect webhooks.ts first.' },
          { type: 'tool_use', id: 'tu_1', name: 'Read', input: { file_path: '/Users/dev/repos/checkout-api/src/webhooks.ts' } },
        ],
      },
    },
    {
      type: 'user',
      timestamp: now,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'export function handleWebhook() {}' }],
      },
    },
    {
      type: 'assistant',
      timestamp: now,
      message: {
        model: 'claude-sonnet-4-5-20250929',
        usage: { input_tokens: 8000, cache_read_input_tokens: 24000, cache_creation_input_tokens: 4000, output_tokens: 1200 },
        content: [
          { type: 'text', text: 'Updated the webhook signature check and added idempotency guard for retries.' },
          { type: 'tool_use', id: 'tu_2', name: 'Edit', input: { file_path: '/Users/dev/repos/checkout-api/src/webhooks.ts' } },
        ],
      },
    },
    {
      type: 'user',
      timestamp: now,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tu_2', content: 'OK' }],
      },
    },
    {
      type: 'assistant',
      timestamp: now,
      message: {
        model: 'claude-sonnet-4-5-20250929',
        usage: { input_tokens: 6000, cache_read_input_tokens: 36000, cache_creation_input_tokens: 6000, output_tokens: 700 },
        content: [
          { type: 'tool_use', id: 'tu_3', name: 'Bash', input: { command: 'npm test' } },
        ],
      },
    },
  ];

  fs.writeFileSync(
    path.join(projDir, `${sessionId}.jsonl`),
    `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`,
    'utf8',
  );

  try {
    const listed = listAllSessions({ brainDir: '', claudeDir });
    assert.equal(listed.length, 1);
    assert.equal(listed[0].platform, 'claude-code');
    assert.equal(listed[0].id, sessionId);

    const stats = analyzeConversation(sessionId, '', loadPricing(), new Set(), { brainDir: '', claudeDir });
    assert.ok(stats);
    assert.equal(stats.platform, 'claude-code');
    assert.equal(stats.projectName, 'checkout-api');
    assert.equal(stats.plannerSteps, 3);
    assert.equal(stats.editedFilesCount, 1);
    assert.equal(stats.commandsRun, 1);
    assert.equal(stats.zeroDiffWasteUsd, 0);
    assert.ok(stats.baselineTaxUsd > 0);
    assert.ok(stats.baselineTaxPct > 0 && stats.baselineTaxPct <= 100);
    assert.ok(typeof stats.stepsTo200k === 'number' && stats.stepsTo200k > 0);

    const status = formatStatusLine(stats);
    assert.match(status, /\$/);
    assert.match(status, /Score \d+/);
    assert.match(status, /cache \d+%/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Zero-Diff Waste triggers when 0 edited files, >=4 steps, and >=$0.50 spend', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-hud-zdiff-'));
  const claudeDir = path.join(root, 'projects');
  const projDir = path.join(claudeDir, '-Users-dev-repos-stuck-loop');
  fs.mkdirSync(projDir, { recursive: true });

  const sessionId = 'cc998877-6655-4433-2211-001122334455';
  const now = new Date().toISOString();
  const lines = [{ type: 'user', timestamp: now, message: { role: 'user', content: 'Debug why prod is slow' } }];

  for (let i = 0; i < 4; i += 1) {
    lines.push({
      type: 'assistant',
      timestamp: now,
      message: {
        model: 'claude-opus-4-1-20250805',
        usage: { input_tokens: 25000, cache_read_input_tokens: 20000 * i, output_tokens: 2000 },
        content: [{ type: 'tool_use', id: `b_${i}`, name: 'Bash', input: { command: 'npm test' } }],
      },
    });
  }

  fs.writeFileSync(
    path.join(projDir, `${sessionId}.jsonl`),
    `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`,
    'utf8',
  );

  try {
    const stats = analyzeConversation(sessionId, '', loadPricing(), new Set(), { brainDir: '', claudeDir });
    assert.ok(stats);
    assert.equal(stats.editedFilesCount, 0);
    assert.equal(stats.plannerSteps, 4);
    assert.ok(stats.ownCost >= 0.5);
    assert.equal(stats.zeroDiffWasteUsd, Number(stats.ownCost.toFixed(4)));

    const md = formatChatCard(stats, { lang: 'en' });
    assert.match(md, /Zero-Diff Waste/);
    assert.match(md, /Baseline \/ MCP Tax/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
