/**
 * BurnCap Codex Runtime Watchdog Hook (0 model tokens).
 * Handles OpenAI Codex ~/.codex/hooks.json events:
 * - UserPromptSubmit: checks current session context window & warns before 2x tier / bloat.
 * - PreToolUse: blocks unfiltered dumps of huge files (>250KB) in Bash/shell commands.
 */
import fs from 'node:fs';
import path from 'node:path';
import { analyzeCodexSession } from './parser.mjs';
import { loadPricing, getModelPricingInfo } from '../../../core/index.mjs';

const YELLOW_WINDOW = 70_000;
const RED_WINDOW = 110_000;
const MAX_UNFILTERED_FILE_BYTES = 250 * 1024;

const UNFILTERED_READ_RE = /^\s*(?:cat|type|Get-Content|gc)\s+["']?([^"'\s|;&>]+)["']?\s*$/i;
const BOUNDED_FILTER_RE = /\|\s*(?:head|tail|Select-Object|findstr|grep|rg|awk|sed)\b|-TotalCount\b|-First\b|-Tail\b/i;

function fmtK(n) {
  return `${Math.round(Number(n || 0) / 1000)}K`;
}

/**
 * Evaluates a Codex hook payload purely (for unit tests and stdin runner).
 * @param {object} payload
 * @param {{ maxFileBytes?: number, pricing?: object }} [opts]
 * @returns {{ exitCode: number, stdout?: string, stderr?: string }}
 */
export function evaluateCodexHookEvent(payload, opts = {}) {
  if (!payload || typeof payload !== 'object') return { exitCode: 0 };
  const eventName = String(payload.hook_event_name || '');
  const maxFileBytes = Number(opts.maxFileBytes || MAX_UNFILTERED_FILE_BYTES);

  // 1. PreToolUse: guard against unfiltered dumping of huge files into context
  if (eventName === 'PreToolUse') {
    const toolName = String(payload.tool_name || '').toLowerCase();
    const isShell =
      toolName === 'bash' ||
      toolName === 'shell' ||
      toolName === 'exec_command' ||
      toolName === 'local_shell';
    if (!isShell) return { exitCode: 0 };

    const input = payload.tool_input || {};
    const cmd = Array.isArray(input.command)
      ? input.command.join(' ')
      : String(input.command || input.cmd || '');
    if (!cmd || BOUNDED_FILTER_RE.test(cmd)) return { exitCode: 0 };

    const match = cmd.match(UNFILTERED_READ_RE);
    if (!match) return { exitCode: 0 };

    const rawFile = match[1];
    const resolved = path.isAbsolute(rawFile)
      ? rawFile
      : path.resolve(payload.cwd || process.cwd(), rawFile);

    try {
      const st = fs.statSync(resolved);
      if (st.isFile() && st.size > maxFileBytes) {
        const kb = Math.round(st.size / 1024);
        const reason =
          `[BurnCap Watchdog] Блокировка чтения огромного файла целиком (${path.basename(resolved)}, ${kb} KB > ${Math.round(maxFileBytes / 1024)} KB). ` +
          'Используй head/tail, Select-Object -First или точечный поиск (rg/Select-String), чтобы не сжечь контекст.';
        return {
          exitCode: 2,
          stdout: JSON.stringify({ permissionDecision: 'deny', reason }),
          stderr: reason,
        };
      }
    } catch {
      // File doesn't exist or inaccessible — let the tool handle it normally
    }
    return { exitCode: 0 };
  }

  // 2. UserPromptSubmit: 0-token context window alert before hitting 2x pricing / bloat
  if (eventName === 'UserPromptSubmit') {
    const transcriptPath = String(payload.transcript_path || '');
    if (!transcriptPath || !fs.existsSync(transcriptPath)) return { exitCode: 0 };

    const pricing = opts.pricing || loadPricing();
    const stats = analyzeCodexSession(String(payload.session_id || 'codex'), transcriptPath, pricing);
    if (!stats || stats.currentWindow < YELLOW_WINDOW) return { exitCode: 0 };

    const activeModel = stats.timeline?.length
      ? stats.timeline[stats.timeline.length - 1].model
      : String(payload.model || 'gpt-5.3-codex');
    const tierInfo = getModelPricingInfo(activeModel);
    const tierThreshold = tierInfo.tieredMultiplier > 1 ? tierInfo.tieredThreshold : 272_000;

    if (stats.currentWindow >= tierThreshold && tierInfo.tieredMultiplier > 1) {
      const msg =
        `[BurnCap Watchdog] 🔴 КРИТИЧЕСКОЕ ОКНО: ${fmtK(stats.currentWindow)} токенов (тариф ${tierInfo.tieredMultiplier}x после ${fmtK(tierThreshold)}). ` +
        `Текущий чек: $${stats.grandCost.toFixed(2)}. Сделай /compact или перенеси задачу в новый чат через handoff в BurnCap HUD.`;
      return { exitCode: 0, stdout: msg };
    }

    if (stats.currentWindow >= RED_WINDOW) {
      const msg =
        `[BurnCap Watchdog] 🟠 Высокое окно контекста: ${fmtK(stats.currentWindow)} токенов (чек $${stats.grandCost.toFixed(2)}, рост ${stats.stepMultiplier}x). ` +
        'После завершения текущего шага рекомендуется выполнить /compact.';
      return { exitCode: 0, stdout: msg };
    }

    const msg =
      `[BurnCap Watchdog] 🟡 Окно контекста: ${fmtK(stats.currentWindow)} токенов (чек $${stats.grandCost.toFixed(2)}). Держи вывод команд компактным.`;
    return { exitCode: 0, stdout: msg };
  }

  return { exitCode: 0 };
}

/**
 * Reads JSON payload from stdin, evaluates Codex hook, and writes stdout/stderr + exit code.
 */
export async function runCodexHookFromStdin() {
  let raw = '';
  for await (const chunk of process.stdin) {
    raw += chunk;
  }
  const trimmed = raw.trim();
  if (!trimmed) return 0;

  let payload;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    return 0;
  }

  const res = evaluateCodexHookEvent(payload);
  if (res.stdout) process.stdout.write(`${res.stdout}\n`);
  if (res.stderr) process.stderr.write(`${res.stderr}\n`);
  return res.exitCode;
}
