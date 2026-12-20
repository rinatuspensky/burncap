#!/usr/bin/env node
/**
 * BurnCap Token Guard (PreToolUse hook for Antigravity).
 * Universal anti-bloat protection — works out-of-the-box on any machine (Windows / macOS / Linux):
 *  1. Heavy PDF & media files (force_ask above BurnCap settings limits).
 *  2. Large text/code files (> 20 KB) read without StartLine..EndLine (<= 250 lines).
 *  3. Raw tool dumps (.system_generated/steps/<N>/output.txt, transcript_full.jsonl) & minified JSON blobs.
 *  4. Heavy MCP SQL queries: blocks SELECT * and unbounded SELECT without LIMIT <= 50.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadBurnCapSettings } from '../core/settings.mjs';
import { resolveGuardMode, recordGuardEvent } from '../core/guard-modes.mjs';

const PDF_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?)$/i;
const MEDIA_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?|png|jpe?g|webp|gif|bmp|tiff?|heic|mp4|mov|avi|mkv|webm|mp3|wav|m4a|ogg|flac)$/i;
const RAW_DUMP_PATH_RE = /(?:^|[\\/])\.system_generated[\\/](?:steps[\\/]\d+[\\/]output\.txt|logs[\\/]transcript_full\.jsonl)$/i;
const JSON_OR_LOG_EXT_RE = /\.(json|jsonl|log|txt)$/i;

export const MAX_WHOLE_FILE_BYTES = 20 * 1024;
export const MAX_READ_WINDOW_LINES = 250;
export const MAX_DUMP_WINDOW_LINES = 120;
export const MAX_DB_ROWS = 50;
export const MINIFIED_CHECK_BYTES = 12 * 1024;

function isEn(settings) {
  return settings?.lang === 'en';
}

function inspectMinifiedDump(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(16384);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    const sample = buf.subarray(0, bytesRead).toString('utf8');
    const lines = sample.split(/\r?\n/);
    const avgLineLen = bytesRead / Math.max(1, lines.length);
    const maxLineLen = lines.reduce((m, l) => Math.max(m, l.length), 0);
    return avgLineLen > 600 || maxLineLen > 4000;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors
      }
    }
  }
}

function parsePositiveLineNum(v) {
  if (typeof v === 'number') {
    return Number.isInteger(v) && v >= 1 ? v : null;
  }
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    return Number.isInteger(n) && n >= 1 ? n : null;
  }
  return null;
}

function handleGuardHit(guard, mode, decision, reason, rule, opts = {}) {
  if (mode === 'off') return { decision: 'allow' };
  if (mode === 'warn') {
    recordGuardEvent({ guard, mode: 'warn', action: 'warn', rule }, opts);
    return { decision: 'allow' };
  }
  recordGuardEvent({ guard, mode: 'block', action: 'block', rule }, opts);
  return { decision, reason };
}

/**
 * Evaluates a `read_file` call against BurnCap file & anti-bloat limits.
 * @param {object} args
 * @param {object} settings
 * @param {{ eventsFile?: string, now?: number, skipLog?: boolean }} [opts]
 * @returns {{ decision: 'allow'|'deny'|'force_ask', reason?: string }}
 */
export function evaluateReadFileGuard(args, settings, opts = {}) {
  const rawPath = String(args?.Path ?? args?.path ?? '').trim();
  if (!rawPath) return { decision: 'allow' };

  const en = isEn(settings);
  const base = path.basename(rawPath);
  const isDump = RAW_DUMP_PATH_RE.test(rawPath);

  const start = parsePositiveLineNum(args?.StartLine ?? args?.startLine ?? args?.start_line);
  const end = parsePositiveLineNum(args?.EndLine ?? args?.endLine ?? args?.end_line);
  const maxWindow = isDump ? MAX_DUMP_WINDOW_LINES : MAX_READ_WINDOW_LINES;
  const hasBoundedWindow =
    start !== null &&
    end !== null &&
    end >= start &&
    end - start <= maxWindow;

  let stat = null;
  try {
    if (fs.existsSync(rawPath)) {
      const s = fs.statSync(rawPath);
      if (s.isFile()) stat = s;
    }
  } catch {
    stat = null;
  }

  // 1. Heavy PDF & media files (controlled by fileGuard mode)
  if (!isDump && MEDIA_EXT_RE.test(base)) {
    const fileMode = resolveGuardMode(settings, 'fileGuard');
    if (fileMode === 'off' || !stat) return { decision: 'allow' };
    const isPdf = PDF_EXT_RE.test(base);
    const limitBytes = Math.round((isPdf ? (settings.maxPdfMb || 2) : (settings.maxMediaMb || 5)) * 1024 * 1024);
    if (stat.size > limitBytes) {
      const sizeMb = (stat.size / (1024 * 1024)).toFixed(1);
      const reason = en
        ? `[burncap-anti-bloat] ${isPdf ? 'Document' : 'Media file'} \`${base}\` (${sizeMb} MB) exceeds the BurnCap limit and will burn significant context tokens. Approve only if reading it whole is required, or extract the needed section via script.`
        : `[burncap-anti-bloat] ${isPdf ? 'Документ' : 'Медиафайл'} \`${base}\` (${sizeMb} МБ) превышает лимит BurnCap и сожжёт много токенов. Подтверди, если точно нужно читать целиком, или извлеки нужную часть скриптом.`;
      return handleGuardHit('fileGuard', fileMode, 'force_ask', reason, isPdf ? 'large_pdf' : 'large_media', opts);
    }
    return { decision: 'allow' };
  }

  const antiBloatMode = resolveGuardMode(settings, 'antiBloatGuard');
  if (antiBloatMode === 'off') return { decision: 'allow' };

  // 2. Raw tool dumps (.system_generated/steps/<N>/output.txt, transcript_full.jsonl)
  if (isDump) {
    if (!hasBoundedWindow) {
      const kb = stat ? ` (${Math.round(stat.size / 1024)} KB)` : '';
      const reason = en
        ? `[burncap-anti-bloat] Reading raw dump \`${base}\`${kb} without a narrow StartLine..EndLine (<= ${MAX_DUMP_WINDOW_LINES} lines) is blocked. Filter needed keys via script/grep instead.`
        : `[burncap-anti-bloat] Запрещено читать сырой дамп \`${base}\`${kb} целиком без узкого диапазона StartLine..EndLine (<= ${MAX_DUMP_WINDOW_LINES} строк). Отфильтруй нужные поля скриптом или поиском.`;
      return handleGuardHit('antiBloatGuard', antiBloatMode, 'deny', reason, 'raw_dump_unbounded', opts);
    }
    if (stat && stat.size > MINIFIED_CHECK_BYTES && inspectMinifiedDump(rawPath)) {
      const kb = Math.round(stat.size / 1024);
      const reason = en
        ? `[burncap-anti-bloat] Dump \`${base}\` (${kb} KB) contains long minified lines that will flood context even with a line range. Extract only needed keys with a short script (< 3 KB).`
        : `[burncap-anti-bloat] Дамп \`${base}\` (${kb} КБ) содержит длинные неформатированные строки — даже узкий диапазон зальёт десятки КБ в контекст. Извлеки нужные поля коротким скриптом (< 3 КБ).`;
      return handleGuardHit('antiBloatGuard', antiBloatMode, 'deny', reason, 'raw_dump_minified', opts);
    }
    return { decision: 'allow' };
  }

  if (!stat) return { decision: 'allow' };

  // 3. Minified JSON/log dumps (> 12 KB with huge lines)
  if (JSON_OR_LOG_EXT_RE.test(base) && stat.size > MINIFIED_CHECK_BYTES && inspectMinifiedDump(rawPath)) {
    const kb = Math.round(stat.size / 1024);
    const reason = en
      ? `[burncap-anti-bloat] File \`${base}\` (${kb} KB) is minified/single-line JSON or log. Extract only needed keys via script instead of read_file.`
      : `[burncap-anti-bloat] Файл \`${base}\` (${kb} КБ) содержит длинный неформатированный JSON/лог — чтение через read_file раздует контекст. Извлеки нужные ключи коротким скриптом.`;
    return handleGuardHit('antiBloatGuard', antiBloatMode, 'deny', reason, 'minified_file', opts);
  }

  // 4. Large text/code files (> 20 KB) read without StartLine..EndLine (<= 250 lines)
  if (stat.size > MAX_WHOLE_FILE_BYTES && !hasBoundedWindow) {
    const kb = Math.round(stat.size / 1024);
    const reason = en
      ? `[burncap-anti-bloat] File \`${base}\` (${kb} KB) is too large to read whole — pass StartLine..EndLine (<= ${MAX_READ_WINDOW_LINES} lines) or locate the target lines with search first.`
      : `[burncap-anti-bloat] Файл \`${base}\` (${kb} КБ) слишком большой для чтения целиком — укажи диапазон StartLine..EndLine (<= ${MAX_READ_WINDOW_LINES} строк) или сначала найди нужные строки поиском.`;
    return handleGuardHit('antiBloatGuard', antiBloatMode, 'deny', reason, 'large_file', opts);
  }

  return { decision: 'allow' };
}

/**
 * Evaluates an MCP SQL query call (`call_mcp_tool`) against SELECT * and missing/excessive LIMIT.
 * @param {object} args
 * @param {object} settings
 * @param {{ eventsFile?: string, now?: number, skipLog?: boolean }} [opts]
 * @returns {{ decision: 'allow'|'deny', reason?: string }}
 */
export function evaluateSqlGuard(args, settings, opts = {}) {
  const antiBloatMode = resolveGuardMode(settings, 'antiBloatGuard');
  if (antiBloatMode === 'off') return { decision: 'allow' };

  const innerArgs = args?.Arguments ?? args?.arguments ?? args ?? {};
  const sqlText = String(innerArgs?.query ?? innerArgs?.sql ?? innerArgs?.statement ?? '').trim();
  if (!sqlText) return { decision: 'allow' };

  const en = isEn(settings);
  const server = String(args?.ServerName ?? args?.serverName ?? 'MCP');

  // Strip comments and string literals before checking SQL shape
  const stripped = sqlText
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");

  // 1. Block SELECT * / SELECT alias.* (allow COUNT(*) and EXISTS(SELECT ...))
  const withoutCountStar = stripped.replace(/\bCOUNT\s*\(\s*\*\s*\)/gi, 'COUNT(1)');
  if (/\bSELECT\s+(?:DISTINCT\s+)?(?:[a-z_][a-z0-9_]*\.\*|\*)(?=\s|,|\bFROM\b|$)/i.test(withoutCountStar)) {
    const reason = en
      ? `[burncap-anti-bloat] SELECT * is blocked on DB (${server}): wide JSON/text columns bloat context. List only the required columns explicitly.`
      : `[burncap-anti-bloat] Запрещён SELECT * в БД (${server}): широкие JSON/текстовые колонки раздувают контекст. Перечисли только нужные колонки явно.`;
    return handleGuardHit('antiBloatGuard', antiBloatMode, 'deny', reason, 'sql_select_star', opts);
  }

  // Only enforce LIMIT on top-level SELECT / WITH ... SELECT (skip EXPLAIN, SHOW, DESCRIBE, DDL/DML)
  const isSelectQuery = /^\s*(?:WITH\b[\s\S]+?\bSELECT\b|SELECT\b)/i.test(stripped);
  if (!isSelectQuery) return { decision: 'allow' };

  // Allow pure scalar aggregations without GROUP BY (e.g., SELECT COUNT(*), MAX(id) FROM ...)
  const isPureScalarAgg =
    /\bSELECT\s+(?:COUNT|SUM|AVG|MIN|MAX)\s*\(/i.test(stripped) && !/\bGROUP\s+BY\b/i.test(stripped);
  if (isPureScalarAgg) return { decision: 'allow' };

  const limitMatch = stripped.match(/\bLIMIT\s+(\d+)\b/i);
  const fetchMatch = stripped.match(/\bFETCH\s+FIRST\s+(\d+)\s+ROWS?\b/i);
  const topMatch = stripped.match(/\bSELECT\s+(?:DISTINCT\s+)?TOP\s+(\d+)\b/i);
  const sqlLimit = limitMatch
    ? Number(limitMatch[1])
    : fetchMatch
      ? Number(fetchMatch[1])
      : topMatch
        ? Number(topMatch[1])
        : null;

  const argLimitRaw = innerArgs?.limit ?? innerArgs?.maxRows ?? innerArgs?.max_rows;
  const argLimit = typeof argLimitRaw === 'number' && Number.isFinite(argLimitRaw) ? argLimitRaw : null;
  const effectiveLimit = sqlLimit ?? argLimit;

  if (effectiveLimit !== null && effectiveLimit > MAX_DB_ROWS) {
    const reason = en
      ? `[burncap-anti-bloat] LIMIT ${effectiveLimit} is too large (max ${MAX_DB_ROWS} rows per query). Narrow with WHERE or aggregate with COUNT/GROUP BY.`
      : `[burncap-anti-bloat] Слишком большой LIMIT ${effectiveLimit} в SQL (максимум ${MAX_DB_ROWS} строк за запрос). Сузь выборку через WHERE или агрегацию (COUNT/GROUP BY).`;
    return handleGuardHit('antiBloatGuard', antiBloatMode, 'deny', reason, 'sql_limit_too_large', opts);
  }

  if (effectiveLimit === null) {
    const reason = en
      ? `[burncap-anti-bloat] Unbounded SQL SELECT on (${server}). Add \`LIMIT <= ${MAX_DB_ROWS}\` so a single query does not flood the chat context.`
      : `[burncap-anti-bloat] Запрос к БД (${server}) без компактного лимита. Укажи \`LIMIT <= ${MAX_DB_ROWS}\`, чтобы один запрос не залил чат десятками КБ.`;
    return handleGuardHit('antiBloatGuard', antiBloatMode, 'deny', reason, 'sql_unbounded', opts);
  }

  return { decision: 'allow' };
}

/**
 * Main PreToolUse dispatcher for BurnCap Token Guard.
 * @param {object} input
 * @param {object} [settingsOverride]
 * @param {{ eventsFile?: string, now?: number, skipLog?: boolean }} [opts]
 * @returns {{ decision: 'allow'|'deny'|'force_ask', reason?: string }}
 */
export function evaluateTokenGuard(input, settingsOverride, opts = {}) {
  const settings = settingsOverride || loadBurnCapSettings();
  const toolName = String(input?.tool_name || input?.toolName || '').toLowerCase();
  const args = input?.tool_input || input?.toolInput || input?.args || {};

  if (toolName === 'read_file' || toolName === 'view_file') {
    return evaluateReadFileGuard(args, settings, opts);
  }
  if (toolName === 'call_mcp_tool') {
    return evaluateSqlGuard(args, settings, opts);
  }
  return { decision: 'allow' };
}

function main() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    if (!raw) {
      process.stdout.write(JSON.stringify({ decision: 'allow' }));
      return;
    }
    const input = JSON.parse(raw);
    const result = evaluateTokenGuard(input);
    process.stdout.write(JSON.stringify(result));
  } catch {
    process.stdout.write(JSON.stringify({ decision: 'allow' }));
  }
}

const isDirectRun =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  main();
}
