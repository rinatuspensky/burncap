const params = new URLSearchParams(window.location.search);

export const TOKEN = window.__BURNCAP_TOKEN__ || params.get('token') || '';
export const INIT_CONV = params.get('conversationId') || '';

function readStorage(key, fallback) {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function readJsonStorage(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') || fallback;
  } catch {
    return fallback;
  }
}

let savedLang = readStorage('chat_cost_hud_lang_v1', 'ru');
if (savedLang !== 'en' && savedLang !== 'ru' && savedLang !== 'es') savedLang = 'ru';

let savedUiMode = readStorage('chat_cost_hud_ui_mode_v1', 'minimal');
if (savedUiMode !== 'detailed') savedUiMode = 'minimal';

let savedView = readStorage('chat_cost_hud_view_v1', 'overview');
if (savedView !== 'overview' && savedView !== 'tokens' && savedView !== 'cache') savedView = 'overview';

let savedMode = readStorage('chat_cost_hud_mode', 'cum');
if (savedMode !== 'step' && savedMode !== 'cum' && savedMode !== 'win') savedMode = 'cum';

let savedTodayPeriod = readStorage('chat_cost_hud_today_period_v1', 'today');
if (savedTodayPeriod !== '7d') savedTodayPeriod = 'today';

let savedTodayGroup = readStorage('chat_cost_hud_today_group_v1', 'projects');
if (savedTodayGroup !== 'projects' && savedTodayGroup !== 'folders' && savedTodayGroup !== 'chats') {
  savedTodayGroup = 'projects';
}

export const TOKEN_CATS = [
  { key: 'inpDocs',         dir: 'in',  i18n: 'catDocs',    color: '#fbbf24' },
  { key: 'inpCode',         dir: 'in',  i18n: 'catCode',    color: '#22d3ee' },
  { key: 'inpTerm',         dir: 'in',  i18n: 'catTerm',    color: '#fb923c' },
  { key: 'inpCacheRebuild', dir: 'in',  i18n: 'catRebuild', color: '#f59e0b' },
  { key: 'inpUser',         dir: 'in',  i18n: 'catUser',    color: '#a3e635' },
  { key: 'outText',         dir: 'out', i18n: 'catText',    color: '#e879f9' },
  { key: 'outTools',        dir: 'out', i18n: 'catTools',   color: '#34d399' },
  { key: 'outThink',        dir: 'out', i18n: 'catThink',   color: '#818cf8' },
];

export const DEFAULT_CARD_ORDER = {
  chat: ['chat_hero', 'limits', 'chart', 'chat_outcome', 'breakdown', 'models', 'triggers'],
  today: ['today_hero', 'today_outcome', 'top_chats', 'today_triggers'],
};

export const ui = {
  currentLang: savedLang,
  uiMode: savedUiMode,
  layoutMode: readStorage('chat_cost_hud_layout_v1', '1col') === 'bento' ? 'bento' : '1col',
  activeTab: 'chat',
  todayPeriod: savedTodayPeriod,
  todayGroupMode: savedTodayGroup,
  heroUnitMode: readStorage('chat_cost_hud_hero_unit_v1', 'usd'),
  earlyCompactMode: readStorage('chat_cost_hud_early_compact_v1', 'strict') === 'standard' ? 'standard' : 'strict',
  selectedConv: INIT_CONV || 'auto',
  lastChatData: null,
  lastTodayData: null,
  lastHostTheme: null,
  lastThemeSig: '',
  themeMode: readStorage('chat_cost_hud_theme_v1', 'auto'),
  fontSizeMode: readStorage('chat_cost_hud_font_size_v1', 'auto'),
  chartView: savedView,
  chartMode: savedMode,
  showLimitCfg: false,
  memoryQuotaLimits: null,
  memoryPoolCal: null,
  compactCopiedUntil: 0,
  compactCopiedMode: 'compact',
  settingsDefaults: { fileGuardEnabled: true, antiBloatGuardEnabled: true, thrashingGuardEnabled: true, modelSwitchGuardEnabled: true, guardModes: { fileGuard: 'block', antiBloatGuard: 'block', thrashingGuard: 'block', contextGuard: 'block' }, enableModelDiet: false, earlyCompactMode: 'strict', chatWarningsEnabled: true, maxTextKb: 40, maxPdfMb: 2, maxMediaMb: 5, maxImageCount: 4, newChatThresholdM: 4, projectBudgetUsd: 0 },
  lastGuardStats24h: null,
  todayInFlight: false,
  activeBgSeg: null,
  expandedTriggerKeys: new Set(),
  collapsedCards: readJsonStorage('chat_cost_hud_collapsed_v1', {}),
  cardOrder: (() => {
    const parsed = readJsonStorage('chat_cost_hud_card_order_v1', null);
    return {
      chat: Array.isArray(parsed?.chat) ? parsed.chat.filter((x) => typeof x === 'string') : [],
      today: Array.isArray(parsed?.today) ? parsed.today.filter((x) => typeof x === 'string') : [],
    };
  })(),
  isDraggingCard: false,
  visibleCats: (() => {
    const def = {};
    for (const c of TOKEN_CATS) def[c.key] = true;
    const parsed = readJsonStorage('chat_cost_hud_series_v3', null);
    if (parsed) {
      for (const c of TOKEN_CATS) {
        if (typeof parsed[c.key] === 'boolean') def[c.key] = parsed[c.key];
      }
    }
    return def;
  })(),
  onRefresh: () => {},
  onRenderChat: () => {},
  onRenderToday: () => {},
  onSwitchTab: () => {},
};

export function apiUrl(path, extra = {}) {
  const u = new URL(path, window.location.origin);
  if (TOKEN) u.searchParams.set('token', TOKEN);
  for (const [k, v] of Object.entries(extra)) {
    if (v) u.searchParams.set(k, v);
  }
  return u.toString();
}

export function persistServerPrefs(patch) {
  if (!patch || typeof patch !== 'object') return Promise.resolve();
  return fetch(apiUrl('/api/settings'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  }).catch(() => {});
}

export function isCardCollapsed(id) {
  return Boolean(ui.collapsedCards[id]);
}

export function resolveCardOrder(scope) {
  const defaults = DEFAULT_CARD_ORDER[scope] || [];
  const saved = Array.isArray(ui.cardOrder?.[scope]) ? ui.cardOrder[scope] : [];
  const validSet = new Set(defaults);
  const out = [];
  const seen = new Set();
  for (const id of saved) {
    if (validSet.has(id) && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  for (const id of defaults) {
    if (!seen.has(id)) out.push(id);
  }
  return out;
}

export function saveCardOrderFromDom(scope, domIds) {
  const defaults = DEFAULT_CARD_ORDER[scope];
  if (!defaults || !Array.isArray(domIds) || domIds.length < 2) return;
  const full = resolveCardOrder(scope);
  const visibleSet = new Set(domIds.filter((id) => defaults.includes(id)));
  const cleanDom = domIds.filter((id) => visibleSet.has(id));
  if (cleanDom.length < 2) return;
  let ptr = 0;
  const next = full.map((id) => (visibleSet.has(id) ? cleanDom[ptr++] : id));
  ui.cardOrder[scope] = next;
  try { localStorage.setItem('chat_cost_hud_card_order_v1', JSON.stringify(ui.cardOrder)); } catch {}
  persistServerPrefs({ cardOrder: ui.cardOrder });
}

export function resetCardOrder() {
  ui.cardOrder = { chat: [], today: [] };
  try { localStorage.setItem('chat_cost_hud_card_order_v1', JSON.stringify(ui.cardOrder)); } catch {}
  persistServerPrefs({ cardOrder: ui.cardOrder });
}

export function saveVisibleCats() {
  try { localStorage.setItem('chat_cost_hud_series_v3', JSON.stringify(ui.visibleCats)); } catch {}
}

export function getQuotaLimits(defaults) {
  const def5 = Number(defaults?.window5h || 150);
  const def7 = Number(defaults?.window7d || 1000);
  const defC5 = Number(defaults?.claudeWindow5h || 14);
  const defC7 = Number(defaults?.claudeWindow7d || 50);
  if (ui.memoryQuotaLimits && Number(ui.memoryQuotaLimits.window5h) > 0 && Number(ui.memoryQuotaLimits.window7d) > 0) {
    return {
      claudeWindow5h: defC5,
      claudeWindow7d: defC7,
      ...ui.memoryQuotaLimits,
    };
  }
  const p = readJsonStorage('chat_cost_hud_quota_limits_v1', null);
  if (p) {
    return {
      window5h: Number(p.window5h) > 0 ? Number(p.window5h) : def5,
      window7d: Number(p.window7d) > 0 ? Number(p.window7d) : def7,
      claudeWindow5h: Number(p.claudeWindow5h) > 0 ? Number(p.claudeWindow5h) : defC5,
      claudeWindow7d: Number(p.claudeWindow7d) > 0 ? Number(p.claudeWindow7d) : defC7,
    };
  }
  return { window5h: def5, window7d: def7, claudeWindow5h: defC5, claudeWindow7d: defC7 };
}

const THIRD_PARTY_VENDOR_RE =
  /\b(claude|anthropic|opus|sonnet|haiku|openai|gpt|codex|o1|o3|o4|grok|x-ai|deepseek|qwen|mistral|llama)\b/i;

export function getModelPool(name) {
  const s = String(name || '').toLowerCase();
  return THIRD_PARTY_VENDOR_RE.test(s) ? 'claude' : 'gemini';
}

export function getPoolCal() {
  if (ui.memoryPoolCal && Object.keys(ui.memoryPoolCal).length > 0) return ui.memoryPoolCal;
  return readJsonStorage('chat_cost_hud_pool_cal_v1', {});
}

export function savePoolCal(cal, quotaLimits = null) {
  ui.memoryPoolCal = cal;
  try { localStorage.setItem('chat_cost_hud_pool_cal_v1', JSON.stringify(cal)); } catch {}
  const patch = { poolCalibration: cal };
  if (quotaLimits && typeof quotaLimits === 'object') {
    ui.memoryQuotaLimits = quotaLimits;
    try { localStorage.setItem('chat_cost_hud_quota_limits_v1', JSON.stringify(quotaLimits)); } catch {}
    patch.quotaLimits = quotaLimits;
  }
  if (ui.lastTodayData?.limits) ui.lastTodayData.limits.pools = null;
  persistServerPrefs(patch).then(() => ui.onRefresh());
}

export function syncPoolCalFromToday(todayData) {
  if (todayData?.poolCalibration && Object.keys(todayData.poolCalibration).length > 0) {
    ui.memoryPoolCal = todayData.poolCalibration;
    try { localStorage.setItem('chat_cost_hud_pool_cal_v1', JSON.stringify(todayData.poolCalibration)); } catch {}
  }
}

export function fmtQuota(n) {
  if (!n) return '0';
  if (n < 0.1) return n.toFixed(2);
  if (n < 10) return n.toFixed(1);
  return String(Math.round(n));
}

export function limitBarColor(pct) {
  if (pct >= 85) return 'var(--red)';
  if (pct >= 60) return 'var(--yellow)';
  return 'var(--green)';
}

export function fmtTokens(n) {
  if (!n) return '0';
  if (n >= 1e6) return (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e4) return (n / 1e3).toFixed(1) + 'K';
  if (n >= 1e3) return (n / 1e3).toFixed(2) + 'K';
  return String(Math.round(n));
}

export function fmtMillionsNum(n) {
  const num = Math.max(0, Number(n) || 0);
  if (num === 0) return '0.00';
  const m = num / 1e6;
  if (m < 0.01) return m.toFixed(3);
  return m.toFixed(2);
}

export function fmtUsd(n) {
  if (!n) return '$0.00';
  if (n < 0.01) return '$' + n.toFixed(4);
  if (n < 0.1) return '$' + n.toFixed(3);
  return '$' + n.toFixed(2);
}

export function esc(s) {
  return String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function kpiClass(score) {
  if (score >= 78) return 'kpi-good';
  if (score >= 58) return 'kpi-mid';
  return 'kpi-bad';
}

export function getContextCap(data, stats) {
  const mult = Number(data?.modelTieredMult ?? stats?.modelTierMult ?? 1);
  const thr = Number(data?.modelThreshold || stats?.modelTierThreshold || 0);
  const hasTier = mult > 1 && thr > 0;
  const cap = hasTier ? thr : 150000;
  const yellowRatio = ui.earlyCompactMode === 'standard' ? 0.7 : 0.55;
  return { cap, yellow: Math.round(cap * yellowRatio), red: Math.round(cap * 0.95), yellowRatio, hasTier, mult: hasTier ? mult : 1 };
}

export function windowColor(win, capInfo) {
  const c = capInfo || { yellow: 105000, red: 142500 };
  if (win >= c.red) return 'var(--red)';
  if (win >= c.yellow) return 'var(--yellow)';
  return 'var(--green)';
}

export function shortModelLabel(label) {
  return String(label || 'Model')
    .replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, '')
    .replace(/^Claude\s+/i, '')
    .replace(/[()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function modelBandColor(shortLabel) {
  const s = shortLabel.toLowerCase();
  if (s.includes('carbon') || s.includes('flash') || s.includes('lite')) return '#38bdf8';
  if (s.includes('neon')) return '#8b5cf6';
  if (s.includes('hydrogen')) return '#6366f1';
  if (s.includes('sonnet')) return '#ec4899';
  if (s.includes('pro') || s.includes('opus') || s.includes('ultra') || s.includes('high')) return '#f59e0b';
  return '#64748b';
}
