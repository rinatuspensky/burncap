import fs from 'node:fs';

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

let themeCache = { cfgMtime: 0, appMtime: 0, userMtime: 0, value: null };

export function normalizeHex(val) {
  const s = String(val || '').trim();
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(s) ? s : '';
}

export function normalizeFontSize(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 10 || n > 32) return null;
  return Math.round(n * 10) / 10;
}

export function resolvePresetSeed(name) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return null;
  if (THEME_PRESET_SEEDS[key]) return THEME_PRESET_SEEDS[key];
  for (const [k, seed] of Object.entries(THEME_PRESET_SEEDS)) {
    if (key.includes(k) || k.includes(key)) return seed;
  }
  return null;
}

function readJsonSafe(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch {
    // VS Code / Antigravity User/settings.json may contain trailing commas
    const cleaned = raw.replace(/,\s*([}\]])/g, '$1');
    return JSON.parse(cleaned);
  }
}

export function readAntigravityTheme(configJsonPath, appStoragePath, userSettingsPath = '') {
  try {
    const cfgMtime = configJsonPath && fs.existsSync(configJsonPath) ? fs.statSync(configJsonPath).mtimeMs : 0;
    const appMtime = appStoragePath && fs.existsSync(appStoragePath) ? fs.statSync(appStoragePath).mtimeMs : 0;
    const userMtime = userSettingsPath && fs.existsSync(userSettingsPath) ? fs.statSync(userSettingsPath).mtimeMs : 0;
    if (themeCache.value && themeCache.cfgMtime === cfgMtime && themeCache.appMtime === appMtime && themeCache.userMtime === userMtime) {
      return themeCache.value;
    }

    let dark = null;
    let light = null;
    let presetDark = '';
    let presetLight = '';
    let hubBg = '';
    let fontSize = null;
    let editorFontSize = null;

    if (userMtime > 0) {
      try {
        const userCfg = readJsonSafe(userSettingsPath);
        editorFontSize = normalizeFontSize(userCfg?.['editor.fontSize']);
      } catch {
        // ignore malformed User/settings.json
      }
    }

    if (cfgMtime > 0) {
      const cfg = JSON.parse(fs.readFileSync(configJsonPath, 'utf8'));
      const us = cfg?.userSettings || {};
      fontSize = normalizeFontSize(us.fontSize);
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
      const app = JSON.parse(fs.readFileSync(appStoragePath, 'utf8'));
      presetDark = String(app?.['theme-preset-dark'] || '');
      presetLight = String(app?.['theme-preset-light'] || '');
      hubBg = normalizeHex(app?.hubSurfaceBackgroundColor || '');
      if (fontSize === null) {
        fontSize = normalizeFontSize(app?.['jetski.fontSize']);
      }
    }

    if (!dark && presetDark) dark = resolvePresetSeed(presetDark);
    if (!dark && hubBg) dark = { bg: hubBg, fg: '', accent: '' };
    if (!light && presetLight) light = resolvePresetSeed(presetLight);

    const resolvedFontSize = editorFontSize ?? fontSize;
    const value = { dark, light, presetDark, presetLight, fontSize: resolvedFontSize };
    themeCache = { cfgMtime, appMtime, userMtime, value };
    return value;
  } catch {
    return { dark: null, light: null, presetDark: '', presetLight: '', fontSize: null };
  }
}
