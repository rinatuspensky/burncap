import { ui } from './state.js';
import { tr } from './i18n.js';

export function parseHexRgb(hex) {
  let h = String(hex || '').replace('#', '').trim();
  if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
  if (h.length !== 6) return null;
  const num = parseInt(h, 16);
  if (Number.isNaN(num)) return null;
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function mixRgb(a, b, t) {
  const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
  return [
    clamp(a[0] + (b[0] - a[0]) * t),
    clamp(a[1] + (b[1] - a[1]) * t),
    clamp(a[2] + (b[2] - a[2]) * t),
  ];
}

export function toHex(rgb) {
  return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
}

export function toRgba(rgb, alpha) {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha})`;
}

export function relLum(rgb) {
  return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]) / 255;
}

export const THEME_PRESETS = {
  'antigravity-dark': { bg: '#1e1e24', fg: '#f2f2f6', accent: '#a78bfa', label: 'Antigravity Dark' },
  'antigravity-light': { bg: '#f5f5f7', fg: '#1c1d22', accent: '#7c3aed', label: 'Antigravity Light' },
  dracula: { bg: '#282a36', fg: '#f8f8f2', accent: '#bd93f9', label: 'Dracula' },
  'tokyo-night': { bg: '#1a1b26', fg: '#c0caf5', accent: '#7aa2f7', label: 'Tokyo Night' },
  'one-dark': { bg: '#282c34', fg: '#abb2bf', accent: '#61afef', label: 'One Dark Pro' },
  monokai: { bg: '#272822', fg: '#f8f8f2', accent: '#a6e22e', label: 'Monokai' },
  nord: { bg: '#2e3440', fg: '#eceff4', accent: '#88c0d0', label: 'Nord' },
  'gruvbox-dark': { bg: '#282828', fg: '#ebdbb2', accent: '#fe8019', label: 'Gruvbox Dark' },
  'solarized-dark': { bg: '#002b36', fg: '#eee8d5', accent: '#268bd2', label: 'Solarized Dark' },
  'solarized-light': { bg: '#fdf6e3', fg: '#073642', accent: '#268bd2', label: 'Solarized Light' },
  'github-light': { bg: '#ffffff', fg: '#1f2328', accent: '#0969da', label: 'GitHub Light' },
};

const DEFAULT_HOST_FONT_SIZE = 14;

export function computeFontScale(fontSize) {
  const n = Number(fontSize);
  if (!Number.isFinite(n) || n < 10 || n > 32) return 1;
  if (n <= DEFAULT_HOST_FONT_SIZE) {
    return Math.round((n / DEFAULT_HOST_FONT_SIZE) * 1000) / 1000;
  }
  const softened = 1 + ((n - DEFAULT_HOST_FONT_SIZE) / DEFAULT_HOST_FONT_SIZE) * 0.7;
  return Math.min(1.35, Math.round(softened * 1000) / 1000);
}

export function applyHostTheme(theme) {
  if (theme) ui.lastHostTheme = theme;
  const prefersLight = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches;
  const autoSeed = prefersLight ? ui.lastHostTheme?.light : ui.lastHostTheme?.dark;
  const presetSeed = ui.themeMode !== 'auto' ? THEME_PRESETS[ui.themeMode] : null;
  const seed = presetSeed || autoSeed;

  const fallbackBg = prefersLight ? '#f5f5f7' : '#1e1e24';
  const fallbackFg = prefersLight ? '#1c1d22' : '#f2f2f6';
  const fallbackAccent = prefersLight ? '#7c3aed' : '#a78bfa';

  const bgHex = seed?.bg || fallbackBg;
  const fgHex = seed?.fg || fallbackFg;
  const accHex = seed?.accent || fallbackAccent;

  const effectiveFontSize = ui.fontSizeMode && ui.fontSizeMode !== 'auto'
    ? Number(ui.fontSizeMode)
    : ui.lastHostTheme?.fontSize;
  const fontScale = computeFontScale(effectiveFontSize);
  const sig = `${ui.themeMode}|${ui.fontSizeMode}|${prefersLight ? 'L' : 'D'}|${bgHex}|${fgHex}|${accHex}|${fontScale}`;
  const hintEl = document.getElementById('cfg-theme-active-hint');
  if (hintEl) {
    const hostName = (prefersLight ? ui.lastHostTheme?.presetLight : ui.lastHostTheme?.presetDark) || (prefersLight ? tr('themeLight') : tr('themeDark'));
    const hostBg = autoSeed?.bg || fallbackBg;
    hintEl.textContent = ui.themeMode === 'auto'
      ? tr('themeHintAuto', hostName, hostBg)
      : tr('themeHintManual', hostName, hostBg);
  }
  if (sig === ui.lastThemeSig) return;
  ui.lastThemeSig = sig;

  const bgRgb = parseHexRgb(bgHex) || [30, 30, 36];
  const fgRgb = parseHexRgb(fgHex) || [242, 242, 246];
  const accRgb = parseHexRgb(accHex) || [167, 139, 250];
  const isLight = relLum(bgRgb) > 0.55;
  document.documentElement.dataset.theme = isLight ? 'light' : 'dark';

  const bodyBg = bgHex;
  const cardBg = isLight ? toHex(mixRgb(bgRgb, [255, 255, 255], 0.78)) : toHex(mixRgb(bgRgb, fgRgb, 0.045));
  const card2Bg = isLight ? toHex(mixRgb(bgRgb, [0, 0, 0], 0.045)) : toHex(mixRgb(bgRgb, fgRgb, 0.085));
  const muted = toHex(mixRgb(fgRgb, bgRgb, 0.42));
  const subtle = toHex(mixRgb(fgRgb, bgRgb, 0.58));
  const onAccent = relLum(accRgb) > 0.48 ? '#181920' : '#ffffff';

  const r = document.documentElement.style;
  r.setProperty('--font-scale', String(fontScale));
  r.setProperty('--bg', bodyBg);
  r.setProperty('--card', cardBg);
  r.setProperty('--card-2', card2Bg);
  r.setProperty('--text', fgHex);
  r.setProperty('--muted', muted);
  r.setProperty('--subtle', subtle);
  r.setProperty('--accent', accHex);
  r.setProperty('--on-accent', onAccent);
  r.setProperty('--accent-soft', toRgba(accRgb, isLight ? 0.14 : 0.18));
  r.setProperty('--border', toRgba(fgRgb, isLight ? 0.12 : 0.09));
  r.setProperty('--border-strong', toRgba(fgRgb, isLight ? 0.22 : 0.17));
  r.setProperty('--surface-tint', toRgba(fgRgb, isLight ? 0.035 : 0.03));
  r.setProperty('--track-bg', toRgba(fgRgb, isLight ? 0.11 : 0.09));
  r.setProperty('--pill-bg', toRgba(fgRgb, isLight ? 0.06 : 0.07));
  r.setProperty('--pill-active-bg', toRgba(fgRgb, isLight ? 0.11 : 0.13));
  r.setProperty('--row-border', toRgba(fgRgb, isLight ? 0.08 : 0.06));
  r.setProperty('--row-hover', toRgba(fgRgb, isLight ? 0.04 : 0.045));
  r.setProperty('--time-mark', isLight ? '#1c1d22' : '#ffffff');
  r.setProperty('--green', isLight ? '#059669' : '#34d399');
  r.setProperty('--yellow', isLight ? '#d97706' : '#fbbf24');
  r.setProperty('--red', isLight ? '#e11d48' : '#fb7185');
  r.setProperty('--blue', isLight ? '#0284c7' : '#38bdf8');
}

if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyHostTheme(ui.lastHostTheme));
}
