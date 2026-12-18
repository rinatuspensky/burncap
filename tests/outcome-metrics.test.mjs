import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isVerifyCommand,
  isCommitCommand,
  isCommandOutputFailed,
  createOutcomeTracker,
  finalizeOutcome,
  aggregateOutcomeMetrics,
} from '../core/index.mjs';
import { analyzeConversation } from '../hooks/cost/analyzer.mjs';
import { analyzeCodexSession } from '../adapters/agents/codex/parser.mjs';

function assertNoBadNumbers(obj, path = 'root') {
  if (typeof obj === 'number') {
    assert.ok(Number.isFinite(obj), `${path} must be finite, got ${obj}`);
    return;
  }
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => assertNoBadNumbers(v, `${path}[${i}]`));
    return;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      assertNoBadNumbers(v, `${path}.${k}`);
    }
  }
}

test('command classifiers: verify, commit, and output failure detection', () => {
  const verifyCmds = [
    'npm test',
    'npm run lint',
    'npm run typecheck',
    'npx vitest run',
    'node --test tests/outcome-metrics.test.mjs',
    'node --check core/outcome-metrics.mjs',
    'go test ./...',
    'cargo clippy',
    'ruff check .',
    'mypy src/',
    'flake8',
    'dotnet test',
    'mvn test',
    'gradle test',
    'powershell -File smoke-deploy.ps1',
    'playwright test',
    'cypress run',
    'eslint .',
    'prettier --check .',
  ];
  for (const cmd of verifyCmds) {
    assert.equal(isVerifyCommand(cmd), true, `Expected verify command: ${cmd}`);
  }

  const nonVerifyCmds = ['git status', 'git diff', 'ls -la', 'Get-ChildItem', 'cat package.json', ''];
  for (const cmd of nonVerifyCmds) {
    assert.equal(isVerifyCommand(cmd), false, `Expected non-verify command: ${cmd}`);
  }

  assert.equal(isCommitCommand('git commit -m "feat: add metrics"'), true);
  assert.equal(isCommitCommand('git status'), false);

  assert.equal(isCommandOutputFailed('Command exited with code 1', null), true);
  assert.equal(isCommandOutputFailed('Process Exit code: 2', null), true);
  assert.equal(isCommandOutputFailed('ok', 'ERROR'), true);
  assert.equal(isCommandOutputFailed('ok', 'ERROR_MESSAGE'), true);
  assert.equal(isCommandOutputFailed('Command exited with code 0', 'SUCCESS'), false);
  assert.equal(isCommandOutputFailed('', null), false);
});

test('outcome-metrics: clean code session with first-pass test', () => {
  const t = createOutcomeTracker();
  t.recordUserInput();
  t.recordStep({ stepCost: 0.4, overpay2xUsd: 0 });
  t.recordEdit({ filePath: 'src/a.mjs', linesAdded: 30, linesDeleted: 5 });
  t.recordEdit({ filePath: 'src/b.mjs', linesAdded: 25, linesDeleted: 0 });
  // Artifact edits must be ignored
  t.recordEdit({ filePath: 'C:\\Users\\test\\.gemini\\antigravity\\brain\\123\\plan.md', linesAdded: 50, linesDeleted: 0 });
  t.recordStep({ stepCost: 0.1, overpay2xUsd: 0 });
  t.recordCommand();
  t.recordVerifyResult({ passed: true });

  const out = finalizeOutcome(t, { totalCost: 0.5, userTurns: 1, substantialReplies: 1 });
  assertNoBadNumbers(out);
  assert.equal(out.mode, 'code');
  assert.equal(out.editedFilesCount, 2);
  assert.equal(out.totalEditCalls, 2);
  assert.equal(out.repeatEditCalls, 0);
  assert.equal(out.reworkPct, 0);
  assert.equal(out.linesAdded, 55);
  assert.equal(out.linesDeleted, 5);
  assert.equal(out.netLines, 50);
  assert.equal(out.waste.totalUsd, 0);
  assert.equal(out.waste.pct, 0);
  assert.equal(out.checks.green, 1);
  assert.equal(out.checks.failed, 0);
  assert.equal(out.checks.verifyBatches, 1);
  assert.equal(out.checks.firstPassBatches, 1);
  assert.equal(out.checks.firstPassPct, 100);
  assert.equal(out.checks.unverified, false);
  assert.equal(out.costPerVerified, 0.5);
  assert.equal(out.costPer100NetLines, 1);
  assert.equal(out.interventions, 1);
});

test('outcome-metrics: failed test -> 2 fix steps -> green test -> new USER_INPUT resets cycle', () => {
  const t = createOutcomeTracker();
  t.recordUserInput();
  t.recordStep({ stepCost: 0.3, overpay2xUsd: 0 });
  t.recordEdit({ filePath: 'src/app.mjs', linesAdded: 20, linesDeleted: 0 });
  t.recordVerifyResult({ passed: false }); // fails -> starts failed verify cycle

  // 2 fix steps inside failed verify cycle
  t.recordStep({ stepCost: 0.25, overpay2xUsd: 0 });
  t.recordEdit({ filePath: 'src/app.mjs', linesAdded: 4, linesDeleted: 2 });
  t.recordStep({ stepCost: 0.15, overpay2xUsd: 0 });
  t.recordVerifyResult({ passed: true }); // green -> resets cycle

  // Subsequent failed verify -> interrupted by new USER_INPUT (must reset cycle)
  t.recordStep({ stepCost: 0.2, overpay2xUsd: 0 });
  t.recordEdit({ filePath: 'src/other.mjs', linesAdded: 10, linesDeleted: 0 });
  t.recordVerifyResult({ passed: false });
  t.recordUserInput(); // resets cycle!
  t.recordStep({ stepCost: 0.5, overpay2xUsd: 0 }); // new task step, NOT reworkFixUsd

  const out = finalizeOutcome(t, { totalCost: 1.4, userTurns: 2, substantialReplies: 2 });
  assertNoBadNumbers(out);
  assert.equal(out.waste.reworkFixUsd, 0.4); // 0.25 + 0.15 only
  assert.equal(out.waste.errorUsd, 0);
  assert.equal(out.checks.green, 1);
  assert.equal(out.checks.failed, 2);
  assert.equal(out.checks.verifyBatches, 2);
  assert.equal(out.checks.firstPassBatches, 0);
  assert.equal(out.checks.firstPassPct, 0);
  assert.equal(out.repeatEditCalls, 1);
  assert.equal(out.reworkPct, 33); // 1 / 3
});

test('outcome-metrics: 2x overpay + tool error on same step has no double counting', () => {
  const t = createOutcomeTracker();
  t.recordUserInput();
  // Step 1: 2x overpay ($0.4) + two tool errors on the same step -> errorUsd = $0.6 (once)
  t.recordStep({ stepCost: 1.0, overpay2xUsd: 0.4 });
  t.recordEdit({ filePath: 'src/x.mjs', linesAdded: 10, linesDeleted: 0 });
  t.recordToolError();
  t.recordToolError();

  // Step 2: failed verify, then Step 3 inside failed cycle also has 2x overpay + tool error
  t.recordVerifyResult({ passed: false });
  t.recordStep({ stepCost: 1.0, overpay2xUsd: 0.5 });
  t.recordToolError(); // must NOT add to errorUsd because inFailedVerifyCycle is active

  const out = finalizeOutcome(t, { totalCost: 2.0, userTurns: 1, substantialReplies: 1 });
  assertNoBadNumbers(out);
  assert.equal(out.waste.tier2xOverpayUsd, 0.9);
  assert.equal(out.waste.errorUsd, 0.6);
  assert.equal(out.waste.reworkFixUsd, 0.5);
  assert.equal(out.waste.totalUsd, 2.0);
  assert.ok(out.waste.totalUsd <= 2.0 + 1e-9);
  assert.equal(out.waste.pct, 100);
});

test('outcome-metrics: refactoring with net negative lines returns null costPer100NetLines', () => {
  const t = createOutcomeTracker();
  t.recordStep({ stepCost: 0.8, overpay2xUsd: 0 });
  t.recordEdit({ filePath: 'src/legacy.mjs', linesAdded: 40, linesDeleted: 180 });
  t.recordCommitResult({ passed: true });

  const out = finalizeOutcome(t, { totalCost: 0.8, userTurns: 1, substantialReplies: 1 });
  assertNoBadNumbers(out);
  assert.equal(out.linesAdded, 40);
  assert.equal(out.linesDeleted, 180);
  assert.equal(out.netLines, -140);
  assert.equal(out.costPer100NetLines, null);
  assert.equal(out.checks.commits, 1);
  assert.equal(out.checks.unverified, false);
  assert.equal(out.costPerVerified, 0.8);
});

test('outcome-metrics: non-code chat mode and zeroDiffUsd behavior', () => {
  const tChat = createOutcomeTracker();
  tChat.recordUserInput();
  tChat.recordStep({ stepCost: 0.25, overpay2xUsd: 0 });
  const chatOut = finalizeOutcome(tChat, { totalCost: 0.25, userTurns: 1, substantialReplies: 1, commandsRun: 0 });
  assertNoBadNumbers(chatOut);
  assert.equal(chatOut.mode, 'chat');
  assert.equal(chatOut.checks.unverified, false);
  assert.equal(chatOut.reworkPct, 0);
  assert.equal(chatOut.waste.zeroDiffUsd, 0);
  assert.equal(chatOut.waste.totalUsd, 0);

  const tZeroDiff = createOutcomeTracker();
  tZeroDiff.recordStep({ stepCost: 1.0, overpay2xUsd: 0.2 });
  const zeroOut = finalizeOutcome(tZeroDiff, { totalCost: 1.0, userTurns: 1, substantialReplies: 0, commandsRun: 4 });
  assert.equal(zeroOut.mode, 'chat');
  assert.equal(zeroOut.waste.zeroDiffUsd, 0.8);
  assert.equal(zeroOut.waste.totalUsd, 1.0);

  // Active turn in progress (cmds >= 3 before final reply) must NOT trigger 100% zeroDiff waste
  const inProgressOut = finalizeOutcome(tZeroDiff, { totalCost: 1.0, userTurns: 1, substantialReplies: 0, commandsRun: 4, isInProgress: true });
  assert.equal(inProgressOut.waste.zeroDiffUsd, 0);
  assert.equal(inProgressOut.waste.pct, 20); // only overpay2xUsd ($0.2 / $1.0)
});

test('aggregateOutcomeMetrics: weighted sums on mixed sessions and safe empty/zero inputs', () => {
  // Empty / zero inputs
  const emptyAgg = aggregateOutcomeMetrics([]);
  assertNoBadNumbers(emptyAgg);
  assert.equal(emptyAgg.mode, 'chat');
  assert.equal(emptyAgg.costPer100NetLines, null);
  assert.equal(emptyAgg.reworkPct, 0);
  assert.equal(emptyAgg.waste.pct, 0);
  assert.equal(emptyAgg.checks.firstPassPct, null);
  assert.equal(emptyAgg.costPerVerified, null);
  assert.equal(emptyAgg.unverifiedCodeChatsCount, 0);

  const tZero = createOutcomeTracker();
  const zeroOutcome = finalizeOutcome(tZero, { totalCost: 0, userTurns: 0, substantialReplies: 0 });
  assertNoBadNumbers(zeroOutcome);
  assert.equal(zeroOutcome.waste.pct, 0);
  assert.equal(zeroOutcome.checks.firstPassPct, null);
  assert.equal(zeroOutcome.costPerVerified, null);
  assert.equal(zeroOutcome.costPer100NetLines, null);

  // Mixed sessions:
  // Session 1 (code, verified): 4 edits (1 repeat -> 25%), cost $3.0, waste $0.6 (20%), 1 batch first-pass
  const t1 = createOutcomeTracker();
  t1.recordStep({ stepCost: 3.0, overpay2xUsd: 0.6 });
  t1.recordEdit({ filePath: 'a.mjs', linesAdded: 20, linesDeleted: 0 });
  t1.recordEdit({ filePath: 'b.mjs', linesAdded: 10, linesDeleted: 0 });
  t1.recordEdit({ filePath: 'c.mjs', linesAdded: 10, linesDeleted: 0 });
  t1.recordEdit({ filePath: 'a.mjs', linesAdded: 5, linesDeleted: 0 });
  t1.recordVerifyResult({ passed: true });
  const o1 = finalizeOutcome(t1, { totalCost: 3.0, userTurns: 1, substantialReplies: 1 });

  // Session 2 (code, unverified): 1 edit (0 repeat -> 0%), cost $1.0, waste $0 (0%), 0 batches
  const t2 = createOutcomeTracker();
  t2.recordStep({ stepCost: 1.0, overpay2xUsd: 0 });
  t2.recordEdit({ filePath: 'd.mjs', linesAdded: 15, linesDeleted: 5 });
  const o2 = finalizeOutcome(t2, { totalCost: 1.0, userTurns: 1, substantialReplies: 1 });

  // Session 3 (chat): 0 edits, cost $1.0, waste $0
  const t3 = createOutcomeTracker();
  t3.recordStep({ stepCost: 1.0, overpay2xUsd: 0 });
  const o3 = finalizeOutcome(t3, { totalCost: 1.0, userTurns: 1, substantialReplies: 1 });

  const agg = aggregateOutcomeMetrics([
    { outcome: o1, cost: 3.0 },
    { outcome: o2, cost: 1.0 },
    { outcome: o3, cost: 1.0 },
  ]);
  assertNoBadNumbers(agg);
  assert.equal(agg.mode, 'code');
  assert.ok(agg.costPer100NetLines > 0);
  assert.equal(agg.totalEditCalls, 5);
  assert.equal(agg.repeatEditCalls, 1);
  // Weighted reworkPct = round(1/5 * 100) = 20 (NOT avg(25, 0, 0) = 8)
  assert.equal(agg.reworkPct, 20);
  // Weighted waste.pct = round(0.6 / 5.0 * 100) = 12 (NOT avg(20, 0, 0) = 7)
  assert.equal(agg.waste.pct, 12);
  assert.equal(agg.checks.firstPassPct, 100);
  assert.equal(agg.costPerVerified, 5.0);
  assert.equal(agg.unverifiedCodeChatsCount, 1);
  assert.equal(agg.codeChatsCount, 2);
  assert.equal(agg.chatCount, 3);
});

test('codex parser regression: failed npm test / git commit and apply_patch line counts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-codex-reg-'));
  const rollout = path.join(tmpDir, 'rollout-test.jsonl');
  const patchText = [
    '*** Begin Patch',
    '*** Update File: src/app.mjs',
    '@@ -1,3 +1,4 @@',
    '--- a/src/app.mjs',
    '+++ b/src/app.mjs',
    '-const oldA = 1;',
    '-const oldB = 2;',
    '+const newA = 10;',
    '+const newB = 20;',
    '+const newC = 30;',
    '*** End Patch',
  ].join('\n');

  const lines = [
    JSON.stringify({ type: 'session_meta', payload: { cwd: 'C:\\repo\\demo', model: 'gpt-5.3-codex' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: 'fix app and run tests' } }),
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'custom_tool_call', call_id: 'call_patch_1', name: 'apply_patch', input: patchText },
    }),
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', call_id: 'call_test_1', name: 'shell', arguments: JSON.stringify({ command: 'npm test' }) },
    }),
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'call_test_1', output: 'Process exited with code 1\nTest failed' },
    }),
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call', call_id: 'call_commit_1', name: 'shell', arguments: JSON.stringify({ command: 'git commit -m "wip"' }) },
    }),
    JSON.stringify({
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: 'call_commit_1', output: 'exit code: 1\nnothing to commit' },
    }),
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          model_context_window: 258400,
          last_token_usage: { input_tokens: 10000, cached_input_tokens: 5000, output_tokens: 500, total_tokens: 10500 },
        },
      },
    }),
  ];

  fs.writeFileSync(rollout, lines.join('\n'), 'utf8');
  try {
    const res = analyzeCodexSession('codex_reg_test', rollout);
    assert.ok(res && res.outcome, 'expected outcome in analyzeCodexSession result');
    assertNoBadNumbers(res.outcome);
    assert.equal(res.greenChecks, 0);
    assert.equal(res.gitCommits, 0);
    assert.equal(res.outcome.checks.green, 0);
    assert.equal(res.outcome.checks.failed, 1);
    assert.equal(res.outcome.checks.commits, 0);
    assert.equal(res.outcome.editedFilesCount, 1);
    assert.equal(res.outcome.linesAdded, 3);
    assert.equal(res.outcome.linesDeleted, 2);
    assert.equal(res.outcome.netLines, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('antigravity analyzer: tracks replace_file_content, multi_replace_file_content, write_to_file and outcome', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-ag-edit-'));
  const tf = path.join(tmpDir, 'transcript.jsonl');
  const lines = [
    JSON.stringify({ type: 'USER_INPUT', step_index: 0, content: '<USER_REQUEST>update code</USER_REQUEST>' }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 1,
      created_at: '2026-12-16T10:00:00Z',
      model: 'gemini-4-neon-medium',
      input_tokens: 5000,
      cache_read_tokens: 10000,
      output_tokens: 500,
      tool_calls: [
        {
          name: 'replace_file_content',
          args: { TargetFile: 'src/a.mjs', TargetContent: 'old1\nold2', ReplacementContent: 'new1\nnew2\nnew3' },
        },
        {
          name: 'multi_replace_file_content',
          args: {
            TargetFile: 'src/b.mjs',
            ReplacementChunks: [{ TargetContent: 'x', ReplacementContent: 'y1\ny2' }],
          },
        },
        {
          name: 'write_to_file',
          args: { TargetFile: 'src/c.mjs', CodeContent: 'line1\nline2' },
        },
        {
          name: 'run_command',
          args: { CommandLine: 'npm test' },
        },
      ],
    }),
    JSON.stringify({ type: 'GENERIC', status: 'SUCCESS', content: 'edited a.mjs' }),
    JSON.stringify({ type: 'GENERIC', status: 'SUCCESS', content: 'edited b.mjs' }),
    JSON.stringify({ type: 'GENERIC', status: 'SUCCESS', content: 'wrote c.mjs' }),
    JSON.stringify({ type: 'GENERIC', status: 'SUCCESS', content: 'all 5 tests passed' }),
  ];

  fs.writeFileSync(tf, lines.join('\n'), 'utf8');
  try {
    const res = analyzeConversation('ag-edit-test', tf);
    assert.ok(res && res.outcome);
    assertNoBadNumbers(res.outcome);
    assert.equal(res.outcome.mode, 'code');
    assert.equal(res.outcome.editedFilesCount, 3);
    assert.equal(res.outcome.linesAdded, 7); // 3 + 2 + 2
    assert.equal(res.outcome.linesDeleted, 3); // 2 + 1 + 0
    assert.equal(res.outcome.netLines, 4);
    assert.equal(res.outcome.checks.green, 1);
    assert.equal(res.outcome.checks.failed, 0);
    assert.equal(res.outcome.checks.unverified, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('antigravity analyzer regression: decodes JSON-stringified Content and Edits args', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-ag-jsonargs-'));
  const tf = path.join(tmpDir, 'transcript.jsonl');
  const lines = [
    JSON.stringify({ type: 'USER_INPUT', content: 'edit files' }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 1,
      model: 'claude-sonnet-4-6',
      input_tokens: 1000,
      cache_read_tokens: 0,
      output_tokens: 300,
      tool_calls: [
        {
          name: 'write_file',
          args: { Path: 'src/new.mjs', Content: JSON.stringify('a\nb\nc\nd') },
        },
        {
          name: 'edit_file',
          args: {
            Path: 'src/mod.mjs',
            Edits: JSON.stringify([{ Target: 'old1\nold2', Replacement: 'new1\nnew2\nnew3' }]),
          },
        },
      ],
    }),
  ];
  fs.writeFileSync(tf, lines.join('\n'), 'utf8');
  try {
    const res = analyzeConversation('ag-jsonargs-test', tf);
    assert.ok(res && res.outcome);
    assert.equal(res.outcome.linesAdded, 7); // 4 + 3
    assert.equal(res.outcome.linesDeleted, 2); // 0 + 2
    assert.equal(res.outcome.editedFilesCount, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
