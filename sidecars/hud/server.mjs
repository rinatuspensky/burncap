/**
 * Token HUD Sidecar UI backend.
 * Serves / and /ui.html plus JSON endpoints /api/chat, /api/today, /api/history, /api/settings, /api/export on 127.0.0.1.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BRAIN_DIR, extractChatTitle } from '../../lib/adapters/antigravity.mjs';
import { analyzeConversation, analyzeSingleNoSubagents, formatChatCard } from '../../lib/analyzer.mjs';
import { getLocalDateStr, normalizeLang } from '../../lib/i18n.mjs';
import { loadPricing } from '../../lib/pricing.mjs';
import { loadSettings, saveSettings } from '../../lib/settings.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.join(__dirname, 'ui.html');

export function createHudServer(options = {}) {
  const brainDir = options.brainDir || DEFAULT_BRAIN_DIR;
  const settingsPath = options.settingsPath || '';
  const uiToken = options.uiToken ?? (
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
    process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
    process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
    ''
  );

  // In-memory parse cache keyed by `${convId}:${mode}:${mtimeMs}:${size}:${settingsSig}`
  const analysisCache = new Map();
  const MAX_CACHE_ENTRIES = 600;

  function pruneCache() {
    if (analysisCache.size <= MAX_CACHE_ENTRIES) return;
    const keys = [...analysisCache.keys()];
    for (let i = 0; i < keys.length - MAX_CACHE_ENTRIES + 100; i += 1) {
      analysisCache.delete(keys[i]);
    }
  }

  function getCachedSingle(convId, tf, stat, pricing, settings) {
    const sig = `${settings.yellowWindow}-${settings.redWindow}`;
    const key = `${convId}:single:${stat.mtimeMs}:${stat.size}:${sig}`;
    if (analysisCache.has(key)) return analysisCache.get(key);
    const stats = analyzeSingleNoSubagents(convId, tf, pricing, { brainDir, settings });
    if (stats) {
      analysisCache.set(key, stats);
      pruneCache();
    }
    return stats;
  }

  function listRecentConversations(limit = 15) {
    if (!fs.existsSync(brainDir)) return [];
    const items = [];
    for (const d of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const tf = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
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

  function getHistoryData(days = 1) {
    const safeDays = days === 30 ? 30 : days === 7 ? 7 : 1;
    const settings = loadSettings(settingsPath);
    const todayDate = new Date();
    const todayStr = getLocalDateStr(todayDate);

    // Build ordered date buckets (oldest -> newest)
    const dateSet = new Set();
    const dailyMap = new Map();
    for (let i = safeDays - 1; i >= 0; i -= 1) {
      const dt = new Date(todayDate.getFullYear(), todayDate.getMonth(), todayDate.getDate() - i);
      const ds = getLocalDateStr(dt);
      dateSet.add(ds);
      dailyMap.set(ds, { date: ds, cost: 0, sessions: 0, steps: 0, tokens: 0, scoreSum: 0 });
    }

    if (!fs.existsSync(brainDir)) {
      return {
        days: safeDays,
        date: todayStr,
        count: 0,
        totalCost: 0,
        totalSteps: 0,
        totalTokens: 0,
        totalSavings: 0,
        totalQuotaUnits: 0,
        avgScore: 0,
        daily: [...dailyMap.values()],
        projects: [],
        topChats: [],
        settings,
      };
    }

    const pricing = loadPricing();
    const chats = [];
    const projectMap = new Map();
    const cutoffMs = Date.now() - (safeDays + 1) * 86_400_000;

    for (const d of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const tf = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(tf)) continue;
      try {
        const st = fs.statSync(tf);
        if (st.mtimeMs < cutoffMs) continue;
        const dateKey = getLocalDateStr(st.mtime);
        if (!dateSet.has(dateKey)) continue;

        const stats = getCachedSingle(d.name, tf, st, pricing, settings);
        if (stats && stats.plannerSteps > 0) {
          const tokens = stats.totalInp + stats.totalCache + stats.totalOut;
          const proj = stats.projectName || 'General';
          chats.push({
            id: d.name,
            shortId: d.name.slice(0, 8),
            title: extractChatTitle(tf, d.name),
            project: proj,
            date: dateKey,
            steps: stats.plannerSteps,
            maxWindow: stats.maxWindow,
            editedFiles: stats.editedFilesCount,
            score: stats.score,
            grade: stats.grade,
            cost: stats.ownCost,
            savings: stats.routingSavingsUsd,
            quotaUnits: stats.quotaUnits || 0,
            tokens,
          });

          const dayBucket = dailyMap.get(dateKey);
          if (dayBucket) {
            dayBucket.cost += stats.ownCost;
            dayBucket.sessions += 1;
            dayBucket.steps += stats.plannerSteps;
            dayBucket.tokens += tokens;
            dayBucket.scoreSum += stats.score;
          }

          const pBucket = projectMap.get(proj) || {
            name: proj,
            cost: 0,
            sessions: 0,
            steps: 0,
            tokens: 0,
            scoreSum: 0,
          };
          pBucket.cost += stats.ownCost;
          pBucket.sessions += 1;
          pBucket.steps += stats.plannerSteps;
          pBucket.tokens += tokens;
          pBucket.scoreSum += stats.score;
          projectMap.set(proj, pBucket);
        }
      } catch {
        // skip unreadable transcript
      }
    }

    chats.sort((a, b) => b.cost - a.cost);
    const totalCost = chats.reduce((s, c) => s + c.cost, 0);
    const totalSteps = chats.reduce((s, c) => s + c.steps, 0);
    const totalTokens = chats.reduce((s, c) => s + c.tokens, 0);
    const totalSavings = chats.reduce((s, c) => s + c.savings, 0);
    const totalQuotaUnits = Number(chats.reduce((s, c) => s + c.quotaUnits, 0).toFixed(1));
    const avgScore = chats.length > 0 ? Math.round(chats.reduce((s, c) => s + c.score, 0) / chats.length) : 0;

    const daily = [...dailyMap.values()].map((b) => ({
      date: b.date,
      cost: b.cost,
      sessions: b.sessions,
      steps: b.steps,
      tokens: b.tokens,
      avgScore: b.sessions > 0 ? Math.round(b.scoreSum / b.sessions) : 0,
    }));

    const projects = [...projectMap.values()]
      .map((p) => ({
        name: p.name,
        cost: p.cost,
        sessions: p.sessions,
        steps: p.steps,
        tokens: p.tokens,
        avgScore: p.sessions > 0 ? Math.round(p.scoreSum / p.sessions) : 0,
      }))
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 8);

    return {
      days: safeDays,
      date: todayStr,
      count: chats.length,
      totalCost,
      totalSteps,
      totalTokens,
      totalSavings,
      totalQuotaUnits,
      avgScore,
      daily,
      projects,
      topChats: chats.slice(0, 10),
      settings,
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
    if (!uiToken) return true;
    const h = req.headers['x-sidecar-token'];
    const q = urlObj.searchParams.get('token');
    return h === uiToken || q === uiToken;
  }

  function readJsonBody(req, maxBytes = 8192) {
    return new Promise((resolve, reject) => {
      let body = '';
      let size = 0;
      req.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(new Error('Payload too large'));
          req.destroy();
          return;
        }
        body += chunk.toString('utf8');
      });
      req.on('end', () => {
        try {
          resolve(body ? JSON.parse(body) : {});
        } catch {
          reject(new Error('Invalid JSON'));
        }
      });
      req.on('error', reject);
    });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sidecar-Token');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', 'http://127.0.0.1');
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
      sendJson(res, { ok: true, version: '1.2.0' });
      return;
    }

    if (!isAuthorized(req, urlObj)) {
      sendJson(res, { error: 'unauthorized' }, 401);
      return;
    }

    if (pathname === '/api/settings') {
      if (req.method === 'GET') {
        sendJson(res, loadSettings(settingsPath));
        return;
      }
      if (req.method === 'POST') {
        try {
          const patch = await readJsonBody(req);
          const updated = saveSettings(patch, settingsPath);
          analysisCache.clear();
          sendJson(res, updated);
        } catch (err) {
          sendJson(res, { error: err.message }, 400);
        }
        return;
      }
    }

    if (pathname === '/api/chat') {
      const settings = loadSettings(settingsPath);
      const recent = listRecentConversations(15);
      const requestedId = (urlObj.searchParams.get('convId') || '').trim();
      const isAuto = !requestedId || requestedId === 'auto';
      const targetId = isAuto ? (recent[0]?.id || '') : requestedId;

      const pricing = loadPricing();
      const stats = targetId ? analyzeConversation(targetId, '', pricing, new Set(), { brainDir, settings }) : null;
      const meta = recent.find((r) => r.id === targetId);

      sendJson(res, {
        mode: isAuto ? 'auto' : 'manual',
        activeId: targetId,
        activeTitle: meta?.title || (targetId ? targetId.slice(0, 8) : ''),
        recent,
        stats,
        settings,
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    if (pathname === '/api/export') {
      const settings = loadSettings(settingsPath);
      const recent = listRecentConversations(1);
      const requestedId = (urlObj.searchParams.get('convId') || '').trim();
      const targetId = (!requestedId || requestedId === 'auto') ? (recent[0]?.id || '') : requestedId;
      const lang = normalizeLang(urlObj.searchParams.get('lang') || settings.lang, 'en');
      const pricing = loadPricing();
      const stats = targetId ? analyzeConversation(targetId, '', pricing, new Set(), { brainDir, settings }) : null;
      const markdown = formatChatCard(stats, { lang, settings, includeShareFooter: true });
      sendJson(res, { markdown, lang, convId: targetId });
      return;
    }

    if (pathname === '/api/today') {
      sendJson(res, getHistoryData(1));
      return;
    }

    if (pathname === '/api/history') {
      const daysParam = parseInt(urlObj.searchParams.get('days') || '7', 10);
      sendJson(res, getHistoryData(daysParam));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  });

  return server;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const PORT = parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '8765', 10);
  const BIND_HOST = '127.0.0.1';
  const server = createHudServer();
  server.listen(PORT, BIND_HOST, () => {
    console.log(`[token-hud] listening on http://${BIND_HOST}:${PORT}`);
  });

  function shutdown() {
    server.close(() => process.exit(0));
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
