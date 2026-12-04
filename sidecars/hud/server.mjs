/**
 * Antigravity Sidecar UI backend: Live Chat Cost & Efficiency HUD.
 * Serves / and /ui.html plus JSON endpoints /api/chat and /api/today on 127.0.0.1.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = path.resolve(__dirname, '..', '..', 'hooks');
const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const UI_HTML_PATH = path.join(__dirname, 'ui.html');

const { analyzeConversation } = await import(
  pathToFileURL(path.join(HOOKS_DIR, 'calc-chat-cost.mjs')).href
);

const PORT = parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '8765', 10);
const BIND_HOST = '127.0.0.1';
const UI_TOKEN =
  process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
  process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
  process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
  '';

function getMoscowDateStr(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const m = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${m.year}-${m.month}-${m.day}`;
}

function loadPricingSafe() {
  try {
    return JSON.parse(fs.readFileSync(path.join(HOOKS_DIR, 'model-pricing.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

function extractChatTitle(transcriptPath, fallbackId) {
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    const firstLine = buf.toString('utf8', 0, bytes).split('\n')[0];
    if (!firstLine) return fallbackId.slice(0, 8);
    const obj = JSON.parse(firstLine);
    let txt = String(obj.content || '');
    const m = txt.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
    if (m) txt = m[1];
    txt = txt.replace(/\s+/g, ' ').trim();
    if (!txt) return fallbackId.slice(0, 8);
    return txt.length > 52 ? `${txt.slice(0, 52)}…` : txt;
  } catch {
    return fallbackId.slice(0, 8);
  }
}

function listRecentConversations(limit = 15) {
  if (!fs.existsSync(BRAIN_DIR)) return [];
  const items = [];
  for (const d of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const tf = path.join(BRAIN_DIR, d.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tf)) continue;
    try {
      const st = fs.statSync(tf);
      if (st.size < 20) continue;
      items.push({ id: d.name, mtimeMs: st.mtimeMs, transcriptPath: tf });
    } catch {
      // skip
    }
  }
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items.slice(0, limit).map((it) => ({
    id: it.id,
    shortId: it.id.slice(0, 8),
    mtimeMs: it.mtimeMs,
    title: extractChatTitle(it.transcriptPath, it.id),
  }));
}

function getTodayData() {
  if (!fs.existsSync(BRAIN_DIR)) {
    return { date: getMoscowDateStr(), count: 0, topChats: [], totalCost: 0, totalSteps: 0, totalTokens: 0, totalSavings: 0, avgScore: 0 };
  }
  const pricing = loadPricingSafe();
  const todayStr = getMoscowDateStr();
  const chats = [];

  for (const d of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const tf = path.join(BRAIN_DIR, d.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tf)) continue;
    try {
      const st = fs.statSync(tf);
      if (getMoscowDateStr(st.mtime) !== todayStr) continue;
      const noRecurse = new Set();
      for (let i = 0; i < 16; i += 1) noRecurse.add(`skip-${i}`);
      const stats = analyzeConversation(d.name, tf, pricing, noRecurse);
      if (stats && stats.plannerSteps > 0) {
        chats.push({
          id: d.name,
          shortId: d.name.slice(0, 8),
          title: extractChatTitle(tf, d.name),
          steps: stats.plannerSteps,
          maxWindow: stats.maxWindow,
          editedFiles: stats.editedFilesCount,
          score: stats.score,
          grade: stats.grade,
          cost: stats.ownCost,
          savings: stats.routingSavingsUsd,
          tokens: stats.totalInp + stats.totalCache + stats.totalOut,
        });
      }
    } catch {
      // skip
    }
  }

  chats.sort((a, b) => b.cost - a.cost);
  const totalCost = chats.reduce((s, c) => s + c.cost, 0);
  const totalSteps = chats.reduce((s, c) => s + c.steps, 0);
  const totalTokens = chats.reduce((s, c) => s + c.tokens, 0);
  const totalSavings = chats.reduce((s, c) => s + c.savings, 0);
  const avgScore = chats.length > 0 ? Math.round(chats.reduce((s, c) => s + c.score, 0) / chats.length) : 0;

  return {
    date: todayStr,
    count: chats.length,
    totalCost,
    totalSteps,
    totalTokens,
    totalSavings,
    avgScore,
    topChats: chats.slice(0, 8),
  };
}

function sendJson(res, obj, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function isAuthorized(req, urlObj) {
  if (!UI_TOKEN) return true;
  const h = req.headers['x-sidecar-token'];
  const q = urlObj.searchParams.get('token');
  return h === UI_TOKEN || q === UI_TOKEN;
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sidecar-Token');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const urlObj = new URL(req.url || '/', `http://${BIND_HOST}:${PORT}`);
  const pathname = urlObj.pathname;

  if (pathname === '/' || pathname === '/ui.html') {
    try {
      const html = fs.readFileSync(UI_HTML_PATH, 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Failed to load ui.html: ${err.message}`);
    }
    return;
  }

  if (pathname === '/healthz') {
    sendJson(res, { ok: true, port: PORT });
    return;
  }

  if (!isAuthorized(req, urlObj)) {
    sendJson(res, { error: 'unauthorized' }, 401);
    return;
  }

  if (pathname === '/api/chat') {
    const recent = listRecentConversations(15);
    const requestedId = (urlObj.searchParams.get('convId') || '').trim();
    const isAuto = !requestedId || requestedId === 'auto';
    const targetId = isAuto ? (recent[0]?.id || '') : requestedId;

    const pricing = loadPricingSafe();
    const stats = targetId ? analyzeConversation(targetId, '', pricing) : null;
    const meta = recent.find((r) => r.id === targetId);

    sendJson(res, {
      mode: isAuto ? 'auto' : 'manual',
      activeId: targetId,
      activeTitle: meta?.title || (targetId ? targetId.slice(0, 8) : 'Нет активных чатов'),
      recent,
      stats,
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  if (pathname === '/api/today') {
    sendJson(res, getTodayData());
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
});

server.listen(PORT, BIND_HOST, () => {
  console.log(`[chat-cost-hud] listening on http://${BIND_HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
