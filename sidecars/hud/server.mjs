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
const CORE_DIR = path.resolve(__dirname, '..', '..', 'core');
const ADAPTERS_DIR = path.resolve(__dirname, '..', '..', 'adapters');

const { getOsAdapter } = await import(
  pathToFileURL(path.join(ADAPTERS_DIR, 'os', 'index.mjs')).href
);
const { resolveAgentAdapter } = await import(
  pathToFileURL(path.join(ADAPTERS_DIR, 'agents', 'index.mjs')).href
);

const DEFAULT_OS = getOsAdapter();
const BRAIN_DIR = path.join(DEFAULT_OS.getAntigravityHome(), 'brain');
const ANNOTATIONS_DIR = path.join(DEFAULT_OS.getAntigravityHome(), 'annotations');
const CONFIG_JSON_PATH = path.join(DEFAULT_OS.getGeminiConfigDir(), 'config.json');
const APP_STORAGE_PATH = path.join(DEFAULT_OS.getConfigDir('Antigravity'), 'app_storage.json');
const UI_HTML_PATH = path.join(__dirname, 'ui.html');

const { analyzeConversation, getBaseModelName } = await import(
  pathToFileURL(path.join(HOOKS_DIR, 'calc-chat-cost.mjs')).href
);
const {
  loadBurnCapSettings,
  saveBurnCapSettings,
  DEFAULT_SETTINGS,
  syncPricingFromOpenRouter,
  loadPricing,
  getModelPricingInfo,
  evaluateSessionReset,
  resolvePoolWindows,
  getLocalDateStr,
  getDict,
} = await import(
  pathToFileURL(path.join(CORE_DIR, 'index.mjs')).href
);

const PORT = parseInt(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || '8765', 10);
const BIND_HOST = '127.0.0.1';
const SAFE_CONV_ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;

export function isValidConvId(id) {
  return typeof id === 'string' && SAFE_CONV_ID_RE.test(id);
}

function loadPricingSafe() {
  return loadPricing() || undefined;
}

let themeCache = { cfgMtime: 0, appMtime: 0, value: null };

function normalizeHex(val) {
  const s = String(val || '').trim();
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s) ? s : '';
}

const THEME_PRESET_SEEDS = {
  'antigravity dark': { bg: '#1e1e24', fg: '#f2f2f6', accent: '#a78bfa' },
  'default dark': { bg: '#1e1e24', fg: '#f2f2f6', accent: '#a78bfa' },
  'antigravity light': { bg: '#f5f5f7', fg: '#1c1d22', accent: '#7c3aed' },
  'default light': { bg: '#f5f5f7', fg: '#1c1d22', accent: '#7c3aed' },
  dracula: { bg: '#282a36', fg: '#f8f8f2', accent: '#bd93f9' },
  'tokyo night': { bg: '#1a1b26', fg: '#c0caf5', accent: '#7aa2f7' },
  'one dark': { bg: '#282c34', fg: '#abb2bf', accent: '#61afef' },
  'one dark pro': { bg: '#282c34', fg: '#abb2bf', accent: '#61afef' },
  monokai: { bg: '#272822', fg: '#f8f8f2', accent: '#a6e22e' },
  nord: { bg: '#2e3440', fg: '#eceff4', accent: '#88c0d0' },
  'gruvbox dark': { bg: '#282828', fg: '#ebdbb2', accent: '#fe8019' },
  'solarized dark': { bg: '#002b36', fg: '#eee8d5', accent: '#268bd2' },
  'solarized light': { bg: '#fdf6e3', fg: '#073642', accent: '#268bd2' },
  'github light': { bg: '#ffffff', fg: '#1f2328', accent: '#0969da' },
};

function resolvePresetSeed(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return null;
  if (THEME_PRESET_SEEDS[key]) return THEME_PRESET_SEEDS[key];
  for (const [k, seed] of Object.entries(THEME_PRESET_SEEDS)) {
    if (key.includes(k) || k.includes(key)) return seed;
  }
  return null;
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
    let hubBg = '';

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
      hubBg = normalizeHex(app?.hubSurfaceBackgroundColor || '');
    }

    if (!dark && presetDark) dark = resolvePresetSeed(presetDark);
    if (!dark && hubBg) dark = { bg: hubBg, fg: '', accent: '' };
    if (!light && presetLight) light = resolvePresetSeed(presetLight);

    const value = { dark, light, presetDark, presetLight };
    themeCache = { cfgMtime, appMtime, value };
    return value;
  } catch {
    return { dark: null, light: null, presetDark: '', presetLight: '' };
  }
}

function readAnnotationTitle(convId) {
  try {
    const annPath = path.join(ANNOTATIONS_DIR, `${convId}.pbtxt`);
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

function extractChatTitle(transcriptPath, fallbackId) {
  const liveTitle = readAnnotationTitle(fallbackId);
  if (liveTitle) return liveTitle;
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

const todayConvCache = new Map(); // convId -> { mtimeMs, size, pricingKey, chatRow, steps7d }
let todayResultCache = { at: 0, settingsKey: '', value: null };

function getTodayData(settingsPath) {
  const nowMs = Date.now();
  const settingsKey = String(settingsPath || '');
  if (todayResultCache.value && todayResultCache.settingsKey === settingsKey && nowMs - todayResultCache.at < 2500) {
    return todayResultCache.value;
  }

  const settings = loadBurnCapSettings(settingsPath);
  const pricing = loadPricingSafe();
  const pricingKey = String(pricing?.syncedAt || 'default');
  const quotaLimits = {
    window5h: Number(settings?.quotaLimits?.window5h || pricing?.quotaLimits?.window5h || 150),
    window7d: Number(settings?.quotaLimits?.window7d || pricing?.quotaLimits?.window7d || 1000),
  };

  if (!fs.existsSync(BRAIN_DIR)) {
    const resolvedEmpty = resolvePoolWindows({
      steps: [],
      poolCalibration: settings.poolCalibration,
      quotaLimits,
      nowMs,
    });
    if (resolvedEmpty.calibrationChanged) {
      try {
        saveBurnCapSettings({ poolCalibration: resolvedEmpty.updatedCalibration }, settingsPath);
      } catch {
        // Non-critical
      }
    }
    return {
      date: getLocalDateStr(),
      count: 0,
      topChats: [],
      totalCost: 0,
      totalSteps: 0,
      totalTokens: 0,
      totalSavings: 0,
      avgScore: 0,
      quotaLimits,
      poolCalibration: resolvedEmpty.calibrationChanged ? resolvedEmpty.updatedCalibration : settings.poolCalibration,
      limits: {
        window5h: { totalQuota: 0, totalCost: 0, totalSteps: 0, totalTokens: 0, byModel: [] },
        window7d: { totalQuota: 0, totalCost: 0, totalSteps: 0, totalTokens: 0, byModel: [] },
        pools: resolvedEmpty.pools,
        computedAt: nowMs,
      },
    };
  }

  const cutoff5h = nowMs - 5 * 3600 * 1000;
  const cutoff7d = nowMs - 7 * 24 * 3600 * 1000;
  const todayStr = getLocalDateStr();
  const chats = [];

  const map5h = new Map();
  const map7d = new Map();
  const allSteps7d = [];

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
      const isToday = getLocalDateStr(st.mtime) === todayStr;
      const isWithin7d = st.mtimeMs >= cutoff7d;
      if (!isToday && !isWithin7d) continue;

      let cached = todayConvCache.get(d.name);
      if (
        !cached ||
        cached.mtimeMs !== st.mtimeMs ||
        cached.size !== st.size ||
        cached.pricingKey !== pricingKey
      ) {
        const stats = analyzeConversation(d.name, tf, pricing, new Set(), 3);
        if (!stats || stats.plannerSteps === 0) {
          todayConvCache.set(d.name, { mtimeMs: st.mtimeMs, size: st.size, pricingKey, chatRow: null, steps7d: [] });
          continue;
        }
        const chatRow = {
          id: d.name,
          shortId: d.name.slice(0, 8),
          title: extractChatTitle(tf, d.name),
          steps: stats.plannerSteps,
          maxWindow: stats.maxWindow,
          editedFiles: stats.editedFilesCount,
          score: stats.score,
          grade: stats.grade,
          cost: stats.ownCost,
          savings: stats.totalSavingsUsd ?? stats.routingSavingsUsd,
          routingSavings: stats.routingSavingsUsd || 0,
          compactSavings: stats.compactSavingsUsd || 0,
          compactCount: stats.compactCount || 0,
          hookBlocks: stats.hookBlocks || 0,
          tokens: stats.totalInp + stats.totalCache + stats.totalOut,
          triggers: Array.isArray(stats.triggerBreakdown) ? stats.triggerBreakdown : [],
          subagentTriggers: Array.isArray(stats.subagentTriggers) ? stats.subagentTriggers : [],
        };
        const steps7d = [];
        if (Array.isArray(stats.timeline)) {
          for (const p of stats.timeline) {
            const stepMs = p.ts ? Date.parse(p.ts) : NaN;
            const effMs = Number.isFinite(stepMs) ? stepMs : st.mtimeMs;
            if (effMs < cutoff7d) continue;
            steps7d.push({
              effMs,
              baseModel: p.baseModel || getBaseModelName(p.model),
              stepQuota: p.stepQuota || 0,
              stepCost: p.stepCost || 0,
              inp: p.inp || 0,
              cache: p.cache || 0,
              out: p.out || 0,
            });
          }
        }
        cached = { mtimeMs: st.mtimeMs, size: st.size, pricingKey, chatRow, steps7d };
        if (todayConvCache.size > 600) todayConvCache.clear();
        todayConvCache.set(d.name, cached);
      }

      if (!cached.chatRow) continue;
      if (isToday) chats.push(cached.chatRow);

      if (isWithin7d && cached.steps7d.length > 0) {
        for (const p of cached.steps7d) {
          if (p.effMs < cutoff7d) continue;
          allSteps7d.push(p);
          addModelQuota(map7d, p.baseModel, p);
          if (p.effMs >= cutoff5h) {
            addModelQuota(map5h, p.baseModel, p);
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
  const totalRoutingSavings = chats.reduce((s, c) => s + (c.routingSavings || 0), 0);
  const totalCompactSavings = chats.reduce((s, c) => s + (c.compactSavings || 0), 0);
  const totalCompactCount = chats.reduce((s, c) => s + (c.compactCount || 0), 0);
  const totalHookBlocks = chats.reduce((s, c) => s + (c.hookBlocks || 0), 0);
  const avgScore = chats.length > 0 ? Math.round(chats.reduce((s, c) => s + c.score, 0) / chats.length) : 0;

  // Aggregate commands, skills, and subagent costs across today's sessions
  const chatById = new Map(chats.map((c) => [c.id, c]));
  const dayTriggerMap = new Map();
  function mergeDayTrigger(t) {
    if (!t || !t.key) return null;
    const prev = dayTriggerMap.get(t.key) || {
      key: t.key,
      label: t.label,
      kind: t.kind,
      mode: t.mode || 'auto',
      hits: 0,
      directSteps: 0,
      directCost: 0,
      subagentCount: 0,
      subagentSteps: 0,
      subagentCost: 0,
      examplesMap: new Map(),
    };
    if (prev.kind === 'command' && prev.mode !== 'manual' && t.mode === 'manual') prev.mode = 'manual';
    dayTriggerMap.set(t.key, prev);
    return prev;
  }
  function touchExample(bucket, chat) {
    if (!bucket || !chat) return null;
    let ex = bucket.examplesMap.get(chat.id);
    if (!ex) {
      ex = {
        convId: chat.id,
        title: chat.title || chat.shortId,
        cost: 0,
        subagents: 0,
        subCost: 0,
        roles: [],
      };
      bucket.examplesMap.set(chat.id, ex);
    }
    return ex;
  }
  const attributedSubs = new Set();
  for (const c of chats) {
    for (const t of (c.triggers || [])) {
      const b = mergeDayTrigger(t);
      if (!b) continue;
      b.hits += t.hits || 0;
      b.directSteps += t.directSteps || 0;
      b.directCost += t.directCost || 0;
      const ex = touchExample(b, c);
      if (ex) ex.cost += t.directCost || 0;
    }
    for (const st of (c.subagentTriggers || [])) {
      if (!st?.subId || attributedSubs.has(st.subId)) continue;
      const child = chatById.get(st.subId);
      if (!child) continue;
      attributedSubs.add(st.subId);
      const tr = st.trigger || { key: 'model:subagent', label: 'subagent', kind: 'model', mode: 'auto' };
      const b = mergeDayTrigger(tr);
      if (!b) continue;
      if (tr.kind === 'model') b.hits += 1;
      b.subagentCount += 1;
      b.subagentSteps += child.steps || 0;
      b.subagentCost += child.cost || 0;
      const ex = touchExample(b, c);
      if (ex) {
        ex.cost += child.cost || 0;
        ex.subagents += 1;
        ex.subCost += child.cost || 0;
        if (st.role && ex.roles.length < 3 && !ex.roles.includes(st.role)) ex.roles.push(st.role);
      }
    }
  }
  const triggerBreakdownRaw = [...dayTriggerMap.values()]
    .map(({ examplesMap, ...t }) => {
      const totalCost = (t.directCost || 0) + (t.subagentCost || 0);
      const runs = Math.max(1, t.hits || t.subagentCount || 1);
      const examples = [...examplesMap.values()]
        .filter((x) => x.cost > 0 || x.subagents > 0)
        .sort((a, b) => b.cost - a.cost)
        .slice(0, 5);
      return {
        ...t,
        totalCost,
        avgCost: totalCost / runs,
        examples,
      };
    })
    .filter((t) => t.hits > 0 || t.subagentCount > 0 || t.totalCost > 0)
    .sort((a, b) => (b.totalCost - a.totalCost) || (b.subagentCount - a.subagentCount) || (b.hits - a.hits));

  const dayTrigSum = triggerBreakdownRaw.reduce((s, t) => s + t.totalCost, 0);
  const triggerBreakdown = triggerBreakdownRaw.map((t) => ({
    ...t,
    sharePct: dayTrigSum > 0 ? Math.min(100, Math.round((t.totalCost / dayTrigSum) * 100)) : 0,
  }));

  const resolved = resolvePoolWindows({
    steps: allSteps7d,
    poolCalibration: settings.poolCalibration,
    quotaLimits,
    nowMs,
  });
  if (resolved.calibrationChanged) {
    try {
      saveBurnCapSettings({ poolCalibration: resolved.updatedCalibration }, settingsPath);
    } catch {
      // Non-critical
    }
  }

  const result = {
    date: todayStr,
    count: chats.length,
    totalCost,
    totalSteps,
    totalTokens,
    totalSavings,
    totalRoutingSavings,
    totalCompactSavings,
    totalCompactCount,
    totalHookBlocks,
    avgScore,
    triggerBreakdown,
    topChats: chats.slice(0, 8).map(({ triggers, subagentTriggers, ...rest }) => rest),
    quotaLimits,
    poolCalibration: resolved.calibrationChanged ? resolved.updatedCalibration : settings.poolCalibration,
    limits: {
      window5h: finalizeWindow(map5h),
      window7d: finalizeWindow(map7d),
      pools: resolved.pools,
      computedAt: nowMs,
    },
  };
  todayResultCache = { at: Date.now(), settingsKey, value: result };
  return result;
}

function sendJson(res, obj, status = 200) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function unquoteArgPath(raw) {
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

function cleanUserRequestText(raw) {
  let txt = String(raw || '');
  const m = txt.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (m) txt = m[1];
  txt = txt.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '');
  txt = txt.replace(/\s+/g, ' ').trim();
  return txt;
}

const HANDOFF_EDIT_TOOLS = new Set([
  'edit_file',
  'write_file',
  'replace_content',
  'replace_in_files',
  'replace_symbol_body',
  'insert_after_symbol',
  'insert_before_symbol',
]);

/**
 * Builds a ready-to-paste handoff prompt for continuing work in a fresh Antigravity chat (0 LLM tokens).
 * @param {string} convId
 * @param {{ title?: string, lang?: string, brainDir?: string }} [opts]
 */
export function buildHandoffPrompt(convId, opts = {}) {
  const brainDir = opts.brainDir || BRAIN_DIR;
  const lang = opts.lang === 'en' ? 'en' : 'ru';
  const convDir = path.join(brainDir, convId);
  const transcriptPath = path.join(convDir, '.system_generated', 'logs', 'transcript.jsonl');
  const title = (opts.title || extractChatTitle(transcriptPath, convId) || convId.slice(0, 8)).trim();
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
    if (recentFiles.length) {
      lines.push(`- **Touched files:** ${recentFiles.map((f) => `\`${f}\``).join(', ')}`);
    }
    if (artifacts.length) {
      lines.push(`- **Artifacts:** ${artifacts.map((a) => `\`${a}\``).join(', ')}`);
    }
    if (replyClip) {
      lines.push(`- **Where we stopped:** ${replyClip}`);
    }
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
    if (recentFiles.length) {
      lines.push(`- **Изменённые файлы:** ${recentFiles.map((f) => `\`${f}\``).join(', ')}`);
    }
    if (artifacts.length) {
      lines.push(`- **Артефакты:** ${artifacts.map((a) => `\`${a}\``).join(', ')}`);
    }
    if (replyClip) {
      lines.push(`- **На чём остановились:** ${replyClip}`);
    }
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

function getTodayDataForCodex(codexAdapter, settingsPath) {
  const nowMs = Date.now();
  const pricing = loadPricingSafe();
  const settings = loadBurnCapSettings(settingsPath);
  const quotaLimits = pricing?.quotaLimits || { window5h: 150, window7d: 1000 };
  const cutoff5h = nowMs - 5 * 3600 * 1000;
  const cutoff7d = nowMs - 7 * 24 * 3600 * 1000;
  const todayStr = getLocalDateStr();

  const recent7d = codexAdapter.listRecentSessions({ sinceMs: cutoff7d, limit: 200 });
  const chats = [];
  const map5h = new Map();
  const map7d = new Map();
  const allSteps7d = [];
  let latestCodexRateLimits = null;

  function addModelQuota(map, baseModel, step) {
    const prev = map.get(baseModel) || { model: baseModel, quotaUnits: 0, cost: 0, steps: 0, tokens: 0 };
    prev.quotaUnits += Number(step.stepQuota || 0);
    prev.cost += Number(step.stepCost || 0);
    prev.steps += 1;
    prev.tokens += Number(step.inp || 0) + Number(step.cache || 0) + Number(step.out || 0);
    map.set(baseModel, prev);
  }

  for (const sess of recent7d) {
    try {
      const stats = codexAdapter.analyzeSession(sess.id, pricing, sess.filePath);
      if (!stats || stats.plannerSteps === 0) continue;
      if (!latestCodexRateLimits && stats.codexRateLimits) {
        latestCodexRateLimits = stats.codexRateLimits;
      }
      const isToday = getLocalDateStr(new Date(sess.mtimeMs)) === todayStr;
      if (isToday) {
        chats.push({
          id: sess.id,
          shortId: sess.id.slice(0, 8),
          title: codexAdapter.getSessionTitle(sess.id, sess.filePath),
          steps: stats.plannerSteps,
          maxWindow: stats.maxWindow,
          editedFiles: stats.editedFilesCount,
          score: stats.score,
          grade: stats.grade,
          cost: stats.ownCost,
          savings: stats.totalSavingsUsd || 0,
          routingSavings: 0,
          compactSavings: 0,
          compactCount: stats.compactCount || 0,
          hookBlocks: 0,
          tokens: stats.totalInp + stats.totalCache + stats.totalOut,
          triggers: [],
          subagentTriggers: [],
        });
      }
      for (const p of stats.timeline || []) {
        const stepMs = p.ts ? Date.parse(p.ts) : NaN;
        const effMs = Number.isFinite(stepMs) ? stepMs : sess.mtimeMs;
        if (effMs < cutoff7d) continue;
        const row = {
          effMs,
          baseModel: p.baseModel || p.model || 'gpt-5.3-codex',
          stepQuota: p.stepQuota || 0,
          stepCost: p.stepCost || 0,
          inp: p.inp || 0,
          cache: p.cache || 0,
          out: p.out || 0,
        };
        allSteps7d.push(row);
        addModelQuota(map7d, row.baseModel, row);
        if (effMs >= cutoff5h) addModelQuota(map5h, row.baseModel, row);
      }
    } catch {
      // skip corrupted rollout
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

  const resolvedPools = resolvePoolWindows({
    steps: allSteps7d,
    poolCalibration: settings.poolCalibration || {},
    quotaLimits,
    nowMs,
  });

  // Override Codex pool with exact native rate_limits from Codex rollout logs when available
  if (latestCodexRateLimits?.window5h) {
    resolvedPools.pools.claude['5h'] = {
      ...(resolvedPools.pools.claude['5h'] || {}),
      usedPct: latestCodexRateLimits.window5h.usedPct,
      resetAt: latestCodexRateLimits.window5h.resetsAt || resolvedPools.pools.claude['5h']?.resetAt || 0,
      calibrated: true,
    };
  }
  if (latestCodexRateLimits?.window7d) {
    resolvedPools.pools.claude['7d'] = {
      ...(resolvedPools.pools.claude['7d'] || {}),
      usedPct: latestCodexRateLimits.window7d.usedPct,
      resetAt: latestCodexRateLimits.window7d.resetsAt || resolvedPools.pools.claude['7d']?.resetAt || 0,
      calibrated: true,
    };
  }

  chats.sort((a, b) => b.cost - a.cost);
  const totalCost = chats.reduce((s, c) => s + c.cost, 0);
  const totalSteps = chats.reduce((s, c) => s + c.steps, 0);
  const totalTokens = chats.reduce((s, c) => s + c.tokens, 0);
  const totalSavings = chats.reduce((s, c) => s + (c.savings || 0), 0);
  const avgScore = chats.length > 0 ? Math.round(chats.reduce((s, c) => s + c.score, 0) / chats.length) : 0;

  return {
    agent: 'codex',
    date: todayStr,
    count: chats.length,
    topChats: chats.slice(0, 10),
    totalCost,
    totalSteps,
    totalTokens,
    totalSavings,
    avgScore,
    quotaLimits,
    poolCalibration: settings.poolCalibration || {},
    codexRateLimits: latestCodexRateLimits,
    limits: {
      window5h: finalizeWindow(map5h),
      window7d: finalizeWindow(map7d),
      pools: resolvedPools.pools,
      computedAt: nowMs,
    },
  };
}

export function createHudServer(options = {}) {
  const port = Number(options.port ?? PORT);
  const settingsPath = options.settingsPath || undefined;
  const allowNoAuth = options.allowNoAuth === true;
  const osAdapter = options.osAdapter || DEFAULT_OS;
  const requestedAgent = options.agent || process.env.BURNCAP_AGENT || 'antigravity';
  const activeAgent = resolveAgentAdapter(requestedAgent, {
    osAdapter,
    fallbackAgent: 'antigravity',
    codexHome: options.codexHome,
  });
  const envToken =
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN ||
    process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN ||
    process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN ||
    '';
  const uiToken = allowNoAuth ? '' : (options.uiToken ?? envToken);

  function isAuthorized(req, urlObj) {
    if (!uiToken) return true;
    const h = req.headers['x-sidecar-token'];
    const q = urlObj.searchParams.get('token');
    return h === uiToken || q === uiToken;
  }

  function isAllowedOrigin(origin) {
    if (!origin || origin === 'null') return true;
    try {
      const parsed = new URL(origin);
      if (parsed.protocol === 'vscode-webview:' || parsed.protocol === 'antigravity:' || parsed.protocol === 'file:') {
        return true;
      }
      const isLocal = parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]';
      return isLocal && (parsed.protocol === 'http:' || parsed.protocol === 'https:');
    } catch {
      return false;
    }
  }

  const server = http.createServer((req, res) => {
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
      const pricing = loadPricingSafe();

      if (activeAgent.id === 'codex') {
        const recentRaw = activeAgent.listRecentSessions({ limit: 15 });
        const recent = recentRaw.map((r) => ({
          id: r.id,
          title: activeAgent.getSessionTitle(r.id, r.filePath),
          mtimeMs: r.mtimeMs,
          size: r.size,
        }));
        const targetId = isAuto ? (recent[0]?.id || '') : requestedId;
        const stats = targetId ? activeAgent.analyzeSession(targetId, pricing) : null;
        const meta = recent.find((r) => r.id === targetId);
        const activeModelId = stats?.timeline?.length ? String(stats.timeline[stats.timeline.length - 1].model || '') : '';
        const tierInfo = getModelPricingInfo(activeModelId, { flatRateThreshold: 150_000 });
        const modelThreshold = tierInfo.tieredMultiplier > 1 ? tierInfo.tieredThreshold : 150_000;
        const modelTieredMult = tierInfo.tieredMultiplier;
        const sessionReset = stats
          ? evaluateSessionReset({
              totalProcessed: stats.totalProcessed ?? (stats.totalInp + stats.totalCache + stats.totalOut),
              compactCount: stats.compactCount || 0,
              settings,
            })
          : null;

        sendJson(res, {
          agent: 'codex',
          mode: isAuto ? 'auto' : 'manual',
          activeId: targetId,
          activeTitle: meta?.title || (targetId ? targetId.slice(0, 8) : dict.noActiveChats),
          recent,
          stats,
          sessionReset,
          modelThreshold,
          modelTieredMult,
          theme: readAntigravityTheme(),
          updatedAt: new Date().toISOString(),
        });
        return;
      }

      const recent = listRecentConversations(15);
      const targetId = isAuto ? (recent[0]?.id || '') : requestedId;

      const stats = targetId ? analyzeConversation(targetId, '', pricing) : null;
      const meta = recent.find((r) => r.id === targetId);
      const activeModelId = stats?.timeline?.length ? String(stats.timeline[stats.timeline.length - 1].model || '') : '';
      const tierInfo = getModelPricingInfo(activeModelId, { flatRateThreshold: 150_000 });
      const modelThreshold = tierInfo.tieredMultiplier > 1 ? tierInfo.tieredThreshold : 150_000;
      const modelTieredMult = tierInfo.tieredMultiplier;
      const sessionReset = stats
        ? evaluateSessionReset({
            totalProcessed: stats.totalProcessed ?? (stats.totalInp + stats.totalCache + stats.totalOut),
            compactCount: stats.compactCount || 0,
            settings,
          })
        : null;

      sendJson(res, {
        agent: 'antigravity',
        mode: isAuto ? 'auto' : 'manual',
        activeId: targetId,
        activeTitle: meta?.title || (targetId ? targetId.slice(0, 8) : dict.noActiveChats),
        recent,
        stats,
        sessionReset,
        modelThreshold,
        modelTieredMult,
        theme: readAntigravityTheme(),
        updatedAt: new Date().toISOString(),
      });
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
        if (!targetId) {
          sendJson(res, { error: 'no_active_conversation' }, 404);
          return;
        }
        const meta = recentRaw.find((r) => r.id === targetId);
        const handoff = activeAgent.buildHandoff(targetId, {
          explicitPath: meta?.filePath || '',
          lang: settings.lang,
        });
        if (!handoff) {
          sendJson(res, { error: 'no_active_conversation' }, 404);
          return;
        }
        sendJson(res, handoff);
        return;
      }

      const recent = listRecentConversations(15);
      const targetId = isAuto ? (recent[0]?.id || '') : requestedId;
      if (!targetId) {
        sendJson(res, { error: 'no_active_conversation' }, 404);
        return;
      }
      const meta = recent.find((r) => r.id === targetId);
      const handoff = buildHandoffPrompt(targetId, {
        title: meta?.title || '',
        lang: settings.lang,
      });
      sendJson(res, handoff);
      return;
    }

    if (pathname === '/api/today') {
      const todayPayload =
        activeAgent.id === 'codex'
          ? getTodayDataForCodex(activeAgent, settingsPath)
          : { agent: 'antigravity', ...getTodayData(settingsPath) };
      sendJson(res, { ...todayPayload, theme: readAntigravityTheme() });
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
          settings: loadBurnCapSettings(settingsPath),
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
            const saved = saveBurnCapSettings(parsed, settingsPath);
            todayResultCache = { at: 0, settingsKey: '', value: null };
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

  return server;
}

const resolvedArgv1 = process.argv[1] ? path.resolve(process.argv[1]) : '';
const resolvedSelf = path.resolve(fileURLToPath(import.meta.url));
const isDirectRun = Boolean(
  resolvedArgv1 &&
    (process.platform === 'win32'
      ? resolvedArgv1.toLowerCase() === resolvedSelf.toLowerCase()
      : resolvedArgv1 === resolvedSelf),
);
if (isDirectRun) {
  const server = createHudServer({ port: PORT });
  server.listen(PORT, BIND_HOST, () => {
    console.log(`[chat-cost-hud] listening on http://${BIND_HOST}:${PORT}`);
  });

  function shutdown() {
    server.close(() => process.exit(0));
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}
