/**
 * Antigravity Sidecar UI backend: Live Chat Cost & Efficiency HUD.
 * Serves / and /ui.html plus /assets/* and JSON endpoints /api/* on 127.0.0.1.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readAntigravityTheme } from './theme.mjs';
import { isValidConvId, listRecentConversations } from './conversations.mjs';
import { buildHandoffPrompt } from './handoff.mjs';
import { getTodayData, getTodayDataForCodex, invalidateTodayCache } from './today.mjs';
import { fetchLiveAntigravityQuota } from '../../adapters/agents/antigravity/live-quota.mjs';
import { serveAsset } from './assets-handler.mjs';

export { isValidConvId, buildHandoffPrompt };

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = path.resolve(__dirname, '..', '..', 'hooks');
const CORE_DIR = path.resolve(__dirname, '..', '..', 'core');
const ADAPTERS_DIR = path.resolve(__dirname, '..', '..', 'adapters');

const { getOsAdapter } = await import(pathToFileURL(path.join(ADAPTERS_DIR, 'os', 'index.mjs')).href);
const { resolveAgentAdapter } = await import(pathToFileURL(path.join(ADAPTERS_DIR, 'agents', 'index.mjs')).href);
const { analyzeConversation } = await import(pathToFileURL(path.join(HOOKS_DIR, 'calc-chat-cost.mjs')).href);
const {
  loadBurnCapSettings,
  saveBurnCapSettings,
  DEFAULT_SETTINGS,
  readGuardStats24h,
  syncPricingFromOpenRouter,
  loadPricing,
  getModelPricingInfo,
  evaluateSessionReset,
  getDict,
  AI_IGNORE_PLATFORMS,
  scanProjectHeavyFiles,
  applyAiIgnore,
  detectProjectRootFromTranscript,
} = await import(pathToFileURL(path.join(CORE_DIR, 'index.mjs')).href);

const DEFAULT_OS = getOsAdapter();
const BRAIN_DIR = path.join(DEFAULT_OS.getAntigravityHome(), 'brain');
const ANNOTATIONS_DIR = path.join(DEFAULT_OS.getAntigravityHome(), 'annotations');
const CONFIG_JSON_PATH = path.join(DEFAULT_OS.getGeminiConfigDir(), 'config.json');
const APP_STORAGE_PATH = path.join(DEFAULT_OS.getConfigDir('Antigravity'), 'app_storage.json');
const USER_SETTINGS_PATH = path.join(DEFAULT_OS.getConfigDir('Antigravity'), 'User', 'settings.json');
const UI_HTML_PATH = path.join(__dirname, 'ui.html');
const ASSETS_DIR = path.join(__dirname, 'assets');

const PORT = parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '8765', 10);
const BIND_HOST = '127.0.0.1';

function sendJson(res, obj, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function isAllowedOrigin(origin) {
  if (!origin || origin === 'null') return true;
  try {
    const parsed = new URL(origin);
    if (
      parsed.protocol === 'vscode-webview:' ||
      parsed.protocol === 'vscode-file:' ||
      parsed.protocol === 'antigravity:' ||
      parsed.protocol === 'sidecar:' ||
      parsed.protocol === 'agy:' ||
      parsed.protocol === 'file:'
    ) {
      return true;
    }
    const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
    return isLocal && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
  } catch {
    return false;
  }
}

function buildChatPayload({ agentId, isAuto, targetId, activeTitle, recent, stats, settings, theme }) {
  const activeModelId = stats?.timeline?.length ? String(stats.timeline[stats.timeline.length - 1].model || '') : '';
  const tierInfo = getModelPricingInfo(activeModelId, { flatRateThreshold: 150_000 });
  const modelThreshold = tierInfo.tieredMultiplier > 1 ? tierInfo.tieredThreshold : 150_000;
  const sessionReset = stats
    ? evaluateSessionReset({
        totalProcessed: stats.totalProcessed ?? (stats.totalInp + stats.totalCache + stats.totalOut),
        compactCount: stats.compactCount || 0,
        settings,
      })
    : null;

  return {
    agent: agentId,
    mode: isAuto ? 'auto' : 'manual',
    activeId: targetId,
    activeTitle,
    recent,
    stats,
    sessionReset,
    modelThreshold,
    modelTieredMult: tierInfo.tieredMultiplier,
    theme,
    updatedAt: new Date().toISOString(),
  };
}

export function createHudServer(options = {}) {
  const port = Number(options.port ?? PORT);
  const settingsPath = options.settingsPath || undefined;
  const guardEventsPath = options.guardEventsPath || undefined;
  const liveQuotaFetcher = typeof options.liveQuotaFetcher === 'function' ? options.liveQuotaFetcher : fetchLiveAntigravityQuota;
  const allowNoAuth = options.allowNoAuth === true;
  const osAdapter = options.osAdapter || DEFAULT_OS;
  const requestedAgent = options.agent || process.env.BURNCAP_AGENT || 'antigravity';
  const activeAgent = resolveAgentAdapter(requestedAgent, {
    osAdapter, fallbackAgent: 'antigravity', codexHome: options.codexHome,
  });
  const envToken =
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
    process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
    process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
    '';
  const uiToken = allowNoAuth ? '' : (options.uiToken ?? envToken);
  const getTheme = () => readAntigravityTheme(CONFIG_JSON_PATH, APP_STORAGE_PATH, USER_SETTINGS_PATH);

  function isAuthorized(req, urlObj) {
    if (!uiToken) return true;
    return req.headers['x-sidecar-token'] === uiToken || urlObj.searchParams.get('token') === uiToken;
  }

  return http.createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin) {
      if (!isAllowedOrigin(origin)) {
        sendJson(res, { error: 'forbidden_origin' }, 403);
        return;
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sidecar-Token');
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${BIND_HOST}:${port}`);
    const pathname = urlObj.pathname;

    if (pathname === '/' || pathname === '/ui.html') {
      try {
        let html = fs.readFileSync(UI_HTML_PATH, 'utf8');
        if (uiToken) {
          const inject = `<script>window.__BURNCAP_TOKEN__=${JSON.stringify(uiToken)};</script>`;
          html = html.replace('</head>', `${inject}\n</head>`);
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(html);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(`Failed to load ui.html: ${err.message}`);
      }
      return;
    }

    if (serveAsset(res, pathname, ASSETS_DIR)) return;

    if (pathname === '/healthz') {
      sendJson(res, { ok: true, port, agent: activeAgent.id, os: osAdapter.id });
      return;
    }

    if (!isAuthorized(req, urlObj)) {
      sendJson(res, { error: 'unauthorized' }, 401);
      return;
    }

    if (pathname === '/api/chat') {
      const requestedId = (urlObj.searchParams.get('convId') || '').trim();
      const isAuto = !requestedId || requestedId === 'auto';
      if (!isAuto && !isValidConvId(requestedId)) {
        sendJson(res, { error: 'invalid_conv_id' }, 400);
        return;
      }
      const settings = loadBurnCapSettings(settingsPath);
      const dict = getDict(settings.lang);
      const pricing = loadPricing() || undefined;

      if (activeAgent.id === 'codex') {
        const recentRaw = activeAgent.listRecentSessions({ limit: 15 });
        const recent = recentRaw.map((r) => ({ id: r.id, title: activeAgent.getSessionTitle(r.id, r.filePath), mtimeMs: r.mtimeMs, size: r.size }));
        const targetId = isAuto ? (recent[0]?.id || '') : requestedId;
        const stats = targetId ? activeAgent.analyzeSession(targetId, pricing) : null;
        const meta = recent.find((r) => r.id === targetId);
        sendJson(res, buildChatPayload({
          agentId: 'codex', isAuto, targetId,
          activeTitle: meta?.title || (targetId ? targetId.slice(0, 8) : dict.noActiveChats),
          recent, stats, settings, theme: getTheme(),
        }));
        return;
      }

      const recent = listRecentConversations(BRAIN_DIR, ANNOTATIONS_DIR, 15);
      const targetId = isAuto ? (recent[0]?.id || '') : requestedId;
      const stats = targetId ? analyzeConversation(targetId, '', pricing) : null;
      const meta = recent.find((r) => r.id === targetId);
      sendJson(res, buildChatPayload({
        agentId: 'antigravity', isAuto, targetId,
        activeTitle: meta?.title || (targetId ? targetId.slice(0, 8) : dict.noActiveChats),
        recent, stats, settings, theme: getTheme(),
      }));
      return;
    }

    if (pathname === '/api/handoff') {
      const requestedId = (urlObj.searchParams.get('convId') || '').trim();
      const isAuto = !requestedId || requestedId === 'auto';
      if (!isAuto && !isValidConvId(requestedId)) {
        sendJson(res, { error: 'invalid_conv_id' }, 400);
        return;
      }
      const settings = loadBurnCapSettings(settingsPath);

      if (activeAgent.id === 'codex') {
        const recentRaw = activeAgent.listRecentSessions({ limit: 15 });
        const targetId = isAuto ? (recentRaw[0]?.id || '') : requestedId;
        if (!targetId) { sendJson(res, { error: 'no_active_conversation' }, 404); return; }
        const meta = recentRaw.find((r) => r.id === targetId);
        const handoff = activeAgent.buildHandoff(targetId, { explicitPath: meta?.filePath || '', lang: settings.lang });
        if (!handoff) { sendJson(res, { error: 'no_active_conversation' }, 404); return; }
        sendJson(res, handoff);
        return;
      }

      const recent = listRecentConversations(BRAIN_DIR, ANNOTATIONS_DIR, 15);
      const targetId = isAuto ? (recent[0]?.id || '') : requestedId;
      if (!targetId) { sendJson(res, { error: 'no_active_conversation' }, 404); return; }
      const meta = recent.find((r) => r.id === targetId);
      sendJson(res, buildHandoffPrompt(targetId, { title: meta?.title || '', lang: settings.lang, brainDir: BRAIN_DIR, annotationsDir: ANNOTATIONS_DIR }));
      return;
    }

    if (pathname === '/api/today') {
      const period = urlObj.searchParams.get('period') === '7d' ? '7d' : 'today';
      if (activeAgent.id === 'codex') {
        const todayPayload = getTodayDataForCodex(activeAgent, settingsPath, { period });
        sendJson(res, { ...todayPayload, theme: getTheme() });
        return;
      }
      liveQuotaFetcher()
        .catch(() => null)
        .then((liveQuota) => {
          const todayPayload = {
            agent: 'antigravity',
            ...getTodayData(BRAIN_DIR, ANNOTATIONS_DIR, settingsPath, { period, liveQuota }),
          };
          sendJson(res, { ...todayPayload, theme: getTheme() });
        })
        .catch(() => {
          if (!res.headersSent) sendJson(res, { error: 'today_failed' }, 500);
        });
      return;
    }

    if (pathname === '/api/theme') {
      sendJson(res, getTheme());
      return;
    }

    if (pathname === '/api/settings') {
      if (req.method === 'GET') {
        const pricing = loadPricing() || undefined;
        sendJson(res, {
          settings: loadBurnCapSettings(settingsPath),
          defaults: DEFAULT_SETTINGS,
          guardStats24h: readGuardStats24h(guardEventsPath),
          pricingMeta: { syncedAt: pricing?.syncedAt || null, syncedFrom: pricing?.syncedFrom || null, modelsCount: Object.keys(pricing?.models || {}).length },
          theme: getTheme(),
        });
        return;
      }
      if (req.method === 'POST') {
        let body = '';
        let tooLarge = false;
        req.on('data', (chunk) => {
          body += chunk;
          if (body.length > 8192) { tooLarge = true; req.destroy(); }
        });
        req.on('end', () => {
          if (tooLarge) { sendJson(res, { error: 'payload_too_large' }, 413); return; }
          try {
            const parsed = body ? JSON.parse(body) : {};
            const saved = saveBurnCapSettings(parsed, settingsPath);
            invalidateTodayCache();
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

    if (pathname === '/api/ai-ignore/scan') {
      if (req.method !== 'GET') { sendJson(res, { error: 'method_not_allowed' }, 405); return; }
      let targetRoot = (urlObj.searchParams.get('path') || '').trim();
      const minSizeKb = Number(urlObj.searchParams.get('minSizeKb')) || 50;
      if (!targetRoot) {
        const reqConvId = (urlObj.searchParams.get('convId') || '').trim();
        const recent = listRecentConversations(BRAIN_DIR, ANNOTATIONS_DIR, 5);
        const cid = reqConvId && reqConvId !== 'auto' && isValidConvId(reqConvId) ? reqConvId : (recent[0]?.id || '');
        if (cid) {
          const tf = path.join(BRAIN_DIR, cid, '.system_generated', 'logs', 'transcript.jsonl');
          targetRoot = detectProjectRootFromTranscript(tf);
        }
        if (!targetRoot) {
          targetRoot = String(options.defaultProjectRoot || process.env.BURNCAP_PROJECT_ROOT || '').trim();
        }
      }
      if (!targetRoot) {
        sendJson(res, {
          ok: true,
          needsPath: true,
          projectRoot: '',
          minSizeKb,
          files: [],
          platforms: AI_IGNORE_PLATFORMS.map((p) => ({
            id: p.id, label: p.label, relPath: p.relPath, format: p.format,
            exists: false, detected: false, defaultSelected: Boolean(p.defaultSelected), existingCount: 0,
          })),
        });
        return;
      }
      const result = scanProjectHeavyFiles(targetRoot, { minSizeKb });
      sendJson(res, result, result.ok ? 200 : 400);
      return;
    }

    if (pathname === '/api/ai-ignore/apply') {
      if (req.method !== 'POST') { sendJson(res, { error: 'method_not_allowed' }, 405); return; }
      let body = '';
      let tooLarge = false;
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 32768) { tooLarge = true; req.destroy(); }
      });
      req.on('end', () => {
        if (tooLarge) { sendJson(res, { error: 'payload_too_large' }, 413); return; }
        try {
          const parsed = body ? JSON.parse(body) : {};
          const result = applyAiIgnore({
            projectRoot: parsed.projectRoot,
            patterns: parsed.patterns,
            platformIds: parsed.platformIds,
            createBackup: parsed.createBackup !== false,
          });
          sendJson(res, result, result.ok ? 200 : 400);
        } catch {
          sendJson(res, { ok: false, error: 'invalid_json' }, 400);
        }
      });
      return;
    }

    if (pathname === '/api/sync-pricing') {
      if (req.method !== 'POST') { sendJson(res, { error: 'method_not_allowed' }, 405); return; }
      syncPricingFromOpenRouter()
        .then((result) => sendJson(res, {
          ok: true, updatedCount: result.updated.length, skippedCount: result.skipped.length,
          tieredUpdated: result.tieredUpdated || 0, syncedAt: result.syncedAt, updated: result.updated,
        }))
        .catch((err) => sendJson(res, { ok: false, error: String(err?.message || 'sync_failed') }, 502));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  });
}

const resolvedArgv1 = process.argv[1] ? path.resolve(process.argv[1]) : '';
const resolvedSelf = path.resolve(fileURLToPath(import.meta.url));
const isDirectRun = Boolean(
  resolvedArgv1 && (process.platform === 'win32' ? resolvedArgv1.toLowerCase() === resolvedSelf.toLowerCase() : resolvedArgv1 === resolvedSelf),
);
if (isDirectRun) {
  const server = createHudServer({ port: PORT });
  server.listen(PORT, BIND_HOST, () => console.log(`[chat-cost-hud] listening on http://${BIND_HOST}:${PORT}`));
  const shutdown = () => server.close(() => process.exit(0));
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
