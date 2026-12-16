import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeConversation, detectUserTurnTriggers, sliceConversationForDate } from '../hooks/calc-chat-cost.mjs';
import { collectSubagentIdsFromOutput, isUserRootConversation } from '../hooks/cost/subagents.mjs';
import { buildAlertInstruction } from '../hooks/watchdog/messages.mjs';
import { getLocalDateStr, loadPricing, resolveWorkspaceFromPaths } from '../core/index.mjs';
import { getTodayData, invalidateTodayCache } from '../sidecars/hud/today.mjs';
import { sanitizeChatTitle } from '../sidecars/hud/conversations.mjs';
import { summarizeSubagentTask, computeSavingsAndEfficiency } from '../hooks/cost/kpi-and-steps.mjs';
import { RU_DICT } from '../sidecars/hud/assets/js/i18n-ru.js';
import { EN_DICT } from '../sidecars/hud/assets/js/i18n-en.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test('calc-chat-cost: analyzes current conversation without throwing', async () => {
  const res = await analyzeConversation('b5730104-6e3f-4108-b3c0-b1b057979033');
  assert.ok(res && typeof res === 'object');
  assert.equal(typeof res.ownCost, 'number');
  assert.equal(typeof res.compactCount, 'number');
  assert.equal(typeof res.compactSavingsUsd, 'number');
  assert.equal(typeof res.totalSavingsUsd, 'number');
  assert.ok(Array.isArray(res.timeline));
  assert.ok(res.outcome && typeof res.outcome === 'object', 'expected outcome object');
  assert.equal(typeof res.outcome.waste?.totalUsd, 'number');
  assert.ok(res.outcome.checks && typeof res.outcome.checks.green === 'number');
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

  const t3 = detectUserTurnTriggers('<USER_REQUEST>проверь экран</USER_REQUEST>\n<SKILL>The user requested you read and use the "ux" skill. The path to the skill file is: C:\\Users\\dev\\.gemini\\config\\skills\\ux\\SKILL.md</SKILL>');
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
        { name: 'read_file', args: { Path: 'C:\\Users\\dev\\.gemini\\config\\skills\\verification-loop\\SKILL.md' } },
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
  assert.ok(res.subCost > 0 && res.timeline.length > 0);
  const lastCumCost = res.timeline[res.timeline.length - 1].cumCost;
  assert.ok(
    Math.abs(lastCumCost - res.grandCost) < 1e-9,
    `expected last timeline cumCost (${lastCumCost}) to match grandCost (${res.grandCost})`,
  );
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
    assert.ok(msg.includes('\n>\n> '), 'expected blank quote line and message body');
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

test('sliceConversationForDate & getTodayData: attributes only today steps for multi-day conversations', () => {
  const pricing = loadPricing();
  const now = new Date();
  const todayStr = getLocalDateStr(now);
  const todayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0).toISOString();
  const oldIso = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 3, 12, 0, 0).toISOString();

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-today-slice-'));
  try {
    const convId = 'multiday-1111-2222-3333-444444444444';
    const logsDir = path.join(tmpRoot, convId, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    const tf = path.join(logsDir, 'transcript.jsonl');

    const lines = [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', created_at: oldIso, content: '<USER_REQUEST>старая задача</USER_REQUEST>' }),
      JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', created_at: oldIso, model: 'claude-opus-4-6', input_tokens: 100000, cache_read_tokens: 0, output_tokens: 2000, content: 'ok' }),
      JSON.stringify({ step_index: 2, type: 'CHECKPOINT', created_at: oldIso }),
      JSON.stringify({ step_index: 3, type: 'PLANNER_RESPONSE', created_at: oldIso, model: 'claude-opus-4-6', input_tokens: 20000, cache_read_tokens: 0, output_tokens: 1000, content: 'ok' }),
      JSON.stringify({ step_index: 4, type: 'ERROR_MESSAGE', created_at: oldIso, status: 'ERROR', error: 'pre-tool hook', content: 'anti-bloat-guard' }),
      JSON.stringify({ step_index: 5, type: 'USER_INPUT', created_at: todayIso, content: '<USER_REQUEST>один шаг сегодня</USER_REQUEST>' }),
      JSON.stringify({ step_index: 6, type: 'PLANNER_RESPONSE', created_at: todayIso, model: 'gemini-3-flash', input_tokens: 5000, cache_read_tokens: 10000, output_tokens: 500, content: 'done' }),
    ];
    fs.writeFileSync(tf, lines.join('\n'), 'utf8');

    const stats = analyzeConversation(convId, tf, pricing, new Set(), 3);
    assert.equal(stats.plannerSteps, 3);
    assert.equal(stats.compactCount, 1);
    assert.equal(stats.hookBlocks, 1);

    // Slice for today: must include ONLY step 6 (gemini-3-flash), 0 compacts today, 0 hookBlocks today
    const slice = sliceConversationForDate(stats, todayStr, pricing, Date.now());
    assert.ok(slice);
    assert.equal(slice.isPartialDay, true);
    assert.equal(slice.steps, 1);
    assert.equal(slice.tokens, 15500);
    assert.equal(slice.maxWindow, 15000);
    assert.equal(slice.compactCount, 0);
    assert.equal(slice.hookBlocks, 0);
    assert.ok(slice.cost < stats.ownCost * 0.2, `today cost (${slice.cost}) must exclude old opus steps (${stats.ownCost})`);

    // Slice for a date with no steps returns null
    const emptyDate = getLocalDateStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    assert.equal(sliceConversationForDate(stats, emptyDate, pricing, Date.now()), null);

    // getTodayData must reflect only today's slice
    invalidateTodayCache();
    const todayData = getTodayData(tmpRoot, tmpRoot, path.join(tmpRoot, 'settings.json'));
    assert.equal(todayData.count, 1);
    assert.equal(todayData.totalSteps, 1);
    assert.equal(todayData.totalTokens, 15500);
    assert.equal(todayData.totalCompactCount, 0);
    assert.equal(todayData.totalHookBlocks, 0);
    assert.ok(Math.abs(todayData.totalCost - slice.cost) < 1e-9);
    assert.equal(todayData.topChats[0].steps, 1);
    assert.equal(todayData.topChats[0].maxWindow, 15000);
  } finally {
    invalidateTodayCache();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('watchdog messages: red alert distinguishes near-threshold vs already-over-threshold', () => {
  const base = {
    targetTier: 'red',
    effectiveSteps: 20,
    totalProcessed: 1_500_000,
    compactCount: 0,
    hardStopWindow: 200_000,
    redWindow: 190_000,
    tieredMultiplier: 2,
    isHeavyModel: false,
    isCarbon: false,
    preferNewChat: false,
    sessionReset: { thresholdM: 4 },
  };

  const near = buildAlertInstruction({ ...base, currentWindow: 195_000 });
  assert.ok(near.includes('**BurnCap · Скоро станет в 2 раза дороже**'), 'below 200K should warn about upcoming x2');
  assert.ok(near.includes('спасёт от двойной цены'));
  assert.ok(near.includes('Контекст: **195K** · Прогнано: **1.5M** · Сжатий: **0**'));

  const over = buildAlertInstruction({ ...base, currentWindow: 203_000, compactCount: 2, preferNewChat: true });
  assert.ok(over.includes('**BurnCap · Пора в новый чат**'));
  assert.ok(over.includes('Контекст: **203K** · Прогнано: **1.5M** · Сжатий: **2**'));

  const overCompact = buildAlertInstruction({ ...base, currentWindow: 203_000 });
  assert.ok(overCompact.includes('**BurnCap · Дальше в 2 раза дороже**'), 'at 203K/200K must state already x2');
  assert.ok(overCompact.includes('вернуть обычную цену шага'));
  assert.ok(!overCompact.includes('Скоро станет'));

  const flatOver = buildAlertInstruction({
    ...base,
    currentWindow: 310_000,
    hardStopWindow: 300_000,
    redWindow: 285_000,
    tieredMultiplier: 1,
  });
  assert.ok(flatOver.includes('**BurnCap · Чат переполнен**'));
});

test('context-watchdog: crossing 200K mid-turn triggers hard-stop terminate (not soft warning) and snoozes on next user message', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-midturn-stop-'));
  try {
    const tf = path.join(tmpDir, 'transcript.jsonl');
    const lines = [
      JSON.stringify({ step_index: 1, type: 'USER_INPUT', content: '<USER_REQUEST>почини баг</USER_REQUEST>' }),
      JSON.stringify({
        step_index: 2,
        type: 'PLANNER_RESPONSE',
        model: 'gemini-4-neon-medium',
        input_tokens: 13_000,
        cache_read_tokens: 190_000,
        output_tokens: 500,
      }),
    ];
    fs.writeFileSync(tf, lines.join('\n'), 'utf8');

    const watchdogPath = path.resolve(__dirname, '..', 'hooks', 'context-watchdog.mjs');
    const convId = `test-midturn-${Date.now()}`;

    // Mid-turn (invocationNum: 8) at 203K/200K must terminate with hard-stop errorMessage
    const outMid = execFileSync(process.execPath, [watchdogPath], {
      input: JSON.stringify({
        conversationId: convId,
        invocationNum: 8,
        initialNumSteps: 10,
        transcriptPath: tf,
        lastUserInput: '<USER_REQUEST>почини баг</USER_REQUEST>',
      }),
      encoding: 'utf8',
    });
    const parsedMid = JSON.parse(outMid);
    assert.equal(parsedMid.terminationBehavior, 'terminate');
    assert.equal(
      parsedMid?.injectSteps?.[0]?.errorMessage?.userMessage,
      '🛑 Чат переполнен — дальше в 2 раза дороже. Напиши /compact, чтобы сжать, или отправь сообщение ещё раз.',
      'mid-turn >= 200K must emit crisp human-readable hard-stop error banner',
    );

    // Next fresh user message snoozes hard-stop (+45K) instead of looping
    fs.appendFileSync(
      tf,
      `\n${JSON.stringify({ step_index: 3, type: 'USER_INPUT', content: '<USER_REQUEST>ок, доделай</USER_REQUEST>' })}`,
      'utf8',
    );
    const outNext = execFileSync(process.execPath, [watchdogPath], {
      input: JSON.stringify({
        conversationId: convId,
        invocationNum: 0,
        initialNumSteps: 11,
        transcriptPath: tf,
        lastUserInput: '<USER_REQUEST>ок, доделай</USER_REQUEST>',
      }),
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(outNext), {}, 'next fresh user message must snooze hard-stop cleanly');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('collectSubagentIdsFromOutput: ignores arbitrary UUIDs in parallel outputs and rejects USER_EXPLICIT root chats', () => {
  const brainDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-sub-guard-'));
  const parentId = '11111111-1111-4111-8111-111111111111';
  const rootChatId = '22222222-2222-4222-8222-222222222222';
  const realSubId = '33333333-3333-4333-8333-333333333333';

  try {
    fs.mkdirSync(path.join(brainDir, rootChatId, '.system_generated', 'logs'), { recursive: true });
    fs.writeFileSync(
      path.join(brainDir, rootChatId, '.system_generated', 'logs', 'transcript.jsonl'),
      JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', content: 'hi' }) + '\n',
      'utf8',
    );
    fs.mkdirSync(path.join(brainDir, realSubId, '.system_generated', 'logs'), { recursive: true });
    fs.writeFileSync(
      path.join(brainDir, realSubId, '.system_generated', 'logs', 'transcript.jsonl'),
      JSON.stringify({ step_index: 0, source: 'SYSTEM_SDK', type: 'SYSTEM_MESSAGE', content: 'sub' }) + '\n',
      'utf8',
    );

    assert.equal(isUserRootConversation(brainDir, rootChatId), true);
    assert.equal(isUserRootConversation(brainDir, realSubId), false);

    const subagentIds = new Set();
    const subagentMeta = new Map();
    const pendingMeta = [{ role: 'Researcher', typeName: 'DeepInvestigator', requestedModel: 'inherit' }];

    // 1. Parallel tool output (e.g. /cena report mentioning another chat UUID) must NOT be captured
    const afterNoise = collectSubagentIdsFromOutput({
      content: `Top chats today: ${realSubId} ($12.40), ${rootChatId} ($4.10)`,
      convId: parentId,
      brainDir,
      subagentCallsPending: 1,
      pendingSubagentCalls: pendingMeta,
      subagentIds,
      subagentMeta,
    });
    assert.equal(afterNoise, 1);
    assert.equal(subagentIds.size, 0);

    // 2. Even a spawn-like payload referencing a USER_EXPLICIT root chat must be rejected
    collectSubagentIdsFromOutput({
      content: `Created the following subagent:\n{"conversationId":"${rootChatId}"}`,
      convId: parentId,
      brainDir,
      subagentCallsPending: 1,
      pendingSubagentCalls: pendingMeta,
      subagentIds,
      subagentMeta,
    });
    assert.equal(subagentIds.has(rootChatId), false);

    // 3. Genuine subagent spawn output IS captured cleanly with metadata
    const afterReal = collectSubagentIdsFromOutput({
      content: `Created the following subagent:\n{"conversationId":"${realSubId}"}`,
      convId: parentId,
      brainDir,
      subagentCallsPending: 1,
      pendingSubagentCalls: pendingMeta,
      subagentIds,
      subagentMeta,
    });
    assert.equal(afterReal, 0);
    assert.equal(subagentIds.has(realSubId), true);
    assert.equal(subagentMeta.get(realSubId)?.role, 'Researcher');
  } finally {
    fs.rmSync(brainDir, { recursive: true, force: true });
  }
});

test('qa-fixes: sanitizeChatTitle & summarizeSubagentTask strip <SYSTEM_MESSAGE> wrappers', () => {
  const rawSys = 'The following is a <SYSTEM_MESSAGE>Internal instruction</SYSTEM_MESSAGE>\n<USER_REQUEST>Почини график</USER_REQUEST>';
  assert.equal(sanitizeChatTitle(rawSys, 'fallback'), 'Почини график');
  assert.equal(summarizeSubagentTask(rawSys), 'Почини график');

  const unclosedSys = 'The following is a <SYSTEM_MESSAGE>Only system text without user request';
  assert.equal(sanitizeChatTitle(unclosedSys, 'abcd1234'), 'abcd1234');
  assert.equal(summarizeSubagentTask(unclosedSys), '');
});

test('qa-fixes: KPI penalties with pts > 0 always have non-zero cause in meta', () => {
  const pricing = loadPricing();
  const kpi = computeSavingsAndEfficiency({
    pricing,
    byModel: new Map([['neon', { label: 'Neon' }]]),
    stepTokens: [{ modelId: 'neon', win: 20000, inp: 15000, cache: 5000, out: 500 }],
    timeline: [],
    ownCost: 0.1,
    plannerSteps: 12,
    windowSum: 240000,
    truncatedToolOutputs: 0,
    largeSpikeSteps: 3,
    errorSteps: 0,
    hookBlocks: 2,
    fileEditCounts: new Map(),
    editedFilesSize: 0,
    firstEditStep: 0,
    substantialReplies: 0,
    userTurns: 1,
    greenChecks: 0,
    gitCommits: 0,
  });
  assert.ok(kpi.penalties.pBloat > 0);
  assert.ok(kpi.penalties.pThrash + kpi.penalties.pIdle > 0);

  const ruBloat = RU_DICT.penBloatMeta(0, 3);
  assert.ok(ruBloat && !ruBloat.includes('0 обр.'), `expected non-zero bloat meta, got: ${ruBloat}`);
  const ruThrash = RU_DICT.penThrashMeta(0, kpi.penalties.pThrash > 0 ? 2 : 0, 0, kpi.penalties.pIdle, kpi.stepsPerUnit);
  assert.ok(ruThrash && !ruThrash.includes('0 ош.'), `expected non-zero thrash meta, got: ${ruThrash}`);
  const enThrash = EN_DICT.penThrashMeta(0, 2, 0, kpi.penalties.pIdle, kpi.stepsPerUnit);
  assert.ok(enThrash && !enThrash.includes('0 err.'), `expected non-zero EN thrash meta, got: ${enThrash}`);
});

test('workspace-info & today.mjs: groups by project, folder, and chat for today and 7d', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-ws-'));
  try {
    const repoDir = path.join(tmpRoot, 'angela-voip');
    const botDir = path.join(repoDir, 'bot');
    const webDir = path.join(repoDir, 'web');
    fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
    fs.mkdirSync(botDir, { recursive: true });
    fs.mkdirSync(webDir, { recursive: true });

    const wsBot = resolveWorkspaceFromPaths([path.join(botDir, 'index.mjs')]);
    assert.equal(wsBot.projectName, 'angela-voip');
    assert.equal(wsBot.folderName, 'angela-voip/bot');

    const wsWeb = resolveWorkspaceFromPaths([path.join(webDir, 'app.tsx')]);
    assert.equal(wsWeb.projectName, 'angela-voip');
    assert.equal(wsWeb.folderName, 'angela-voip/web');
    assert.equal(wsBot.projectKey, wsWeb.projectKey);
    assert.notEqual(wsBot.folderKey, wsWeb.folderKey);

    // Worktree resolution
    const wtDir = path.join(tmpRoot, 'worktrees', 'chat-cost-hud', 'feature-x');
    fs.mkdirSync(wtDir, { recursive: true });
    fs.writeFileSync(path.join(wtDir, '.git'), `gitdir: ${path.join(tmpRoot, 'chat-cost-hud', '.git', 'worktrees', 'feature-x')}\n`);
    const wsWt = resolveWorkspaceFromPaths([path.join(wtDir, 'file.mjs')]);
    assert.equal(wsWt.projectName, 'chat-cost-hud');
    assert.equal(wsWt.folderName, 'feature-x');

    // Empty paths
    const wsEmpty = resolveWorkspaceFromPaths([]);
    assert.equal(wsEmpty.projectKey, '__none__');
    assert.equal(wsEmpty.folderKey, '__none__');

    // Period aggregation (today vs 7d)
    const brainDir = path.join(tmpRoot, 'brain');
    const settingsPath = path.join(tmpRoot, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({ projectBudgetUsd: 10 }));

    const nowMs = Date.now();
    const threeDaysAgoIso = new Date(nowMs - 3 * 24 * 3600 * 1000).toISOString();
    const todayIso = new Date(nowMs).toISOString();

    const makeConv = (id, ts, fileTarget) => {
      const logDir = path.join(brainDir, id, '.system_generated', 'logs');
      fs.mkdirSync(logDir, { recursive: true });
      const tf = path.join(logDir, 'transcript.jsonl');
      fs.writeFileSync(tf, [
        JSON.stringify({ step_index: 0, source: 'USER_EXPLICIT', type: 'USER_INPUT', created_at: ts, content: `Work on ${id}` }),
        JSON.stringify({
          step_index: 1,
          source: 'MODEL',
          type: 'PLANNER_RESPONSE',
          created_at: ts,
          model: 'claude-sonnet-4-6',
          input_tokens: 1000,
          cache_read_tokens: 5000,
          output_tokens: 400,
          tool_calls: [{ name: 'read_file', args: { Path: fileTarget } }],
        }),
      ].join('\n'));
    };

    makeConv('conv-today-bot', todayIso, path.join(botDir, 'index.mjs'));
    makeConv('conv-3d-web', threeDaysAgoIso, path.join(webDir, 'app.tsx'));

    invalidateTodayCache();
    const dataToday = getTodayData(brainDir, '', settingsPath, { period: 'today' });
    assert.equal(dataToday.period, 'today');
    assert.equal(dataToday.projectBudgetUsd, 10);
    assert.equal(dataToday.count, 1);
    assert.equal(dataToday.projects.length, 1);
    assert.equal(dataToday.projects[0].name, 'angela-voip');
    assert.equal(dataToday.folders.length, 1);
    assert.equal(dataToday.folders[0].name, 'angela-voip/bot');

    invalidateTodayCache();
    const data7d = getTodayData(brainDir, '', settingsPath, { period: '7d' });
    assert.equal(data7d.period, '7d');
    assert.equal(data7d.count, 2);
    assert.equal(data7d.projects.length, 1);
    assert.equal(data7d.projects[0].foldersCount, 2);
    assert.equal(data7d.folders.length, 2);
    assert.ok(data7d.totalTokens > dataToday.totalTokens);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
