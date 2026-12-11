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
const CONFIG_JSON_PATH = path.join(os.homedir(), '.gemini', 'config', 'config.json');
const APP_STORAGE_PATH = path.join(
  process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
  'Antigravity',
  'app_storage.json',
);
const UI_HTML_PATH = path.join(__dirname, 'ui.html');

const { analyzeConversation, getBaseModelName } = await import(
  pathToFileURL(path.join(HOOKS_DIR, 'calc-chat-cost.mjs')).href
);
const { loadBurnCapSettings, saveBurnCapSettings, DEFAULT_SETTINGS } = await import(
  pathToFileURL(path.join(HOOKS_DIR, 'burncap-settings.mjs')).href
);
const { syncPricingFromOpenRouter } = await import(
  pathToFileURL(path.join(HOOKS_DIR, 'sync-pricing.mjs')).href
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

let themeCache = { cfgMtime: 0, appMtime: 0, value: null };

function normalizeHex(val) {
  const s = String(val || '').trim();
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s) ? s : '';
}

function readAntigravityTheme() {
  try {
    const cfgMtime = fs.existsSync(CONFIG_JSON_PATH) ? fs.statSync(CONFIG_JSON_PATH).mtimeMs : 0;
    const appMtime = fs.existsSync(APP_STORAGE_PATH) ? fs.statSync(APP_STORAGE_PATH).mtimeMs : 0;
    if (themeCache.value && themeCache.cfgMtime === cfgMtime && themeCache.appMtime === appMtime) {
      return themeCache.value;
    }

    let dark = null;
    let light = null;
    let presetDark = '';
    let presetLight = '';

    if (cfgMtime > 0) {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_JSON_PATH, 'utf8'));
      const us = cfg?.userSettings || {};
      const d = us.customThemeSeedsDark;
      if (d && typeof d === 'object') {
        const bg = normalizeHex(d.background);
        const fg = normalizeHex(d.foregroundOverride || d.foreground);
        const accent = normalizeHex(d.primary || d.accent);
        if (bg || fg || accent) dark = { bg, fg, accent };
      }
      const l = us.customThemeSeedsLight;
      if (l && typeof l === 'object') {
        const bg = normalizeHex(l.background);
        const fg = normalizeHex(l.foregroundOverride || l.foreground);
        const accent = normalizeHex(l.primary || l.accent);
        if (bg || fg || accent) light = { bg, fg, accent };
      }
    }

    if (appMtime > 0) {
      const app = JSON.parse(fs.readFileSync(APP_STORAGE_PATH, 'utf8'));
      presetDark = String(app?.['theme-preset-dark'] || '');
      presetLight = String(app?.['theme-preset-light'] || '');
    }

    const value = { dark, light, presetDark, presetLight };
    themeCache = { cfgMtime, appMtime, value };
    return value;
  } catch {
    return { dark: null, light: null, presetDark: '', presetLight: '' };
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

const RECENT_WINDOW_MS = 14 * 24 * 3600 * 1000;
const subagentCache = new Map(); // path -> { mtimeMs, size, hasSubagents }

function hasSubagentCalls(transcriptPath, stat = null) {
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

function listRecentConversations(limit = 15) {
  if (!fs.existsSync(BRAIN_DIR)) return [];
  const cutoffMs = Date.now() - RECENT_WINDOW_MS;
  const items = [];
  for (const d of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dirPath = path.join(BRAIN_DIR, d.name);
    const tf = path.join(dirPath, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      // Stat transcript.jsonl directly (1 syscall) — NTFS does not update parent dir mtime on nested appends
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
    title: extractChatTitle(it.transcriptPath, it.id),
    hasSubagents: hasSubagentCalls(it.transcriptPath, it.stat),
  }));
}

function getTodayData() {
  const pricing = loadPricingSafe();
  const quotaLimits = {
    window5h: Number(pricing?.quotaLimits?.window5h || 150),
    window7d: Number(pricing?.quotaLimits?.window7d || 1000),
  };

  if (!fs.existsSync(BRAIN_DIR)) {
    return {
      date: getMoscowDateStr(),
      count: 0,
      topChats: [],
      totalCost: 0,
      totalSteps: 0,
      totalTokens: 0,
      totalSavings: 0,
      avgScore: 0,
      quotaLimits,
      limits: {
        window5h: { totalQuota: 0, totalCost: 0, totalSteps: 0, totalTokens: 0, byModel: [] },
        window7d: { totalQuota: 0, totalCost: 0, totalSteps: 0, totalTokens: 0, byModel: [] },
      },
    };
  }

  const nowMs = Date.now();
  const cutoff5h = nowMs - 5 * 3600 * 1000;
  const cutoff7d = nowMs - 7 * 24 * 3600 * 1000;
  const todayStr = getMoscowDateStr();
  const chats = [];

  const map5h = new Map();
  const map7d = new Map();

  function addModelQuota(map, baseModel, step) {
    const prev = map.get(baseModel) || {
      model: baseModel,
      quotaUnits: 0,
      cost: 0,
      steps: 0,
      tokens: 0,
    };
    prev.quotaUnits += Number(step.stepQuota || 0);
    prev.cost += Number(step.stepCost || 0);
    prev.steps += 1;
    prev.tokens += Number(step.inp || 0) + Number(step.cache || 0) + Number(step.out || 0);
    map.set(baseModel, prev);
  }

  for (const d of fs.readdirSync(BRAIN_DIR, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dirPath = path.join(BRAIN_DIR, d.name);
    const tf = path.join(dirPath, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      // Stat transcript.jsonl directly so resumed conversations in older brain/ dirs are never skipped
      const st = fs.statSync(tf);
      const isToday = getMoscowDateStr(st.mtime) === todayStr;
      const isWithin7d = st.mtimeMs >= cutoff7d;
      if (!isToday && !isWithin7d) continue;

      const noRecurse = new Set();
      for (let i = 0; i < 16; i += 1) noRecurse.add(`skip-${i}`);
      const stats = analyzeConversation(d.name, tf, pricing, noRecurse);
      if (!stats || stats.plannerSteps === 0) continue;

      if (isToday) {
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

      if (isWithin7d && Array.isArray(stats.timeline)) {
        for (const p of stats.timeline) {
          const stepMs = p.ts ? Date.parse(p.ts) : NaN;
          const effMs = Number.isFinite(stepMs) ? stepMs : st.mtimeMs;
          if (effMs < cutoff7d) continue;
          const baseModel = p.baseModel || getBaseModelName(p.model);
          addModelQuota(map7d, baseModel, p);
          if (effMs >= cutoff5h) {
            addModelQuota(map5h, baseModel, p);
          }
        }
      }
    } catch {
      // skip
    }
  }

  function finalizeWindow(map) {
    const byModel = [...map.values()].sort((a, b) => b.quotaUnits - a.quotaUnits);
    return {
      totalQuota: byModel.reduce((s, m) => s + m.quotaUnits, 0),
      totalCost: byModel.reduce((s, m) => s + m.cost, 0),
      totalSteps: byModel.reduce((s, m) => s + m.steps, 0),
      totalTokens: byModel.reduce((s, m) => s + m.tokens, 0),
      byModel,
    };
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
    quotaLimits,
    limits: {
      window5h: finalizeWindow(map5h),
      window7d: finalizeWindow(map7d),
    },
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
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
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
      theme: readAntigravityTheme(),
      updatedAt: new Date().toISOString(),
    });
    return;
  }

  if (pathname === '/api/today') {
    sendJson(res, { ...getTodayData(), theme: readAntigravityTheme() });
    return;
  }

  if (pathname === '/api/theme') {
    sendJson(res, readAntigravityTheme());
    return;
  }

  if (pathname === '/api/settings') {
    if (req.method === 'GET') {
      const pricing = loadPricingSafe();
      sendJson(res, {
        settings: loadBurnCapSettings(),
        defaults: DEFAULT_SETTINGS,
        pricingMeta: {
          syncedAt: pricing?.syncedAt || null,
          syncedFrom: pricing?.syncedFrom || null,
          modelsCount: Object.keys(pricing?.models || {}).length,
        },
        theme: readAntigravityTheme(),
      });
      return;
    }
    if (req.method === 'POST') {
      let body = '';
      let tooLarge = false;
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 8192) {
          tooLarge = true;
          req.destroy();
        }
      });
      req.on('end', () => {
        if (tooLarge) {
          sendJson(res, { error: 'payload_too_large' }, 413);
          return;
        }
        try {
          const parsed = body ? JSON.parse(body) : {};
          const saved = saveBurnCapSettings(parsed);
          sendJson(res, { ok: true, settings: saved });
        } catch {
          sendJson(res, { error: 'invalid_json' }, 400);
        }
      });
      return;
    }
    sendJson(res, { error: 'method_not_allowed' }, 405);
    return;
  }

  if (pathname === '/api/sync-pricing') {
    if (req.method !== 'POST') {
      sendJson(res, { error: 'method_not_allowed' }, 405);
      return;
    }
    syncPricingFromOpenRouter()
      .then((result) => {
        sendJson(res, {
          ok: true,
          updatedCount: result.updated.length,
          skippedCount: result.skipped.length,
          tieredUpdated: result.tieredUpdated || 0,
          syncedAt: result.syncedAt,
          updated: result.updated,
        });
      })
      .catch((err) => {
        sendJson(res, { ok: false, error: String(err?.message || 'sync_failed') }, 502);
      });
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
