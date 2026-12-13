import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeConversation, detectUserTurnTriggers } from '../hooks/calc-chat-cost.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('calc-chat-cost: analyzes current conversation without throwing', async () => {
  const res = await analyzeConversation('b5730104-6e3f-4108-b3c0-b1b057979033');
  assert.ok(res && typeof res === 'object');
  assert.equal(typeof res.ownCost, 'number');
  assert.equal(typeof res.compactCount, 'number');
  assert.equal(typeof res.compactSavingsUsd, 'number');
  assert.equal(typeof res.totalSavingsUsd, 'number');
  assert.ok(Array.isArray(res.timeline));
});

test('calc-chat-cost: bgTimeline preserves subagent typeName, role, model, task and trigger', async () => {
  const res = await analyzeConversation('93cf8c93-c033-430a-9541-0fa9bc899fa1');
  if (!res || !Array.isArray(res.bgTimeline) || res.bgTimeline.length === 0) return;
  const subPoint = res.bgTimeline.find((p) => p.source === 'subagent');
  assert.ok(subPoint, 'expected at least one child subagent entry in bgTimeline');
  assert.ok(subPoint.model && subPoint.model.length > 0, 'expected full model name');
  assert.ok(subPoint.typeName || subPoint.role, 'expected typeName or role');
  assert.ok(subPoint.task && subPoint.task.length > 0, 'expected extracted task summary');
  assert.ok(subPoint.trigger && subPoint.trigger.label === '/boost', 'expected /boost trigger on subagent');
  assert.ok(Array.isArray(res.triggerBreakdown) && res.triggerBreakdown.some((t) => t.key === 'cmd:/boost'));
});

test('detectUserTurnTriggers: parses slash commands, XML tags, skills and ignores BurnCap notices', () => {
  const t1 = detectUserTurnTriggers('<USER_REQUEST>Исследуй рынок /boost</USER_REQUEST>\n<ORCHESTRATOR>...</ORCHESTRATOR>');
  assert.equal(t1.length, 1);
  assert.deepEqual(t1[0], { key: 'cmd:/boost', label: '/boost', kind: 'command', mode: 'manual' });

  const t2 = detectUserTurnTriggers('<USER_REQUEST>составь /план и разбери</USER_REQUEST>\n<GRILL_ME>interview</GRILL_ME>');
  assert.ok(t2.some((x) => x.key === 'cmd:/plan' && x.mode === 'manual'));
  assert.ok(t2.some((x) => x.key === 'cmd:/grill-me' && x.mode === 'manual'));

  const t3 = detectUserTurnTriggers('<USER_REQUEST>проверь экран</USER_REQUEST>\n<SKILL>The user requested you read and use the "ux" skill. The path to the skill file is: C:\\Users\\Rinat\\.gemini\\config\\skills\\ux\\SKILL.md</SKILL>');
  assert.deepEqual(t3, [{ key: 'skill:ux:manual', label: 'ux', kind: 'skill', mode: 'manual' }]);

  const t4 = detectUserTurnTriggers('<USER_REQUEST>🔥 BurnCap: окно 171K — сделай /compact</USER_REQUEST>');
  assert.deepEqual(t4, []);
});

test('analyzeConversation: tracks manual commands, auto-skills and triggerBreakdown', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-trig-'));
  const tf = path.join(tmpDir, 'transcript.jsonl');
  const lines = [
    JSON.stringify({
      type: 'USER_INPUT',
      step_index: 0,
      content: '<USER_REQUEST>Сделай фичу /plan</USER_REQUEST>',
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 1,
      created_at: '2026-12-11T10:00:00Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 4000,
      cache_read_tokens: 10000,
      output_tokens: 500,
      tool_calls: [
        { name: 'read_file', args: { Path: 'C:\\Users\\Rinat\\.gemini\\config\\skills\\verification-loop\\SKILL.md' } },
      ],
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 2,
      created_at: '2026-12-11T10:00:05Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 2000,
      cache_read_tokens: 14000,
      output_tokens: 400,
      tool_calls: [],
    }),
  ];
  fs.writeFileSync(tf, lines.join('\n'), 'utf8');
  try {
    const res = analyzeConversation('synthetic-trig-test', tf);
    assert.ok(res && Array.isArray(res.triggerBreakdown));
    const planRow = res.triggerBreakdown.find((t) => t.key === 'cmd:/plan');
    const autoSkillRow = res.triggerBreakdown.find((t) => t.key === 'skill:verification-loop:auto');
    assert.ok(planRow, 'expected /plan in triggerBreakdown');
    assert.equal(planRow.mode, 'manual');
    assert.equal(planRow.hits, 1);
    assert.ok(planRow.totalCost > 0);
    assert.equal(planRow.avgCost, planRow.totalCost);
    assert.ok(planRow.sharePct > 0);
    assert.ok(autoSkillRow, 'expected auto-skill verification-loop in triggerBreakdown');
    assert.equal(autoSkillRow.mode, 'auto');
    assert.equal(autoSkillRow.kind, 'skill');
    assert.equal(autoSkillRow.hits, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('analyzeConversation: detects subagent when invoke_subagent runs in parallel with another tool', () => {
  const res = analyzeConversation('769e6434-5224-463a-907e-43c3792edf68');
  if (!res) return; // skip on machines without local transcript
  assert.ok(res.subagents.length >= 1, 'expected subagent to be detected after parallel update_focus');
  const sub = res.subagents.find((s) => s.convId === '688ef0ab-a4f7-40c3-96e6-eae9d1afb39a');
  assert.ok(sub, 'expected child subagent 688ef0ab-a4f7-40c3-96e6-eae9d1afb39a');
  assert.equal(sub.role, 'Escalations Diagnostician');
  assert.equal(sub.typeName, 'self');
  assert.equal(sub.requestedModel, 'inherit');
  assert.ok(res.bgTimeline.some((p) => p.convId === '688ef0ab-a4f7-40c3-96e6-eae9d1afb39a'));
});

test('context-watchdog: formats WARNING alert with blank quote line, bullets and clean BurnCap link', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-wd-'));
  const tf = path.join(tmpDir, 'transcript.jsonl');
  const convId = `wd-test-${Date.now()}`;
  const lines = [
    JSON.stringify({ type: 'USER_INPUT', step_index: 0, content: '<USER_REQUEST>поправь код</USER_REQUEST>' }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 1,
      model: 'gemini-4-neon-medium',
      input_tokens: 150000,
      cache_read_tokens: 4500000,
      output_tokens: 1000,
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 2,
      model: 'gemini-4-neon-medium',
      input_tokens: 15000,
      cache_read_tokens: 100000,
      output_tokens: 500,
    }),
    JSON.stringify({ type: 'USER_INPUT', step_index: 3, content: '<USER_REQUEST>дальше</USER_REQUEST>' }),
  ];
  fs.writeFileSync(tf, lines.join('\n'), 'utf8');
  try {
    const watchdogPath = path.resolve(__dirname, '..', 'hooks', 'context-watchdog.mjs');
    const out = execFileSync(process.execPath, [watchdogPath], {
      input: JSON.stringify({
        conversationId: convId,
        transcriptPath: tf,
        lastUserInput: '<USER_REQUEST>следующий шаг</USER_REQUEST>',
      }),
      encoding: 'utf8',
    });
    const parsed = JSON.parse(out);
    const msg = parsed?.injectSteps?.[0]?.systemMessage?.systemMessage || '';
    assert.ok(msg.includes('> [!WARNING]\n> **BurnCap · '), 'expected WARNING alert header');
    assert.ok(msg.includes('\n>\n> - **Почему:**'), 'expected blank quote line and bullet list');
    assert.ok(msg.includes('ОДНОКРАТНО'), 'expected explicit one-shot instruction to prevent repeats');
    assert.ok(msg.includes('[BurnCap](sidecar://chat-cost-hud/hud/)'), 'expected clean BurnCap link without double flame');
    assert.ok(!msg.includes('[🔥 BurnCap]'), 'must not include extra flame emoji inside sidecar link');

    // Second immediate turn in the same chat must be suppressed by cooldown
    const outRepeat = execFileSync(process.execPath, [watchdogPath], {
      input: JSON.stringify({
        conversationId: convId,
        transcriptPath: tf,
        lastUserInput: '<USER_REQUEST>ещё шаг</USER_REQUEST>',
      }),
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(outRepeat), {}, 'immediate repeat must be suppressed');

    // Subagent/background wakeup (latest step is not USER_INPUT) must never emit reminder
    const tfWakeup = path.join(tmpDir, 'transcript-wakeup.jsonl');
    fs.writeFileSync(tfWakeup, lines.slice(0, -1).join('\n'), 'utf8');
    const outWakeup = execFileSync(process.execPath, [watchdogPath], {
      input: JSON.stringify({
        conversationId: `${convId}-wakeup`,
        transcriptPath: tfWakeup,
        lastUserInput: '<USER_REQUEST>дальше</USER_REQUEST>',
      }),
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(outWakeup), {}, 'subagent wakeup must not emit BurnCap reminder');

    // Side Question (btw) forked at parent step_index >= 95 with no PLANNER_RESPONSE yet must never hard-stop
    const tfSide = path.join(tmpDir, 'transcript-side-question.jsonl');
    fs.writeFileSync(
      tfSide,
      JSON.stringify({
        step_index: 95,
        type: 'USER_INPUT',
        content: '<USER_REQUEST>Почему не сработала serena?</USER_REQUEST>',
      }),
      'utf8',
    );
    const outSide = execFileSync(process.execPath, [watchdogPath], {
      input: JSON.stringify({
        conversationId: `${convId}-side`,
        transcriptPath: tfSide,
        initialNumSteps: 96,
        lastUserInput: '<USER_REQUEST>Почему не сработала serena?</USER_REQUEST>',
      }),
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(outSide), {}, 'Side Question starting at high parent step_index must not hard-stop');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
