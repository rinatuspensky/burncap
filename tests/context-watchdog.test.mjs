import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WATCHDOG_PATH = path.resolve(__dirname, '..', 'hooks', 'context-watchdog.mjs');

function runWatchdog(payload) {
  const out = execFileSync(process.execPath, [WATCHDOG_PATH], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 5000,
  });
  return out.trim() ? JSON.parse(out) : {};
}

function makeTranscript(dir, name, lines) {
  const fp = path.join(dir, `${name}.jsonl`);
  fs.writeFileSync(fp, `${lines.map((o) => JSON.stringify(o)).join('\n')}\n`, 'utf8');
  return fp;
}

test('context-watchdog: recommends /compact below 4M tokens and new chat at >=4M tokens (yellow & hard-stop)', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-wd-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1) Fresh session (< 4M processed, 171K window -> 85% yellow): should recommend /compact
  const freshLines = [];
  for (let i = 1; i <= 10; i += 1) {
    freshLines.push({
      step_index: i * 2,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-medium',
      input_tokens: 11_000,
      cache_read_tokens: 160_000,
      output_tokens: 1_000,
    });
  }
  const freshPath = makeTranscript(tmpDir, 'fresh', freshLines);
  const resFresh = runWatchdog({
    conversationId: `test-fresh-${Date.now()}`,
    invocationNum: 8,
    initialNumSteps: 20,
    transcriptPath: freshPath,
    lastUserInput: 'продолжи задачу',
  });
  const freshMsg = resFresh?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
  assert.match(freshMsg, /1-й \/compact сейчас выгоден/);
  assert.match(freshMsg, /КПД 61–83/);
  assert.doesNotMatch(freshMsg, /новый чат вместо \/compact/);

  // 2) Fatigued session (>= 4M processed, 171K window -> 85% yellow): should recommend new chat instead of /compact
  const fatiguedLines = [];
  for (let i = 1; i <= 26; i += 1) {
    fatiguedLines.push({
      step_index: i * 2,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-medium',
      input_tokens: 11_000,
      cache_read_tokens: 160_000,
      output_tokens: 1_000,
    });
  }
  const fatiguedPath = makeTranscript(tmpDir, 'fatigued', fatiguedLines);
  const resFatigued = runWatchdog({
    conversationId: `test-fatigued-${Date.now()}`,
    invocationNum: 8,
    initialNumSteps: 52,
    transcriptPath: fatiguedPath,
    lastUserInput: 'продолжи задачу',
  });
  const fatiguedMsg = resFatigued?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
  assert.match(fatiguedMsg, /начать новый чат вместо \/compact/);
  assert.match(fatiguedMsg, /прошло 4\.5M токенов/);
  assert.match(fatiguedMsg, /КПД падает вдвое/);
  assert.match(fatiguedMsg, /sidecar:\/\/chat-cost-hud\/hud\//);

  // 3) Hard-stop on fatigued session (>= 200K window & >= 4M processed): stop banner recommends new chat
  const stopLines = [
    ...fatiguedLines,
    {
      step_index: 54,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-medium',
      input_tokens: 15_000,
      cache_read_tokens: 195_000,
      output_tokens: 1_000,
    },
    {
      step_index: 55,
      type: 'USER_INPUT',
      content: 'сделай ещё фичу',
    },
  ];
  const stopPath = makeTranscript(tmpDir, 'hardstop', stopLines);
  const resStop = runWatchdog({
    conversationId: `test-stop-${Date.now()}`,
    invocationNum: 0,
    initialNumSteps: 55,
    transcriptPath: stopPath,
    lastUserInput: 'сделай ещё фичу',
  });
  assert.equal(resStop.terminationBehavior, 'terminate');
  const stopMsg = resStop?.injectSteps?.[0]?.errorMessage?.userMessage || '';
  assert.match(stopMsg, /нужен новый чат вместо \/compact/);
  assert.match(stopMsg, /испорченный телефон/);
  assert.match(stopMsg, /в правом верхнем углу панели BurnCap/);

  // 4) 2+ compactions with lower totalProcessed (~2M) still triggers new chat recommendation
  const compactedLines = [
    { step_index: 10, type: 'CHECKPOINT' },
    { step_index: 20, type: 'CHECKPOINT' },
    {
      step_index: 25,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-medium',
      input_tokens: 10_000,
      cache_read_tokens: 140_000,
      output_tokens: 1_000,
    },
  ];
  const compactedPath = makeTranscript(tmpDir, 'compacted', compactedLines);
  const resCompacted = runWatchdog({
    conversationId: `test-compacted-${Date.now()}`,
    invocationNum: 8,
    initialNumSteps: 25,
    transcriptPath: compactedPath,
    lastUserInput: 'дальше',
  });
  const compactedMsg = resCompacted?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
  assert.match(compactedMsg, /начать новый чат вместо \/compact/);
  assert.match(compactedMsg, /сжатий: 2/);

  // 5) Severe fatigue (>= 10M processed): warns about КПД ~26 and 6-7 errors
  const severeLines = [];
  for (let i = 1; i <= 60; i += 1) {
    severeLines.push({
      step_index: i * 2,
      type: 'PLANNER_RESPONSE',
      model: 'gemini-4-neon-medium',
      input_tokens: 15_000,
      cache_read_tokens: 165_000,
      output_tokens: 1_000,
    });
  }
  const severePath = makeTranscript(tmpDir, 'severe', severeLines);
  const resSevere = runWatchdog({
    conversationId: `test-severe-${Date.now()}`,
    invocationNum: 8,
    initialNumSteps: 120,
    transcriptPath: severePath,
    lastUserInput: 'продолжай',
  });
  const severeMsg = resSevere?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
  assert.match(severeMsg, /нужен новый чат/);
  assert.match(severeMsg, /КПД ~26/);
});

test('context-watchdog: hard-stop triggers strictly after actual threshold (model tier or 300K default), not on predicted delta', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-wd-cap-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1) Tiered model (200K x2) at 159K with huge previous turn delta (+140K): must NOT hard-stop
  const belowTierLines = [
    { step_index: 1, type: 'USER_INPUT', content: 'первый шаг' },
    { step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', input_tokens: 19_000, cache_read_tokens: 0, output_tokens: 500 },
    { step_index: 4, type: 'PLANNER_RESPONSE', model: 'gemini-4-neon-medium', input_tokens: 159_000, cache_read_tokens: 0, output_tokens: 500 },
    { step_index: 5, type: 'USER_INPUT', content: 'следующий шаг' },
  ];
  const belowTierPath = makeTranscript(tmpDir, 'below-tier', belowTierLines);
  const resBelowTier = runWatchdog({
    conversationId: `test-below-tier-${Date.now()}`,
    invocationNum: 0,
    initialNumSteps: 5,
    transcriptPath: belowTierPath,
    lastUserInput: 'следующий шаг',
  });
  assert.notEqual(resBelowTier.terminationBehavior, 'terminate');

  // 2) Flat-rate model (no price tier, default 300K) at 210K: must NOT hard-stop
  const flatBelowLines = [
    { step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-medium', input_tokens: 10_000, cache_read_tokens: 200_000, output_tokens: 500 },
    { step_index: 3, type: 'USER_INPUT', content: 'продолжаем' },
  ];
  const flatBelowPath = makeTranscript(tmpDir, 'flat-below', flatBelowLines);
  const resFlatBelow = runWatchdog({
    conversationId: `test-flat-below-${Date.now()}`,
    invocationNum: 0,
    initialNumSteps: 3,
    transcriptPath: flatBelowPath,
    lastUserInput: 'продолжаем',
  });
  assert.notEqual(resFlatBelow.terminationBehavior, 'terminate');

  // 3) Flat-rate model at 305K (>= 300K default): MUST hard-stop
  const flatOverLines = [
    { step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-4-hydrogen-medium', input_tokens: 15_000, cache_read_tokens: 290_000, output_tokens: 500 },
    { step_index: 3, type: 'USER_INPUT', content: 'продолжаем' },
  ];
  const flatOverPath = makeTranscript(tmpDir, 'flat-over', flatOverLines);
  const resFlatOver = runWatchdog({
    conversationId: `test-flat-over-${Date.now()}`,
    invocationNum: 0,
    initialNumSteps: 3,
    transcriptPath: flatOverPath,
    lastUserInput: 'продолжаем',
  });
  assert.equal(resFlatOver.terminationBehavior, 'terminate');
});
