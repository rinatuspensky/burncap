/**
 * Shared BurnCap (chat-cost-hud) settings store.
 * Stored inside plugin root (`settings.json`) so defaults work out-of-the-box on install
 * and changes from the right-hand HUD panel apply immediately to PreInvocation / PreToolUse hooks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_LANG, normalizeLang } from './i18n.mjs';
import {
  DEFAULT_GUARD_MODES,
  GUARD_IDS,
  GUARD_MODES,
  normalizeGuardModes,
} from './guard-modes.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SETTINGS_FILE = path.resolve(__dirname, '..', 'settings.json');

export const DEFAULT_SETTINGS = Object.freeze({
  fileGuardEnabled: true,
  antiBloatGuardEnabled: true,
  thrashingGuardEnabled: true,
  modelSwitchGuardEnabled: true,
  guardModes: DEFAULT_GUARD_MODES,
  enableModelDiet: false,
  earlyCompactMode: 'strict',
  chatWarningsEnabled: true,
  maxTextKb: 40,
  maxPdfMb: 2,
  maxMediaMb: 5,
  maxImageCount: 4,
  newChatThresholdM: 4,
  projectBudgetUsd: 0,
  poolCalibration: {},
  quotaLimits: { window5h: 150, window7d: 1000, claudeWindow5h: 14, claudeWindow7d: 50 },
  hudThemeMode: 'auto',
  heroUnitMode: 'usd',
  uiMode: 'minimal',
  lang: DEFAULT_LANG,
  collapsedCards: {},
  cardOrder: { chat: [], today: [] },
});

function clampNum(val, fallback, min, max, decimals = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.max(min, Math.min(max, n));
  if (decimals > 0) {
    const k = 10 ** decimals;
    return Math.round(clamped * k) / k;
  }
  return Math.round(clamped);
}

function normalizeQuotaLimits(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const w5 = Number(src.window5h);
  const w7 = Number(src.window7d);
  const cw5 = Number(src.claudeWindow5h);
  const cw7 = Number(src.claudeWindow7d);
  return {
    window5h: Number.isFinite(w5) && w5 > 0 ? Math.round(w5 * 100) / 100 : DEFAULT_SETTINGS.quotaLimits.window5h,
    window7d: Number.isFinite(w7) && w7 > 0 ? Math.round(w7 * 100) / 100 : DEFAULT_SETTINGS.quotaLimits.window7d,
    claudeWindow5h: Number.isFinite(cw5) && cw5 > 0 ? Math.round(cw5 * 100) / 100 : DEFAULT_SETTINGS.quotaLimits.claudeWindow5h,
    claudeWindow7d: Number.isFinite(cw7) && cw7 > 0 ? Math.round(cw7 * 100) / 100 : DEFAULT_SETTINGS.quotaLimits.claudeWindow7d,
  };
}

function normalizePoolWindow(w) {
  if (!w || typeof w !== 'object' || Array.isArray(w)) return null;
  const usedPct = Number(w.usedPct);
  const base = Number(w.base);
  const resetAt = Number(w.resetAt);
  const calibratedAt = Number(w.calibratedAt);
  return {
    usedPct: Number.isFinite(usedPct) ? Math.max(0, Math.min(100, usedPct)) : 0,
    base: Number.isFinite(base) ? Math.max(0, base) : 0,
    resetAt: Number.isFinite(resetAt) && resetAt > 0 ? Math.round(resetAt) : 0,
    calibratedAt: Number.isFinite(calibratedAt) && calibratedAt > 0 ? Math.round(calibratedAt) : 0,
  };
}

function normalizePoolCalibration(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const pool of ['gemini', 'claude']) {
    const p = raw[pool];
    if (!p || typeof p !== 'object' || Array.isArray(p)) continue;
    const item = {};
    for (const win of ['5h', '7d']) {
      const nw = normalizePoolWindow(p[win]);
      if (nw) item[win] = nw;
    }
    if (Object.keys(item).length > 0) out[pool] = item;
  }
  return out;
}

function normalizeCollapsedCards(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && k.length <= 64 && typeof v === 'boolean') {
      out[k] = v;
    }
  }
  return out;
}

function normalizeCardOrder(raw) {
  const out = { chat: [], today: [] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const scope of ['chat', 'today']) {
    const arr = raw[scope];
    if (!Array.isArray(arr)) continue;
    const seen = new Set();
    for (const item of arr) {
      if (typeof item === 'string' && item.length > 0 && item.length <= 40 && /^[a-z0-9_]+$/.test(item) && !seen.has(item)) {
        seen.add(item);
        out[scope].push(item);
        if (out[scope].length >= 16) break;
      }
    }
  }
  return out;
}

export function normalizeBurnCapSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const guardModes = normalizeGuardModes(src.guardModes, src);
  return {
    fileGuardEnabled: guardModes.fileGuard !== 'off',
    antiBloatGuardEnabled: guardModes.antiBloatGuard !== 'off',
    thrashingGuardEnabled: guardModes.thrashingGuard !== 'off',
    modelSwitchGuardEnabled:
      typeof src.modelSwitchGuardEnabled === 'boolean' ? src.modelSwitchGuardEnabled : DEFAULT_SETTINGS.modelSwitchGuardEnabled,
    guardModes,
    enableModelDiet: typeof src.enableModelDiet === 'boolean' ? src.enableModelDiet : DEFAULT_SETTINGS.enableModelDiet,
    earlyCompactMode: src.earlyCompactMode === 'standard' ? 'standard' : 'strict',
    chatWarningsEnabled:
      typeof src.chatWarningsEnabled === 'boolean' ? src.chatWarningsEnabled : DEFAULT_SETTINGS.chatWarningsEnabled,
    maxTextKb: clampNum(src.maxTextKb, DEFAULT_SETTINGS.maxTextKb, 5, 2000, 0),
    maxPdfMb: clampNum(src.maxPdfMb, DEFAULT_SETTINGS.maxPdfMb, 0.5, 100, 1),
    maxMediaMb: clampNum(src.maxMediaMb, DEFAULT_SETTINGS.maxMediaMb, 0.5, 200, 1),
    maxImageCount: clampNum(src.maxImageCount, DEFAULT_SETTINGS.maxImageCount, 1, 50, 0),
    newChatThresholdM: clampNum(src.newChatThresholdM, DEFAULT_SETTINGS.newChatThresholdM, 1, 20, 1),
    projectBudgetUsd: clampNum(src.projectBudgetUsd, DEFAULT_SETTINGS.projectBudgetUsd, 0, 10000, 1),
    poolCalibration: normalizePoolCalibration(src.poolCalibration),
    quotaLimits: normalizeQuotaLimits(src.quotaLimits),
    hudThemeMode: typeof src.hudThemeMode === 'string' && src.hudThemeMode.trim() ? src.hudThemeMode.trim().slice(0, 40) : DEFAULT_SETTINGS.hudThemeMode,
    heroUnitMode: src.heroUnitMode === 'quota' ? 'quota' : 'usd',
    uiMode: src.uiMode === 'detailed' ? 'detailed' : 'minimal',
    lang: normalizeLang(src.lang, DEFAULT_LANG),
    collapsedCards: normalizeCollapsedCards(src.collapsedCards),
    cardOrder: normalizeCardOrder(src.cardOrder),
  };
}

export function loadBurnCapSettings(settingsPath = process.env.BURNCAP_SETTINGS_FILE || SETTINGS_FILE) {
  try {
    if (!fs.existsSync(settingsPath)) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8').replace(/^\uFEFF/, ''));
    return normalizeBurnCapSettings(parsed);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveBurnCapSettings(patch, settingsPath = SETTINGS_FILE) {
  const current = loadBurnCapSettings(settingsPath);
  const safePatch = patch && typeof patch === 'object' ? patch : {};
  const mergedGuardModes = { ...current.guardModes };
  const patchModes =
    safePatch.guardModes && typeof safePatch.guardModes === 'object' && !Array.isArray(safePatch.guardModes)
      ? safePatch.guardModes
      : null;

  for (const id of GUARD_IDS) {
    if (patchModes && typeof patchModes[id] === 'string' && GUARD_MODES.includes(patchModes[id])) {
      mergedGuardModes[id] = patchModes[id];
    }
  }

  // Legacy boolean compatibility when caller omits guardModes for that guard
  const legacyPairs = [
    ['fileGuard', 'fileGuardEnabled'],
    ['antiBloatGuard', 'antiBloatGuardEnabled'],
    ['thrashingGuard', 'thrashingGuardEnabled'],
  ];
  for (const [guardId, flagKey] of legacyPairs) {
    if (patchModes && typeof patchModes[guardId] === 'string' && GUARD_MODES.includes(patchModes[guardId])) continue;
    if (typeof safePatch[flagKey] !== 'boolean') continue;
    if (safePatch[flagKey] === false) {
      mergedGuardModes[guardId] = 'off';
    } else if (mergedGuardModes[guardId] === 'off') {
      mergedGuardModes[guardId] = 'block';
    }
  }

  const next = normalizeBurnCapSettings({
    ...current,
    ...safePatch,
    guardModes: mergedGuardModes,
  });
  const tmpFile = `${settingsPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpFile, JSON.stringify(next, null, 2) + '\n', 'utf8');
    fs.renameSync(tmpFile, settingsPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // Non-critical
    }
    throw err;
  }
  return next;
}
