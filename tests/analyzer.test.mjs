import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { analyzeConversation, formatChatCard } from '../lib/analyzer.mjs';
import { detectLangFromCommand } from '../lib/i18n.mjs';
import { loadPricing } from '../lib/pricing.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

function makeFixtureBrain() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'token-hud-test-'));
  const convId = '11111111-2222-3333-4444-555555555555';
  const logsDir = path.join(dir, convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });

  const lines = [
    { type: 'USER_INPUT', content: '<USER_REQUEST>Fix auth bug in my-saas-app</USER_REQUEST>' },
    {
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-07T10:00:00Z',
      model: 'claude-sonnet-4',
      input_tokens: 18000,
      cache_read_tokens: 0,
      output_tokens: 500,
      content: 'Let me inspect the repository.',
      tool_calls: [
        { name: 'read_file', args: { Path: '/Users/dev/projects/my-saas-app/package-lock.json' } },
      ],
    },
    { type: 'GENERIC', content: 'x'.repeat(25000) },
    {
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-07T10:01:00Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 16500,
      cache_read_tokens: 18000,
      output_tokens: 900,
      content: 'A'.repeat(260),
      tool_calls: [
        { name: 'edit_file', args: { Path: '/Users/dev/projects/my-saas-app/src/auth.js' } },
        { name: 'run_command', args: { CommandLine: 'npm test' } },
      ],
    },
    { type: 'GENERIC', content: "The tool's output was truncated ..." },
    {
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-07T10:02:00Z',
      model: 'mystery-llm-9000',
      input_tokens: 4500,
      cache_read_tokens: 34000,
      output_tokens: 600,
      content: 'B'.repeat(250),
    },
  ];

  const transcriptPath = path.join(logsDir, 'transcript.jsonl');
  fs.writeFileSync(transcriptPath, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`, 'utf8');
  return { dir, convId, transcriptPath };
}

test('detectLangFromCommand handles EN, RU, and ES triggers', () => {
  assert.equal(detectLangFromCommand('/cost'), 'en');
  assert.equal(detectLangFromCommand('/cost today'), 'en');
  assert.equal(detectLangFromCommand('/цена'), 'ru');
  assert.equal(detectLangFromCommand('/cena сегодня'), 'ru');
  assert.equal(detectLangFromCommand('/costo'), 'es');
  assert.equal(detectLangFromCommand('/coste hoy'), 'es');
});

test('analyzeConversation computes Top-3 spikes, projectName, unknownModels, and quotaUnits', () => {
  const { dir, convId } = makeFixtureBrain();
  try {
    const pricing = loadPricing();
    const stats = analyzeConversation(convId, '', pricing, new Set(), { brainDir: dir });

    assert.ok(stats);
    assert.equal(stats.plannerSteps, 3);
    assert.equal(stats.modelSwitches, 2);
    assert.equal(stats.projectName, 'my-saas-app');
    assert.equal(stats.editedFilesCount, 1);
    assert.equal(stats.truncatedToolOutputs, 1);
    assert.equal(stats.largeSpikeSteps, 1);
    assert.ok(stats.quotaUnits > 0);
    assert.deepEqual(stats.unknownModels, ['mystery-llm-9000']);
    assert.ok(stats.topSpikes.length >= 1);
    assert.equal(stats.topSpikes[0].idx, 2);
    assert.match(stats.topSpikes[0].tools, /package-lock\.json/);

    // Render Markdown in EN, RU, ES
    const enCard = formatChatCard(stats, { lang: 'en', includeShareFooter: true });
    assert.match(enCard, /Session Receipt/);
    assert.match(enCard, /Top Token Spikes/);
    assert.match(enCard, /mystery-llm-9000/);
    assert.match(enCard, /Token HUD/);

    const ruCard = formatChatCard(stats, { lang: 'ru' });
    assert.match(ruCard, /Чек беседы/);
    assert.match(ruCard, /Топ-3 скачков токенов/);

    const esCard = formatChatCard(stats, { lang: 'es' });
    assert.match(esCard, /Recibo de sesión/);
    assert.match(esCard, /Top-3 picos de tokens/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('PreInvocation hook intercepts /costo in Spanish with 0 model tokens', () => {
  const { dir, convId, transcriptPath } = makeFixtureBrain();
  try {
    const payload = JSON.stringify({
      invocationNum: 1,
      conversationId: convId,
      transcriptPath,
      lastUserInput: '<USER_REQUEST>/costo</USER_REQUEST>',
    });
    const res = spawnSync(process.execPath, [path.join(ROOT, 'hooks', 'calc-chat-cost.mjs')], {
      input: payload,
      encoding: 'utf8',
    });
    assert.equal(res.status, 0);
    const out = JSON.parse(res.stdout);
    assert.equal(out.terminationBehavior, 'terminate');
    const md = out.injectSteps?.[0]?.systemMessage?.metadata?.user_markdown || '';
    assert.match(md, /Recibo de sesión/);
    assert.match(md, /0 tokens/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
