#!/usr/bin/env node
/**
 * BurnCap Thrashing & Output-Diet Guard (PreToolUse / PostToolUse / PreInvocation hook).
 * Universal anti-doom-loop & stdout-diet protection — works out-of-the-box on any machine:
 *  - Tracks consecutive edits to the same code file without running tests/typecheck/build/commit (3 -> warn, 4 -> deny, 5+ -> force_ask).
 *  - Tracks recent edits in a 15-minute window (6 -> warn, 7 -> deny, 8+ -> force_ask).
 *  - Tracks consecutive failed tests / failed commands (3 -> warn, 4 -> deny, 5+ -> force_ask).
 *  - TOKEN DIET: injects a compact reminder on next PreInvocation when a command returns > 12 KB of stdout.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadBurnCapSettings } from '../core/settings.mjs';
import { resolveGuardMode, recordGuardEvent } from '../core/guard-modes.mjs';

export const SOFT_EDIT_THRESHOLD = 3;
export const DIAGNOSE_EDIT_THRESHOLD = 4;
export const HARD_EDIT_THRESHOLD = 5;
export const RECENT_WINDOW_MS = 15 * 60 * 1000;
export const RECENT_SOFT_EDITS = 6;
export const RECENT_DIAGNOSE_EDITS = 7;
export const RECENT_HARD_EDITS = 8;
export const FAILED_TEST_SOFT = 3;
export const FAILED_TEST_DIAGNOSE = 4;
export const FAILED_TEST_HARD = 5;
export const CONSECUTIVE_ERR_SOFT = 3;
export const CONSECUTIVE_ERR_DIAGNOSE = 4;
export const CONSECUTIVE_ERR_HARD = 5;
export const LARGE_OUTPUT_CHARS = 12_000;
export const LARGE_OUTPUT_COOLDOWN_MS = 5 * 60 * 1000;

export const DEFAULT_STATE_FILE = path.join(os.tmpdir(), 'burncap_thrashing_guard_state.json');

const TEST_OR_RESET_CMD_RE =
  /\b(npm\s+(test|run\s+(test|typecheck|check|build|smoke))|pnpm\s+(test|typecheck|build)|yarn\s+(test|typecheck|build)|npx\s+(vitest|jest|tsc)|node(?:\.exe)?\b[^\n;&|]*\s--(test|check)\b|vitest|jest|pytest|cargo\s+test|go\s+test|tsc\b|git\s+commit\b)/i;
const NON_CODE_EXT_RE =
  /\.(md|mdx|txt|json|jsonc|ya?ml|toml|ini|env|csv|tsv|html?|css|scss|less|svg|png|jpe?g|gif|webp|ico|lock)$/i;

function isEn(settings) {
  return settings?.lang === 'en';
}

function loadState(stateFile) {
  try {
    if (!fs.existsSync(stateFile)) return {};
    return JSON.parse(fs.readFileSync(stateFile, 'utf8')) || {};
  } catch {
    return {};
  }
}

function saveState(stateFile, state) {
  const tmpFile = `${stateFile}.${process.pid}.${Date.now()}.tmp`;
  try {
    const entries = Object.entries(state).slice(-100);
    fs.writeFileSync(tmpFile, JSON.stringify(Object.fromEntries(entries)), 'utf8');
    fs.renameSync(tmpFile, stateFile);
  } catch {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // Non-critical
    }
  }
}

function getConvState(state, convId) {
  if (!state[convId] || typeof state[convId] !== 'object') {
    state[convId] = {
      fileEdits: {},
      recentEdits: {},
      failedTestStreak: 0,
      consecutiveErrorStreak: 0,
      lastLargeOutputWarnAt: 0,
      lastErrorSnippet: '',
      pendingSoftWarning: '',
    };
  }
  const c = state[convId];
  if (!c.fileEdits) c.fileEdits = {};
  if (!c.recentEdits) c.recentEdits = {};
  return c;
}

function extractEditedFilePath(toolName, args) {
  if (toolName === 'edit_file' || toolName === 'write_file' || toolName === 'replace_file_content' || toolName === 'multi_replace_file_content') {
    return String(args?.Path || args?.path || args?.TargetFile || args?.targetFile || '').trim();
  }
  if (toolName === 'call_mcp_tool') {
    const innerTool = String(args?.ToolName || args?.toolName || '').toLowerCase();
    if (/^(replace_|insert_|rename_symbol|safe_delete_symbol)/.test(innerTool)) {
      const innerArgs = args?.Arguments || args?.arguments || {};
      return String(innerArgs?.relative_path || innerArgs?.path || innerArgs?.file || '').trim();
    }
  }
  return '';
}

function normalizeFileKey(fp) {
  return fp.replace(/\\/g, '/').toLowerCase();
}

function isCommandFailure(input) {
  const err = String(input?.error || input?.tool_error || '').trim();
  if (err) return true;
  const exitCode = input?.exit_code ?? input?.exitCode ?? input?.tool_output?.exit_code ?? input?.tool_output?.exitCode;
  if (typeof exitCode === 'number' && exitCode !== 0) return true;
  const out = extractOutputText(input);
  if (/Command exited with code [1-9]\d*\b/i.test(out)) return true;
  return false;
}

function extractOutputText(input) {
  const raw = input?.tool_output ?? input?.output ?? input?.result ?? '';
  if (typeof raw === 'string') return raw;
  if (raw && typeof raw === 'object') {
    return String(raw.output || raw.stdout || raw.content || raw.stderr || JSON.stringify(raw));
  }
  return '';
}

function extractErrorSnippet(input) {
  const err = String(input?.error || input?.tool_error || '').trim();
  if (err) return err.slice(0, 220);
  const out = extractOutputText(input).trim();
  if (!out) return '';
  const lines = out.split(/\r?\n/).filter((l) => l.trim());
  const errLine = lines.find((l) => /error|fail|exception|traceback|not ok|✗|×/i.test(l));
  return (errLine || lines[lines.length - 1] || '').slice(0, 220);
}

function appendSoftWarning(c, msg) {
  if (!msg) return;
  c.pendingSoftWarning = c.pendingSoftWarning ? `${c.pendingSoftWarning}\n${msg}` : msg;
}

/**
 * Handles PreToolUse for Thrashing Guard.
 * @param {object} input
 * @param {{ settings?: object, stateFile?: string, eventsFile?: string, now?: number, skipLog?: boolean }} [opts]
 * @returns {{ decision: 'allow'|'deny'|'force_ask', reason?: string }}
 */
export function handleThrashingPreTool(input, opts = {}) {
  const settings = opts.settings || loadBurnCapSettings();
  const guardMode = resolveGuardMode(settings, 'thrashingGuard');
  if (guardMode === 'off') return { decision: 'allow' };

  const stateFile = opts.stateFile || DEFAULT_STATE_FILE;
  const now = opts.now ?? Date.now();
  const en = isEn(settings);
  const convId = String(input?.conversation_id || input?.conversationId || 'unknown');
  const toolName = String(input?.tool_name || input?.toolName || '').toLowerCase();
  const args = input?.tool_input || input?.toolInput || input?.args || {};

  const state = loadState(stateFile);
  const c = getConvState(state, convId);
  const logOpts = { eventsFile: opts.eventsFile, now, skipLog: opts.skipLog };

  const emitGuard = (decision, reason, rule) => {
    if (guardMode === 'warn') {
      recordGuardEvent({ guard: 'thrashingGuard', mode: 'warn', action: 'warn', rule }, logOpts);
      appendSoftWarning(c, reason);
      saveState(stateFile, state);
      return { decision: 'allow' };
    }
    recordGuardEvent({ guard: 'thrashingGuard', mode: 'block', action: 'block', rule }, logOpts);
    return { decision, reason };
  };

  // 1. Check command streak before running another command
  if (toolName === 'run_command') {
    const cmd = String(args?.CommandLine || args?.commandLine || args?.command || '');
    const isTestCmd = TEST_OR_RESET_CMD_RE.test(cmd);
    if (isTestCmd && c.failedTestStreak >= FAILED_TEST_HARD) {
      const snip = c.lastErrorSnippet ? ` (${c.lastErrorSnippet})` : '';
      return emitGuard(
        'force_ask',
        en
          ? `[burncap-thrashing] ${c.failedTestStreak} consecutive failed test runs${snip}. Confirm before retrying again, or pause to rethink the root cause.`
          : `[burncap-thrashing] ${c.failedTestStreak} падений тестов подряд${snip}. Подтверди, если точно нужно запускать снова, или остановись и перепроверь причину.`,
        'failed_test_hard',
      );
    }
    if (isTestCmd && c.failedTestStreak === FAILED_TEST_DIAGNOSE) {
      c.failedTestStreak += 1;
      saveState(stateFile, state);
      return emitGuard(
        'deny',
        en
          ? `[burncap-thrashing] ${FAILED_TEST_DIAGNOSE} consecutive test failures. Stop retrying blindly — summarize the root-cause hypothesis and propose 1–2 concrete options to the user.`
          : `[burncap-thrashing] ${FAILED_TEST_DIAGNOSE} падений тестов подряд. Остановись: не перезапускай вслепую — сформулируй гипотезу первопричины и предложи 1–2 варианта решения.`,
        'failed_test_diagnose',
      );
    }
    if (c.consecutiveErrorStreak >= CONSECUTIVE_ERR_HARD) {
      const snip = c.lastErrorSnippet ? ` (${c.lastErrorSnippet})` : '';
      return emitGuard(
        'force_ask',
        en
          ? `[burncap-thrashing] ${c.consecutiveErrorStreak} consecutive failing commands${snip}. Confirm before running another command.`
          : `[burncap-thrashing] ${c.consecutiveErrorStreak} падающих команд подряд${snip}. Подтверди перед следующим запуском.`,
        'consecutive_err_hard',
      );
    }
    if (c.consecutiveErrorStreak === CONSECUTIVE_ERR_DIAGNOSE) {
      c.consecutiveErrorStreak += 1;
      saveState(stateFile, state);
      return emitGuard(
        'deny',
        en
          ? `[burncap-thrashing] ${CONSECUTIVE_ERR_DIAGNOSE} consecutive failing commands. Stop looping, inspect the error carefully, and change strategy.`
          : `[burncap-thrashing] ${CONSECUTIVE_ERR_DIAGNOSE} падающих команд подряд. Останови цикл, разбери ошибку и смени подход.`,
        'consecutive_err_diagnose',
      );
    }
    return { decision: 'allow' };
  }

  // 2. Track consecutive edits to the same code file
  const editedPath = extractEditedFilePath(toolName, args);
  if (!editedPath || NON_CODE_EXT_RE.test(editedPath)) {
    return { decision: 'allow' };
  }

  const key = normalizeFileKey(editedPath);
  const base = path.basename(editedPath);
  const nextCount = (c.fileEdits[key] || 0) + 1;
  c.fileEdits[key] = nextCount;

  const recent = Array.isArray(c.recentEdits[key])
    ? c.recentEdits[key].filter((ts) => now - ts <= RECENT_WINDOW_MS)
    : [];
  recent.push(now);
  c.recentEdits[key] = recent;
  const recentCount = recent.length;

  // Stage 3: hard stop (force_ask)
  if (nextCount >= HARD_EDIT_THRESHOLD || recentCount >= RECENT_HARD_EDITS) {
    saveState(stateFile, state);
    const snip = c.lastErrorSnippet ? ` — ${c.lastErrorSnippet}` : '';
    return emitGuard(
      'force_ask',
      en
        ? `[burncap-thrashing] \`${base}\` edited ${nextCount}× in a row (${recentCount}× in 15m) without a green check${snip}. Approve only if you want to continue editing.`
        : `[burncap-thrashing] Файл \`${base}\` правится уже ${nextCount}-й раз подряд (${recentCount}× за 15 мин) без зелёной проверки${snip}. Подтверди, если точно нужно продолжать.`,
      'file_edit_hard',
    );
  }

  // Stage 2: diagnose stop (deny)
  if (nextCount === DIAGNOSE_EDIT_THRESHOLD || recentCount === RECENT_DIAGNOSE_EDITS) {
    saveState(stateFile, state);
    return emitGuard(
      'deny',
      en
        ? `[burncap-thrashing] \`${base}\` edited ${nextCount}× without passing tests/build. Stop editing blindly: run a targeted test or step back and verify your root-cause hypothesis.`
        : `[burncap-thrashing] Файл \`${base}\` правится уже ${nextCount}-й раз без зелёных тестов/сборки. Останови правки: прогони точечный тест или перепроверь гипотезу причины.`,
      'file_edit_diagnose',
    );
  }

  // Stage 1: soft warning queued for next PreInvocation
  if (nextCount === SOFT_EDIT_THRESHOLD || recentCount === RECENT_SOFT_EDITS) {
    appendSoftWarning(
      c,
      en
        ? `BURNCAP THRASHING WARNING: \`${base}\` has been edited ${nextCount}× without a passing test/check. Run a targeted test or verify your root-cause hypothesis before editing again.`
        : `BURNCAP ПРЕДУПРЕЖДЕНИЕ: файл \`${base}\` правлен уже ${nextCount}× подряд без зелёной проверки. Прогони точечный тест или проверь гипотезу, прежде чем править снова.`,
    );
  }

  saveState(stateFile, state);
  return { decision: 'allow' };
}

/**
 * Handles PostToolUse on `run_command` for Thrashing & TOKEN DIET Guard.
 * @param {object} input
 * @param {{ settings?: object, stateFile?: string, now?: number }} [opts]
 * @returns {object}
 */
export function handleThrashingPostTool(input, opts = {}) {
  const settings = opts.settings || loadBurnCapSettings();
  if (resolveGuardMode(settings, 'thrashingGuard') === 'off') return {};

  const stateFile = opts.stateFile || DEFAULT_STATE_FILE;
  const now = opts.now ?? Date.now();
  const en = isEn(settings);
  const convId = String(input?.conversation_id || input?.conversationId || 'unknown');
  const args = input?.tool_input || input?.toolInput || input?.args || {};
  const cmd = String(args?.CommandLine || args?.commandLine || args?.command || '');

  const state = loadState(stateFile);
  const c = getConvState(state, convId);

  const failed = isCommandFailure(input);
  const isTestOrReset = TEST_OR_RESET_CMD_RE.test(cmd);
  const outText = extractOutputText(input);

  if (failed) {
    c.consecutiveErrorStreak = (c.consecutiveErrorStreak || 0) + 1;
    if (isTestOrReset) c.failedTestStreak = (c.failedTestStreak || 0) + 1;
    c.lastErrorSnippet = extractErrorSnippet(input);

    if (c.failedTestStreak === FAILED_TEST_SOFT) {
      c.pendingSoftWarning = en
        ? `BURNCAP THRASHING WARNING: ${FAILED_TEST_SOFT} consecutive failed test runs. Pause and check the root cause before another retry.`
        : `BURNCAP ПРЕДУПРЕЖДЕНИЕ: ${FAILED_TEST_SOFT} падения тестов подряд. Остановись и разбери причину, прежде чем запускать снова.`;
    } else if (c.consecutiveErrorStreak === CONSECUTIVE_ERR_SOFT) {
      c.pendingSoftWarning = en
        ? `BURNCAP THRASHING WARNING: ${CONSECUTIVE_ERR_SOFT} consecutive failed commands. Check syntax/assumptions before retrying.`
        : `BURNCAP ПРЕДУПРЕЖДЕНИЕ: ${CONSECUTIVE_ERR_SOFT} падающих команд подряд. Проверь синтаксис и гипотезу перед повтором.`;
    }
  } else {
    c.consecutiveErrorStreak = 0;
    if (isTestOrReset) {
      c.failedTestStreak = 0;
      c.fileEdits = {};
      c.lastErrorSnippet = '';
    }
  }

  // TOKEN DIET: warn when command output exceeds 12 KB
  if (outText.length >= LARGE_OUTPUT_CHARS && now - (c.lastLargeOutputWarnAt || 0) >= LARGE_OUTPUT_COOLDOWN_MS) {
    c.lastLargeOutputWarnAt = now;
    const kb = Math.round(outText.length / 1024);
    const dietMsg = en
      ? `TOKEN DIET (BurnCap): Last command returned ~${kb} KB of stdout. Filter future outputs (head/Select-Object -First 30, targeted test filter) to avoid inflating context.`
      : `TOKEN DIET (BurnCap): Последняя команда вернула ~${kb} КБ вывода. Фильтруй будущие команды (head / Select-Object -First 30, точечный тест), чтобы не раздувать контекст.`;
    c.pendingSoftWarning = c.pendingSoftWarning ? `${c.pendingSoftWarning}\n${dietMsg}` : dietMsg;
  }

  saveState(stateFile, state);
  return {};
}

/**
 * Handles PreInvocation for Thrashing & TOKEN DIET Guard (delivers queued soft warnings and resets turn streaks on user reply).
 * @param {object} input
 * @param {{ settings?: object, stateFile?: string }} [opts]
 * @returns {object}
 */
export function handleThrashingPreInvocation(input, opts = {}) {
  const settings = opts.settings || loadBurnCapSettings();
  if (resolveGuardMode(settings, 'thrashingGuard') === 'off') return {};

  const stateFile = opts.stateFile || DEFAULT_STATE_FILE;
  const convId = String(input?.conversation_id || input?.conversationId || 'unknown');
  const state = loadState(stateFile);
  const c = state[convId];
  if (!c) return {};

  const warning = c.pendingSoftWarning || '';
  c.pendingSoftWarning = '';

  // User responded -> reset active turn streaks so chosen strategy can proceed cleanly
  if (c.failedTestStreak >= FAILED_TEST_DIAGNOSE) c.failedTestStreak = 0;
  if (c.consecutiveErrorStreak >= CONSECUTIVE_ERR_DIAGNOSE) c.consecutiveErrorStreak = 0;
  for (const [k, v] of Object.entries(c.fileEdits || {})) {
    if (v >= DIAGNOSE_EDIT_THRESHOLD) c.fileEdits[k] = 0;
  }

  saveState(stateFile, state);

  if (!warning) return {};
  return {
    injectSteps: [
      {
        type: 'SYSTEM_MESSAGE',
        content: warning,
      },
    ],
  };
}

function main() {
  const mode = String(process.argv[2] || 'pre-tool').toLowerCase();
  const fallback = mode === 'pre-tool' ? { decision: 'allow' } : {};
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    if (!raw) {
      process.stdout.write(JSON.stringify(fallback));
      return;
    }
    const input = JSON.parse(raw);
    let result = fallback;
    if (mode === 'pre-tool') result = handleThrashingPreTool(input);
    else if (mode === 'post-tool') result = handleThrashingPostTool(input);
    else if (mode === 'pre-invocation') result = handleThrashingPreInvocation(input);
    process.stdout.write(JSON.stringify(result));
  } catch {
    process.stdout.write(JSON.stringify(fallback));
  }
}

const isDirectRun =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main();
}
