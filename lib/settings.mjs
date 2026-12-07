/**
 * Persistent user settings for Token HUD.
 * Stored in $PLUGIN_DATA/settings.json when available, otherwise ~/.gemini/token-hud-settings.json.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeLang } from './i18n.mjs';

export const DEFAULT_SETTINGS = {
  lang: 'auto', // 'auto' | 'en' | 'ru' | 'es'
  dailyBudgetUsd: 0, // 0 = disabled
  yellowWindow: 80_000,
  redWindow: 140_000,
};

export function getSettingsPath() {
  if (process.env.PLUGIN_DATA) {
    return path.join(process.env.PLUGIN_DATA, 'settings.json');
  }
  return path.join(os.homedir(), '.gemini', 'token-hud-settings.json');
}

function clampNumber(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeSettings(raw = {}) {
  const langRaw = String(raw.lang || 'auto').trim().toLowerCase();
  const lang = langRaw === 'auto' ? 'auto' : normalizeLang(langRaw, 'en');
  const yellowWindow = Math.round(clampNumber(raw.yellowWindow, 20_000, 500_000, DEFAULT_SETTINGS.yellowWindow));
  const redWindow = Math.round(
    clampNumber(raw.redWindow, Math.max(yellowWindow + 10_000, 40_000), 1_000_000, DEFAULT_SETTINGS.redWindow),
  );
  const dailyBudgetUsd = Number(clampNumber(raw.dailyBudgetUsd, 0, 10_000, DEFAULT_SETTINGS.dailyBudgetUsd).toFixed(2));
  return { lang, dailyBudgetUsd, yellowWindow, redWindow };
}

export function loadSettings(explicitPath = '') {
  const filePath = explicitPath || getSettingsPath();
  try {
    if (!fs.existsSync(filePath)) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return sanitizeSettings(parsed);
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch, explicitPath = '') {
  const filePath = explicitPath || getSettingsPath();
  const current = loadSettings(filePath);
  const next = sanitizeSettings({ ...current, ...patch });
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(next, null, 2)}\n`, 'utf8');
  return next;
}
