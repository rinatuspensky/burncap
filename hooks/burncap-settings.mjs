/**
 * Shared BurnCap (chat-cost-hud) settings store.
 * Stored inside plugin root (`settings.json`) so defaults work out-of-the-box on install
 * and changes from the right-hand HUD panel apply immediately to PreInvocation / PreToolUse hooks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SETTINGS_FILE = path.resolve(__dirname, '..', 'settings.json');

export const DEFAULT_SETTINGS = Object.freeze({
  fileGuardEnabled: true,
  maxTextKb: 40,
  maxPdfMb: 2,
  maxMediaMb: 5,
  maxImageCount: 4,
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

export function normalizeBurnCapSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    fileGuardEnabled:
      typeof src.fileGuardEnabled === 'boolean' ? src.fileGuardEnabled : DEFAULT_SETTINGS.fileGuardEnabled,
    maxTextKb: clampNum(src.maxTextKb, DEFAULT_SETTINGS.maxTextKb, 5, 2000, 0),
    maxPdfMb: clampNum(src.maxPdfMb, DEFAULT_SETTINGS.maxPdfMb, 0.5, 100, 1),
    maxMediaMb: clampNum(src.maxMediaMb, DEFAULT_SETTINGS.maxMediaMb, 0.5, 200, 1),
    maxImageCount: clampNum(src.maxImageCount, DEFAULT_SETTINGS.maxImageCount, 1, 50, 0),
  };
}

export function loadBurnCapSettings(settingsPath = SETTINGS_FILE) {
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
  const next = normalizeBurnCapSettings({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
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
