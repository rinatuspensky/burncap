import fs from 'node:fs';
import {
  normalizePath,
  inferProjectFromPath,
  extractEditedFilesFromToolArgs,
} from './helpers.mjs';

/**
 * Extracts a short readable title from a Codex rollout JSONL file.
 * @param {string} filePath
 * @param {string} fallbackId
 */
export function extractCodexSessionTitle(filePath, fallbackId = '') {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < Math.min(lines.length, 80); i++) {
      const line = lines[i].trim();
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj?.type === 'event_msg' && obj?.payload?.type === 'user_message') {
        const msg = String(obj.payload.message || obj.payload.text || '').trim();
        if (msg) return msg.replace(/\s+/g, ' ').slice(0, 72);
      }
      if (obj?.type === 'response_item' && obj?.payload?.role === 'user') {
        const content = obj.payload.content;
        const text = Array.isArray(content)
          ? content.map((c) => c?.text || c?.input_text || '').join(' ').trim()
          : String(content || '').trim();
        if (text && !text.startsWith('<environment_context>')) {
          return text.replace(/\s+/g, ' ').slice(0, 72);
        }
      }
    }
  } catch {
    // ignore read errors
  }
  return fallbackId ? `Codex ${fallbackId.slice(0, 8)}` : 'Codex session';
}

/**
 * Builds a clean handoff prompt from a Codex rollout JSONL file so the user can continue
 * in a fresh Codex chat without carrying bloated context.
 * @param {string} sessionId
 * @param {string} rolloutPath
 * @param {{ title?: string, lang?: string }} [opts]
 */
export function buildCodexHandoffPrompt(sessionId, rolloutPath, opts = {}) {
  const isEn = String(opts.lang || 'ru').toLowerCase() === 'en';
  const title = opts.title || extractCodexSessionTitle(rolloutPath, sessionId);
  const requests = [];
  const editedFiles = new Set();
  let cwd = '';
  let lastReply = '';

  if (rolloutPath && fs.existsSync(rolloutPath)) {
    const raw = fs.readFileSync(rolloutPath, 'utf8');
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const payload = obj?.payload || {};
      if ((obj.type === 'session_meta' || obj.type === 'turn_context') && payload.cwd) {
        cwd = String(payload.cwd);
      }
      if (obj.type === 'event_msg' && payload.type === 'user_message' && payload.message) {
        const clean = String(payload.message).replace(/\s+/g, ' ').trim();
        if (clean) requests.push(clean.slice(0, 240));
      } else if (obj.type === 'event_msg' && payload.type === 'agent_message' && payload.message) {
        const clean = String(payload.message).trim();
        if (clean) lastReply = clean.slice(0, 600);
      } else if (obj.type === 'response_item') {
        if (payload.type === 'message' && payload.role === 'user') {
          const txt = Array.isArray(payload.content)
            ? payload.content.map((c) => c?.text || c?.input_text || '').join(' ').trim()
            : String(payload.content || '').trim();
          if (txt && !txt.startsWith('<environment_context>')) {
            requests.push(txt.replace(/\s+/g, ' ').slice(0, 240));
          }
        } else if (payload.type === 'message' && payload.role === 'assistant') {
          const txt = Array.isArray(payload.content)
            ? payload.content.map((c) => c?.text || c?.output_text || '').join(' ').trim()
            : String(payload.content || '').trim();
          if (txt) lastReply = txt.slice(0, 600);
        } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
          const files = extractEditedFilesFromToolArgs(payload.arguments ?? payload.input ?? '');
          for (const f of files) editedFiles.add(f);
        }
      }
    }
  }

  const project = inferProjectFromPath(cwd, '');
  const recentReqs = requests.slice(-4);
  const filesList = [...editedFiles].slice(0, 12);

  const lines = isEn
    ? [
        `Continue work from previous Codex session (${sessionId.slice(0, 8)}): "${title}".`,
        project ? `Project: ${project}` : '',
        recentReqs.length ? `\nRecent user goals:\n${recentReqs.map((r) => `- ${r}`).join('\n')}` : '',
        filesList.length ? `\nTouched files:\n${filesList.map((f) => `- ${f}`).join('\n')}` : '',
        lastReply ? `\nLast assistant summary:\n${lastReply}` : '',
        '\nDo not re-read the whole repo. Pick up from the current state and verify changes.',
      ]
    : [
        `Продолжаем задачу из прошлой сессии Codex (${sessionId.slice(0, 8)}): «${title}».`,
        project ? `Проект: ${project}` : '',
        recentReqs.length ? `\nПоследние запросы:\n${recentReqs.map((r) => `- ${r}`).join('\n')}` : '',
        filesList.length ? `\nЗатронутые файлы:\n${filesList.map((f) => `- ${f}`).join('\n')}` : '',
        lastReply ? `\nНа чём остановились:\n${lastReply}` : '',
        '\nНе перечитывай весь репозиторий заново — подхвати с текущего состояния и проверь результат.',
      ];

  return {
    agent: 'codex',
    convId: sessionId,
    title,
    project,
    editedFiles: filesList,
    transcriptPath: normalizePath(rolloutPath),
    prompt: lines.filter(Boolean).join('\n'),
  };
}
