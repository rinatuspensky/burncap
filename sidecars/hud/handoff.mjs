import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractChatTitle } from './conversations.mjs';

const { getOsAdapter } = await import(
  pathToFileURL(path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', '..', 'adapters', 'os', 'index.mjs')).href
);

const DEFAULT_OS = getOsAdapter();
const DEFAULT_BRAIN_DIR = path.join(DEFAULT_OS.getAntigravityHome(), 'brain');
const DEFAULT_ANNOTATIONS_DIR = path.join(DEFAULT_OS.getAntigravityHome(), 'annotations');

const HANDOFF_EDIT_TOOLS = new Set([
  'edit_file',
  'write_file',
  'replace_content',
  'replace_in_files',
  'replace_symbol_body',
  'insert_after_symbol',
  'insert_before_symbol',
]);

export function unquoteArgPath(raw) {
  let s = String(raw || '').trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      s = JSON.parse(s);
    } catch {
      s = s.slice(1, -1);
    }
  }
  return s.replace(/\\/g, '/').trim();
}

export function cleanUserRequestText(raw) {
  let txt = String(raw || '');
  const m = txt.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (m) txt = m[1];
  txt = txt.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
  txt = txt.replace(/\s+/g, ' ').trim();
  return txt;
}

/**
 * Builds a ready-to-paste handoff prompt for continuing work in a fresh Antigravity chat (0 LLM tokens).
 * @param {string} convId
 * @param {{ title?: string, lang?: string, brainDir?: string, annotationsDir?: string }} [opts]
 */
export function buildHandoffPrompt(convId, opts = {}) {
  const brainDir = opts.brainDir || DEFAULT_BRAIN_DIR;
  const annotationsDir = opts.annotationsDir || DEFAULT_ANNOTATIONS_DIR;
  const lang = opts.lang === 'en' ? 'en' : 'ru';
  const convDir = path.join(brainDir, convId);
  const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
  const title = (opts.title || extractChatTitle(transcriptPath, convId, annotationsDir) || convId.slice(0, 8)).trim();
  const transcriptPosix = transcriptPath.replace(/\\/g, '/');

  const userRequests = [];
  const editedFiles = [];
  const editedSet = new Set();
  let lastReply = '';

  if (fs.existsSync(transcriptPath)) {
    try {
      const raw = fs.readFileSync(transcriptPath, 'utf8');
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let obj;
        try {
          obj = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (obj.type === 'USER_INPUT' && obj.content) {
          const clean = cleanUserRequestText(obj.content);
          if (clean && !/^\/?(compact|цена|cena|cost)\b/i.test(clean)) {
            userRequests.push(clean.length > 160 ? `${clean.slice(0, 157)}…` : clean);
          }
        } else if (obj.type === 'PLANNER_RESPONSE') {
          if (typeof obj.content === 'string' && obj.content.trim()) {
            lastReply = obj.content.trim();
          }
          if (Array.isArray(obj.tool_calls)) {
            for (const tc of obj.tool_calls) {
              const name = String(tc?.name || '');
              if (!HANDOFF_EDIT_TOOLS.has(name)) continue;
              const p = unquoteArgPath(tc?.args?.Path || tc?.args?.path || tc?.args?.relative_path || '');
              if (!p || p.includes('/scratch/') || p.endsWith('/.cwd_keep')) continue;
              if (!editedSet.has(p)) {
                editedSet.add(p);
                editedFiles.push(p);
              }
            }
          }
        }
      }
    } catch {
      // Fall back to minimal handoff if transcript cannot be parsed
    }
  }

  const artifacts = [];
  try {
    if (fs.existsSync(convDir)) {
      for (const f of fs.readdirSync(convDir, { withFileTypes: true })) {
        if (f.isFile() && f.name.endsWith('.md')) {
          artifacts.push(path.join(convDir, f.name).replace(/\\/g, '/'));
        }
      }
    }
  } catch {
    // Non-critical
  }

  const recentRequests = userRequests.slice(-4);
  const recentFiles = editedFiles.slice(-10);
  const replyClip = lastReply
    ? (lastReply.replace(/\n{3,}/g, '\n\n').slice(0, 550) + (lastReply.length > 550 ? '…' : ''))
    : '';

  const lines = [];
  if (lang === 'en') {
    lines.push(`Continuing work from previous chat: [${title}](conversation://${convId})`);
    lines.push(`Conversation ID: \`${convId}\``);
    lines.push(`Transcript (read only targeted tail lines if details are missing): \`${transcriptPosix}\``);
    lines.push('');
    lines.push('## Auto-Context Summary');
    if (recentRequests.length) {
      lines.push('- **Recent requests:**');
      recentRequests.forEach((r, i) => lines.push(`  ${i + 1}. ${r}`));
    }
    if (recentFiles.length) lines.push(`- **Touched files:** ${recentFiles.map((f) => `\`${f}\``).join(', ')}`);
    if (artifacts.length) lines.push(`- **Artifacts:** ${artifacts.map((a) => `\`${a}\``).join(', ')}`);
    if (replyClip) lines.push(`- **Where we stopped:** ${replyClip}`);
    lines.push('');
    lines.push('## Next step');
    lines.push('Briefly confirm in 1–2 lines that you picked up the context, then wait for my next instruction.');
  } else {
    lines.push(`Продолжаем работу из прошлой беседы: [${title}](conversation://${convId})`);
    lines.push(`ID беседы: \`${convId}\``);
    lines.push(`Транскрипт (если не хватит деталей — читай точечно последние строки, не целиком): \`${transcriptPosix}\``);
    lines.push('');
    lines.push('## Контекст (авто-выжимка из прошлой беседы)');
    if (recentRequests.length) {
      lines.push('- **Последние запросы:**');
      recentRequests.forEach((r, i) => lines.push(`  ${i + 1}. ${r}`));
    }
    if (recentFiles.length) lines.push(`- **Изменённые файлы:** ${recentFiles.map((f) => `\`${f}\``).join(', ')}`);
    if (artifacts.length) lines.push(`- **Артефакты:** ${artifacts.map((a) => `\`${a}\``).join(', ')}`);
    if (replyClip) lines.push(`- **На чём остановились:** ${replyClip}`);
    lines.push('');
    lines.push('## Следующий шаг');
    lines.push('Коротко (1–2 строки) подтверди, что подхватил контекст, и жди мою следующую задачу.');
  }

  return {
    convId,
    title,
    transcriptPath: transcriptPosix,
    prompt: lines.join('\n'),
  };
}
