import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const { createOsAdapter, isSafeLocalHudUrl } = await import(
  pathToFileURL(path.join(ROOT, 'adapters', 'os', 'index.mjs')).href
);
const { createCodexAdapter, resolveAgentAdapter } = await import(
  pathToFileURL(path.join(ROOT, 'adapters', 'agents', 'index.mjs')).href
);
const { installCodexLayer, mergeBurnCapAgentsBlock, mergeCodexHooksJson, resolveInvocationMode } = await import(
  pathToFileURL(path.join(ROOT, 'adapters', 'agents', 'codex', 'installer.mjs')).href
);
const { evaluateCodexHookEvent } = await import(
  pathToFileURL(path.join(ROOT, 'adapters', 'agents', 'codex', 'hook-watchdog.mjs')).href
);
const { createHudServer } = await import(
  pathToFileURL(path.join(ROOT, 'sidecars', 'hud', 'server.mjs')).href
);

function makeTempCodexFixture() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-codex-test-'));
  const now = new Date();
  const yyyy = String(now.getFullYear());
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const dayDir = path.join(tmpRoot, 'sessions', yyyy, mm, dd);
  fs.mkdirSync(dayDir, { recursive: true });

  const sessionId = `rollout-${yyyy}-${mm}-${dd}T12-00-00-0194e1a2-1111-2222-3333-444455556666`;
  const filePath = path.join(dayDir, `${sessionId}.jsonl`);
  const ts1 = new Date(now.getTime() - 120_000).toISOString();
  const ts2 = new Date(now.getTime() - 30_000).toISOString();

  const lines = [
    JSON.stringify({ timestamp: ts1, type: 'session_meta', payload: { id: sessionId, cwd: '/repo/demo', model: 'gpt-5.3-codex' } }),
    JSON.stringify({ timestamp: ts1, type: 'event_msg', payload: { type: 'user_message', message: 'Почини авторизацию и добавь тест' } }),
    JSON.stringify({
      timestamp: ts1,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 20_000,
            cached_input_tokens: 10_000,
            output_tokens: 500,
            reasoning_output_tokens: 100,
            total_tokens: 20_600,
          },
          model_context_window: 258_400,
        },
        rate_limits: {
          primary: { used_percent: 18.5, window_minutes: 300 },
          secondary: { used_percent: 9.2, window_minutes: 10080 },
        },
      },
    }),
    JSON.stringify({
      timestamp: ts2,
      type: 'response_item',
      payload: {
        type: 'custom_tool_call',
        name: 'apply_patch',
        input: '*** Begin Patch\n*** Update File: src/auth.ts\n@@\n-old\n+new\n*** End Patch',
      },
    }),
    JSON.stringify({
      timestamp: ts2,
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'spawn_agent',
        call_id: 'call_sub_1',
        arguments: JSON.stringify({ role: 'Code Reviewer', model: 'gpt-5-codex', message: 'Check auth edge cases' }),
      },
    }),
    JSON.stringify({
      timestamp: ts2,
      type: 'response_item',
      payload: {
        type: 'function_call',
        name: 'shell',
        call_id: 'call_test_1',
        arguments: JSON.stringify({ command: 'npm test' }),
      },
    }),
    JSON.stringify({
      timestamp: ts2,
      type: 'response_item',
      payload: {
        type: 'function_call_output',
        call_id: 'call_test_1',
        output: 'Process exited with code 0\nAll tests passed',
      },
    }),
    JSON.stringify({
      timestamp: ts2,
      type: 'event_msg',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: {
            input_tokens: 50_000,
            cached_input_tokens: 35_000,
            output_tokens: 1_200,
            reasoning_output_tokens: 300,
            total_tokens: 51_500,
          },
          model_context_window: 258_400,
        },
        rate_limits: {
          primary: { used_percent: 22.0, window_minutes: 300 },
          secondary: { used_percent: 10.0, window_minutes: 10080 },
        },
      },
    }),
  ];

  fs.writeFileSync(filePath, `${lines.join('\n')}\n`, 'utf8');
  return { tmpRoot, sessionId, filePath };
}

test('OS adapters: windows, macos, linux resolve platform-specific paths and safe URLs', () => {
  const win = createOsAdapter('win32', {
    homeDir: 'C:\\Users\\Alice',
    env: { APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming', CODEX_HOME: 'D:\\custom-codex' },
  });
  assert.equal(win.id, 'windows');
  assert.equal(win.getAppDataDir(), 'C:\\Users\\Alice\\AppData\\Roaming');
  assert.equal(win.getCodexHome(), path.resolve('D:\\custom-codex'));
  assert.equal(win.getOpenUrlCommand('http://127.0.0.1:8765/').cmd, 'rundll32.exe');

  const mac = createOsAdapter('darwin', { homeDir: '/Users/alice', env: {} });
  assert.equal(mac.id, 'macos');
  assert.ok(mac.getAppDataDir().endsWith(path.join('Library', 'Application Support')));
  assert.equal(mac.getOpenUrlCommand('http://127.0.0.1:8765/').cmd, 'open');

  const lin = createOsAdapter('linux', { homeDir: '/home/alice', env: { XDG_CONFIG_HOME: '/home/alice/.xdg' } });
  assert.equal(lin.id, 'linux');
  assert.equal(lin.getAppDataDir(), '/home/alice/.xdg');
  assert.equal(lin.getOpenUrlCommand('http://127.0.0.1:8765/').cmd, 'xdg-open');

  assert.equal(isSafeLocalHudUrl('http://127.0.0.1:8765/'), true);
  assert.equal(isSafeLocalHudUrl('http://localhost:8765/ui.html'), true);
  assert.equal(isSafeLocalHudUrl('https://evil.example.com/'), false);
  assert.equal(isSafeLocalHudUrl('http://127.0.0.1:8765/;calc.exe'), false);
});

test('Codex adapter: parses rollout JSONL cumulative deltas, cache hit, edits, checks and rate limits', () => {
  const { tmpRoot, sessionId } = makeTempCodexFixture();
  try {
    const adapter = createCodexAdapter({ codexHome: tmpRoot });
    assert.equal(adapter.isInstalled(), true);
    assert.equal(adapter.getLatestSessionId(), sessionId);
    assert.equal(adapter.getSessionTitle(sessionId), 'Почини авторизацию и добавь тест');

    const stats = adapter.analyzeSession(sessionId);
    assert.ok(stats);
    assert.equal(stats.agent, 'codex');
    assert.equal(stats.plannerSteps, 2);
    // Cumulative total: input 50K (cached 35K -> fresh 15K), output 1200 + reasoning 300 = 1500
    assert.equal(stats.totalInp, 15_000);
    assert.equal(stats.totalCache, 35_000);
    assert.equal(stats.totalOut, 1_500);
    assert.equal(stats.cacheHitRate, 70);
    assert.equal(stats.editedFilesCount, 1);
    assert.equal(stats.greenChecks, 1);
    assert.ok(stats.grandCost > 0);
    assert.ok(stats.cacheSavingsUsd > 0);
    assert.ok(stats.score >= 70 && stats.score <= 100);
    assert.equal(stats.codexRateLimits?.window5h?.usedPct, 22);
    assert.equal(stats.codexRateLimits?.window7d?.usedPct, 10);
    assert.equal(stats.project, 'demo');
    assert.equal(stats.subagents.length, 1);
    assert.equal(stats.subagents[0].role, 'Code Reviewer');
    assert.equal(stats.bgTimeline.length, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Codex installer: dry-run, install, and idempotent AGENTS.md merge preserving user rules', () => {
  const tmpCodex = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-install-test-'));
  try {
    const agentsPath = path.join(tmpCodex, 'AGENTS.md');
    fs.writeFileSync(agentsPath, '# My Personal Rules\n\n- Always write clean code.\n', 'utf8');

    const dry = installCodexLayer({ codexHome: tmpCodex, dryRun: true });
    assert.equal(dry.dryRun, true);
    assert.equal(fs.existsSync(path.join(tmpCodex, 'skills', 'cena', 'SKILL.md')), false);

    const first = installCodexLayer({ codexHome: tmpCodex, withAgentsMd: true });
    assert.equal(first.actions[0].action, 'created');
    assert.equal(first.actions[1].action, 'updated');

    const skillText = fs.readFileSync(path.join(tmpCodex, 'skills', 'cena', 'SKILL.md'), 'utf8');
    assert.ok(skillText.includes('name: cena'));
    assert.ok(skillText.includes('burncap.mjs'));

    const mergedAgents = fs.readFileSync(agentsPath, 'utf8');
    assert.ok(mergedAgents.includes('# My Personal Rules'));
    assert.ok(mergedAgents.includes('<!-- BURNCAP:START -->'));
    assert.ok(mergedAgents.includes('<!-- BURNCAP:END -->'));

    // Second run must be completely idempotent (skill + AGENTS.md + hooks.json)
    const second = installCodexLayer({ codexHome: tmpCodex, withAgentsMd: true, withHooks: true });
    assert.equal(second.actions[0].action, 'unchanged');
    assert.equal(second.actions[1].action, 'unchanged');
    assert.equal(second.actions[2].action, 'unchanged');

    const hooksObj = JSON.parse(fs.readFileSync(path.join(tmpCodex, 'hooks.json'), 'utf8'));
    assert.ok(Array.isArray(hooksObj.UserPromptSubmit));
    assert.ok(Array.isArray(hooksObj.PreToolUse));
    assert.equal(resolveInvocationMode('/tmp/npm-cache/_npx/abc/node_modules/burncap'), 'npx');

    // Preserve user custom hooks during mergeCodexHooksJson
    const customHooks = JSON.stringify({ UserPromptSubmit: [{ matcher: '', hooks: [{ type: 'command', command: 'echo hi' }] }] });
    const mergedHooks = mergeCodexHooksJson(customHooks, 'burncap hook-codex');
    const parsedMerged = JSON.parse(mergedHooks.content);
    assert.equal(parsedMerged.UserPromptSubmit.length, 2);

    // Verify mergeBurnCapAgentsBlock replaces only marked region
    const replaced = mergeBurnCapAgentsBlock(mergedAgents, '<!-- BURNCAP:START -->\nUPDATED\n<!-- BURNCAP:END -->');
    assert.equal(replaced.action, 'updated');
    assert.ok(replaced.content.includes('# My Personal Rules'));
    assert.ok(replaced.content.includes('UPDATED'));
  } finally {
    fs.rmSync(tmpCodex, { recursive: true, force: true });
  }
});

test('HUD server & CLI: serve Codex session metrics via /healthz, /api/chat, /api/today and burncap.mjs', async () => {
  const { tmpRoot, sessionId } = makeTempCodexFixture();
  const settingsPath = path.join(tmpRoot, 'settings.json');
  const server = createHudServer({
    port: 0,
    agent: 'codex',
    codexHome: tmpRoot,
    settingsPath,
    allowNoAuth: true,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const health = await fetch(`${baseUrl}/healthz`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.agent, 'codex');

    const chat = await fetch(`${baseUrl}/api/chat`).then((r) => r.json());
    assert.equal(chat.agent, 'codex');
    assert.equal(chat.activeId, sessionId);
    assert.equal(chat.stats.plannerSteps, 2);

    const today = await fetch(`${baseUrl}/api/today`).then((r) => r.json());
    assert.equal(today.agent, 'codex');
    assert.equal(today.count, 1);
    assert.ok(today.totalCost > 0);
    assert.equal(today.codexRateLimits?.window5h?.usedPct, 22);

    const handoff = await fetch(`${baseUrl}/api/handoff`).then((r) => r.json());
    assert.equal(handoff.agent, 'codex');
    assert.equal(handoff.convId, sessionId);
    assert.ok(handoff.prompt.includes('Почини авторизацию'));
    assert.ok(handoff.editedFiles.includes('src/auth.ts'));

    // Smoke CLI `cost --agent codex --json`
    const cli = spawnSync(
      process.execPath,
      [path.join(ROOT, 'bin', 'burncap.mjs'), 'cost', '--agent', 'codex', '--codex-home', tmpRoot, '--json'],
      { encoding: 'utf8' },
    );
    assert.equal(cli.status, 0, cli.stderr);
    const parsed = JSON.parse(cli.stdout);
    assert.equal(parsed.agent, 'codex');
    assert.equal(parsed.convId, sessionId);
    assert.equal(parsed.plannerSteps, 2);

    // Verify resolveAgentAdapter picks codex when explicitly requested
    const resolved = resolveAgentAdapter('codex', { codexHome: tmpRoot });
    assert.equal(resolved.id, 'codex');
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('Codex watchdog hook: blocks huge unfiltered file dump (PreToolUse) and warns on bloated window (UserPromptSubmit)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-hook-test-'));
  try {
    const bigFile = path.join(tmpDir, 'huge.log');
    fs.writeFileSync(bigFile, 'x'.repeat(300 * 1024), 'utf8');

    // Unfiltered cat on 300KB file must be denied with exitCode 2
    const blocked = evaluateCodexHookEvent({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      cwd: tmpDir,
      tool_input: { command: 'cat huge.log' },
    });
    assert.equal(blocked.exitCode, 2);
    assert.equal(JSON.parse(blocked.stdout).permissionDecision, 'deny');

    // Bounded cat | head must be allowed
    const allowed = evaluateCodexHookEvent({
      hook_event_name: 'PreToolUse',
      tool_name: 'Bash',
      cwd: tmpDir,
      tool_input: { command: 'cat huge.log | head -n 50' },
    });
    assert.equal(allowed.exitCode, 0);

    // Bloated context window (>110K) triggers 0-token UserPromptSubmit warning
    const bloatedRollout = path.join(tmpDir, 'rollout-big.jsonl');
    fs.writeFileSync(
      bloatedRollout,
      `${JSON.stringify({
        timestamp: new Date().toISOString(),
        type: 'event_msg',
        payload: {
          type: 'token_count',
          info: {
            total_token_usage: {
              input_tokens: 130_000,
              cached_input_tokens: 80_000,
              output_tokens: 2_000,
              total_tokens: 132_000,
            },
          },
        },
      })}\n`,
      'utf8',
    );
    const warn = evaluateCodexHookEvent({
      hook_event_name: 'UserPromptSubmit',
      session_id: 'big_sess',
      transcript_path: bloatedRollout,
      model: 'gpt-5.3-codex',
    });
    assert.equal(warn.exitCode, 0);
    assert.ok(warn.stdout.includes('[BurnCap]'));
    assert.ok(warn.stdout.includes('/compact'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
