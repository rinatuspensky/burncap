import { ui, apiUrl } from './state.js';
import { UI_I18N, tr, applyStaticI18n } from './i18n.js';
import { applyHostTheme } from './theme.js';

const GUARD_SELECT_IDS = Object.freeze({
  fileGuard: 'cfg-file-guard-mode',
  antiBloatGuard: 'cfg-anti-bloat-mode',
  thrashingGuard: 'cfg-thrashing-mode',
  contextGuard: 'cfg-context-guard-mode',
});

const VALID_GUARD_MODES = new Set(['block', 'warn', 'off']);

function normalizeMode(val, fallback = 'block') {
  return VALID_GUARD_MODES.has(val) ? val : fallback;
}

export function updateTextLimitHint() {
  const input = document.getElementById('cfg-max-text-kb');
  const hint = document.getElementById('cfg-text-hint');
  if (!input || !hint) return;
  const kb = Math.max(1, Number(input.value || 40) || 40);
  hint.textContent = tr('textHint', kb, Math.max(1, Math.round(kb * 0.3)));
}

export function renderGuardStats(stats) {
  const data = stats && typeof stats === 'object' ? stats : ui.lastGuardStats24h || {};
  ui.lastGuardStats24h = data;
  for (const guardId of Object.keys(GUARD_SELECT_IDS)) {
    const el = document.getElementById(`cfg-stat-${guardId}`);
    if (!el) continue;
    const item = data[guardId];
    const blockCount = Number(item?.block || 0);
    const warnCount = Number(item?.warn || 0);
    const parts = [];
    if (blockCount > 0) parts.push(tr('guardStatBlock', blockCount));
    if (warnCount > 0) parts.push(tr('guardStatWarn', warnCount));
    if (parts.length === 0) {
      el.textContent = '';
      el.classList.add('hidden');
      continue;
    }
    el.textContent = parts.join(' · ');
    el.title = tr('guardStatTip');
    el.classList.remove('hidden');
  }
}

export function fillSettingsForm(s) {
  if (!s) return;
  const defModes = ui.settingsDefaults?.guardModes || {};
  const modes = s.guardModes && typeof s.guardModes === 'object' ? s.guardModes : {};

  const fgEl = document.getElementById(GUARD_SELECT_IDS.fileGuard);
  if (fgEl) {
    const fallback = s.fileGuardEnabled === false ? 'off' : (defModes.fileGuard || 'block');
    fgEl.value = normalizeMode(modes.fileGuard, fallback);
  }
  const abEl = document.getElementById(GUARD_SELECT_IDS.antiBloatGuard);
  if (abEl) {
    const fallback = s.antiBloatGuardEnabled === false ? 'off' : (defModes.antiBloatGuard || 'block');
    abEl.value = normalizeMode(modes.antiBloatGuard, fallback);
  }
  const thEl = document.getElementById(GUARD_SELECT_IDS.thrashingGuard);
  if (thEl) {
    const fallback = s.thrashingGuardEnabled === false ? 'off' : (defModes.thrashingGuard || 'block');
    thEl.value = normalizeMode(modes.thrashingGuard, fallback);
  }
  const cgEl = document.getElementById(GUARD_SELECT_IDS.contextGuard);
  if (cgEl) {
    cgEl.value = normalizeMode(modes.contextGuard, defModes.contextGuard || 'block');
  }

  const msEl = document.getElementById('cfg-model-switch-guard');
  if (msEl) msEl.checked = Boolean(s.modelSwitchGuardEnabled ?? ui.settingsDefaults.modelSwitchGuardEnabled);
  const mdEl = document.getElementById('cfg-model-diet');
  if (mdEl) mdEl.checked = Boolean(s.enableModelDiet ?? ui.settingsDefaults.enableModelDiet ?? false);

  const ecEl = document.getElementById('cfg-early-compact-mode');
  const nextEc = s.earlyCompactMode === 'standard' ? 'standard' : 'strict';
  if (ecEl) ecEl.value = nextEc;
  if (nextEc !== ui.earlyCompactMode) {
    ui.earlyCompactMode = nextEc;
    try { localStorage.setItem('chat_cost_hud_early_compact_v1', ui.earlyCompactMode); } catch {}
  }
  const cwEl = document.getElementById('cfg-chat-warnings');
  if (cwEl) cwEl.checked = Boolean(s.chatWarningsEnabled ?? ui.settingsDefaults.chatWarningsEnabled);
  document.getElementById('cfg-max-text-kb').value = s.maxTextKb;
  updateTextLimitHint();
  document.getElementById('cfg-max-pdf-mb').value = s.maxPdfMb;
  document.getElementById('cfg-max-media-mb').value = s.maxMediaMb;
  document.getElementById('cfg-max-images').value = s.maxImageCount;
  const ncEl = document.getElementById('cfg-new-chat-m');
  if (ncEl) ncEl.value = s.newChatThresholdM ?? ui.settingsDefaults.newChatThresholdM;
  const pbEl = document.getElementById('cfg-project-budget');
  if (pbEl) pbEl.value = s.projectBudgetUsd ?? ui.settingsDefaults.projectBudgetUsd ?? 0;

  if (s.poolCalibration && Object.keys(s.poolCalibration).length > 0) {
    ui.memoryPoolCal = s.poolCalibration;
    try { localStorage.setItem('chat_cost_hud_pool_cal_v1', JSON.stringify(s.poolCalibration)); } catch {}
  }
  if (s.quotaLimits && Number(s.quotaLimits.window5h) > 0 && Number(s.quotaLimits.window7d) > 0) {
    ui.memoryQuotaLimits = s.quotaLimits;
    try { localStorage.setItem('chat_cost_hud_quota_limits_v1', JSON.stringify(s.quotaLimits)); } catch {}
  }
  if (s.hudThemeMode && s.hudThemeMode !== ui.themeMode) {
    ui.themeMode = s.hudThemeMode;
    try { localStorage.setItem('chat_cost_hud_theme_v1', ui.themeMode); } catch {}
    const sel = document.getElementById('cfg-theme-mode');
    if (sel) sel.value = ui.themeMode;
    applyHostTheme(ui.lastHostTheme);
  }
  if (s.heroUnitMode && s.heroUnitMode !== ui.heroUnitMode) {
    ui.heroUnitMode = s.heroUnitMode;
    try { localStorage.setItem('chat_cost_hud_hero_unit_v1', ui.heroUnitMode); } catch {}
  }
  if (s.uiMode && (s.uiMode === 'minimal' || s.uiMode === 'detailed') && s.uiMode !== ui.uiMode) {
    ui.uiMode = s.uiMode;
    try { localStorage.setItem('chat_cost_hud_ui_mode_v1', ui.uiMode); } catch {}
    const umSel = document.getElementById('cfg-ui-mode');
    if (umSel) umSel.value = ui.uiMode;
  }
  if (s.lang && UI_I18N[s.lang] && s.lang !== ui.currentLang) {
    ui.currentLang = s.lang;
    try { localStorage.setItem('chat_cost_hud_lang_v1', ui.currentLang); } catch {}
    applyStaticI18n();
    applyHostTheme(ui.lastHostTheme);
  }
  if (s.collapsedCards && Object.keys(s.collapsedCards).length > 0) {
    Object.assign(ui.collapsedCards, s.collapsedCards);
    try { localStorage.setItem('chat_cost_hud_collapsed_v1', JSON.stringify(ui.collapsedCards)); } catch {}
  }
  if (s.cardOrder && typeof s.cardOrder === 'object') {
    const hasChat = Array.isArray(s.cardOrder.chat) && s.cardOrder.chat.length > 0;
    const hasToday = Array.isArray(s.cardOrder.today) && s.cardOrder.today.length > 0;
    if (hasChat || hasToday) {
      if (hasChat) ui.cardOrder.chat = s.cardOrder.chat.filter((x) => typeof x === 'string');
      if (hasToday) ui.cardOrder.today = s.cardOrder.today.filter((x) => typeof x === 'string');
      try { localStorage.setItem('chat_cost_hud_card_order_v1', JSON.stringify(ui.cardOrder)); } catch {}
    }
  }
}

export async function loadSettings() {
  const st = document.getElementById('cfg-status');
  try {
    const res = await fetch(apiUrl('/api/settings'));
    const data = await res.json();
    if (data?.theme) applyHostTheme(data.theme);
    if (data?.defaults) ui.settingsDefaults = data.defaults;
    if (data?.settings) fillSettingsForm(data.settings);
    if (data?.guardStats24h) renderGuardStats(data.guardStats24h);
    const pm = document.getElementById('pricing-meta');
    if (pm && data?.pricingMeta) {
      const dt = data.pricingMeta.syncedAt
        ? new Date(data.pricingMeta.syncedAt).toLocaleString(tr('locale'), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
        : tr('pricingNever');
      pm.textContent = tr('pricingModelsCount', dt, data.pricingMeta.modelsCount || 0);
    }
    if (st) st.textContent = '';
  } catch {
    if (st) st.textContent = tr('loadErr');
  }
}

export async function syncPricingNow() {
  const btn = document.getElementById('btn-sync-pricing');
  const st = document.getElementById('pricing-sync-status');
  if (btn) btn.disabled = true;
  if (st) st.textContent = tr('pricingSyncing');
  try {
    const res = await fetch(apiUrl('/api/sync-pricing'), { method: 'POST' });
    const data = await res.json();
    if (data?.ok) {
      const tierNote = data.tieredUpdated ? tr('pricingTierNote', data.tieredUpdated) : '';
      if (st) st.textContent = tr('pricingSynced', data.updatedCount, tierNote, data.skippedCount);
      await loadSettings();
    } else if (st) {
      st.textContent = tr('pricingSyncErr', data?.error);
    }
  } catch {
    if (st) st.textContent = tr('pricingConnErr');
  } finally {
    if (btn) btn.disabled = false;
  }
}

export async function saveSettings(overrideObj) {
  const st = document.getElementById('cfg-status');
  const readMode = (id, fallback) => normalizeMode(document.getElementById(id)?.value, fallback);
  const payload = overrideObj || {
    guardModes: {
      fileGuard: readMode(GUARD_SELECT_IDS.fileGuard, 'block'),
      antiBloatGuard: readMode(GUARD_SELECT_IDS.antiBloatGuard, 'block'),
      thrashingGuard: readMode(GUARD_SELECT_IDS.thrashingGuard, 'block'),
      contextGuard: readMode(GUARD_SELECT_IDS.contextGuard, 'block'),
    },
    modelSwitchGuardEnabled: document.getElementById('cfg-model-switch-guard')?.checked ?? ui.settingsDefaults.modelSwitchGuardEnabled,
    enableModelDiet: Boolean(document.getElementById('cfg-model-diet')?.checked),
    earlyCompactMode: document.getElementById('cfg-early-compact-mode')?.value === 'standard' ? 'standard' : 'strict',
    chatWarningsEnabled: document.getElementById('cfg-chat-warnings')?.checked ?? ui.settingsDefaults.chatWarningsEnabled,
    maxTextKb: Number(document.getElementById('cfg-max-text-kb').value),
    maxPdfMb: Number(document.getElementById('cfg-max-pdf-mb').value),
    maxMediaMb: Number(document.getElementById('cfg-max-media-mb').value),
    maxImageCount: Number(document.getElementById('cfg-max-images').value),
    newChatThresholdM: Number(document.getElementById('cfg-new-chat-m')?.value ?? ui.settingsDefaults.newChatThresholdM),
    projectBudgetUsd: Number(document.getElementById('cfg-project-budget')?.value ?? ui.settingsDefaults.projectBudgetUsd ?? 0),
  };
  try {
    const res = await fetch(apiUrl('/api/settings'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (data?.ok && data?.settings) {
      fillSettingsForm(data.settings);
      if (st) st.textContent = tr('savedOk');
      setTimeout(() => { if (st && st.textContent === tr('savedOk')) st.textContent = ''; }, 2500);
    } else if (st) {
      st.textContent = tr('saveErr');
    }
  } catch {
    if (st) st.textContent = tr('netErr');
  }
}
