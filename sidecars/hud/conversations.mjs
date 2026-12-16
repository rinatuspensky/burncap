import fs from 'node:fs';
import path from 'node:path';

const SAFE_CONV_ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;
const RECENT_WINDOW_MS = 14 * 24 * 3600 * 1000;
const subagentCache = new Map();

export function isValidConvId(id) {
  return typeof id === 'string' && SAFE_CONV_ID_RE.test(id);
}

export function readAnnotationTitle(convId, annotationsDir) {
  try {
    const annPath = path.join(annotationsDir, `${convId}.pbtxt`);
    const raw = fs.readFileSync(annPath, 'utf8');
    const m = raw.match(/(?:^|\s)title:"((?:\\.|[^"\\])*)"/);
    if (!m) return '';
    const unescaped = m[1]
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
      .replace(/\\n/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!unescaped) return '';
    return unescaped.length > 52 ? `${unescaped.slice(0, 52)}…` : unescaped;
  } catch {
    return '';
  }
}

export function sanitizeChatTitle(raw, fallback = '') {
  let txt = String(raw || '');
  const m = txt.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (m) txt = m[1];
  txt = txt.replace(/The following is a\s*<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, ' ');
  txt = txt.replace(/The following is a\s*<SYSTEM_MESSAGE>[\s\S]*/gi, ' ');
  txt = txt.replace(/<\/?(?:SYSTEM_MESSAGE|USER_REQUEST|ADDITIONAL_METADATA|CONTEXT)[^>]*>/gi, ' ');
  txt = txt.replace(/\s+/g, ' ').trim();
  if (!txt) return fallback;
  return txt.length > 52 ? `${txt.slice(0, 52)}…` : txt;
}

export function extractChatTitle(transcriptPath, fallbackId, annotationsDir) {
  const liveTitle = annotationsDir ? readAnnotationTitle(fallbackId, annotationsDir) : '';
  if (liveTitle) return liveTitle;
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    const firstLine = buf.toString('utf8', 0, bytes).split('\n')[0];
    if (!firstLine) return fallbackId.slice(0, 8);
    const obj = JSON.parse(firstLine);
    return sanitizeChatTitle(obj.content, fallbackId.slice(0, 8));
  } catch {
    return fallbackId.slice(0, 8);
  }
}

export function isBtwTranscript(transcriptPath, fallbackId, annotationsDir) {
  if (annotationsDir && readAnnotationTitle(fallbackId, annotationsDir)) return false;
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    const firstLine = buf.toString('utf8', 0, bytes).split('\n')[0];
    if (!firstLine) return false;
    const obj = JSON.parse(firstLine);
    return Number(obj?.step_index) > 0;
  } catch {
    return false;
  }
}

export function hasSubagentCalls(transcriptPath, stat = null) {
  try {
    const st = stat || fs.statSync(transcriptPath);
    const cached = subagentCache.get(transcriptPath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      return cached.hasSubagents;
    }

    const CHUNK = 32768;
    const OVERLAP = 32;
    const buf = Buffer.alloc(CHUNK);
    const fd = fs.openSync(transcriptPath, 'r');
    let found = false;
    let tail = '';
    try {
      let pos = 0;
      while (pos < st.size) {
        const bytes = fs.readSync(fd, buf, 0, CHUNK, pos);
        if (bytes <= 0) break;
        const text = tail + buf.toString('utf8', 0, bytes);
        if (
          text.includes('"invoke_subagent"') ||
          text.includes('"swarm"') ||
          text.includes('"run_workflow"')
        ) {
          found = true;
          break;
        }
        tail = text.length > OVERLAP ? text.slice(-OVERLAP) : text;
        pos += bytes;
      }
    } finally {
      fs.closeSync(fd);
    }

    if (subagentCache.size > 200) subagentCache.clear();
    subagentCache.set(transcriptPath, { mtimeMs: st.mtimeMs, size: st.size, hasSubagents: found });
    return found;
  } catch {
    return false;
  }
}

export function listRecentConversations(brainDir, annotationsDir, limit = 15) {
  if (!fs.existsSync(brainDir)) return [];
  const cutoffMs = Date.now() - RECENT_WINDOW_MS;
  const items = [];
  for (const d of fs.readdirSync(brainDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dirPath = path.join(brainDir, d.name);
    const tf = path.join(dirPath, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      const st = fs.statSync(tf);
      if (st.size < 20 || st.mtimeMs < cutoffMs) continue;
      items.push({ id: d.name, mtimeMs: st.mtimeMs, size: st.size, stat: st, transcriptPath: tf });
    } catch {
      // skip missing transcript
    }
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items.slice(0, limit).map((it) => ({
    id: it.id,
    shortId: it.id.slice(0, 8),
    mtimeMs: it.mtimeMs,
    title: extractChatTitle(it.transcriptPath, it.id, annotationsDir),
    hasSubagents: hasSubagentCalls(it.transcriptPath, it.stat),
    isBtw: isBtwTranscript(it.transcriptPath, it.id, annotationsDir),
  }));
}
