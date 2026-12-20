import { RU_DICT } from './i18n-ru.js';
import { EN_DICT } from './i18n-en.js';
import { ES_DICT } from './i18n-es.js';
import { ui, esc, isCardCollapsed, fmtTokens } from './state.js';

export const UI_I18N = {
  ru: RU_DICT,
  en: EN_DICT,
  es: typeof ES_DICT !== 'undefined' ? ES_DICT : EN_DICT,
};

export function tr(key, ...args) {
  const d = UI_I18N[ui.currentLang] || UI_I18N.ru;
  const v = d[key] !== undefined ? d[key] : UI_I18N.ru[key];
  return typeof v === 'function' ? v(...args) : (v ?? key);
}

export function catLabel(c) {
  return tr(c.i18n);
}

export function dragHandleHtml(id) {
  const tip = esc(tr('dragCardTip'));
  return `<button type="button" class="drag-handle" data-drag-handle="${esc(id)}" title="${tip}" aria-label="${tip}"><svg width="8" height="12" viewBox="0 0 8 12" aria-hidden="true"><circle cx="2.2" cy="2.2" r="1.1"/><circle cx="5.8" cy="2.2" r="1.1"/><circle cx="2.2" cy="6" r="1.1"/><circle cx="5.8" cy="6" r="1.1"/><circle cx="2.2" cy="9.8" r="1.1"/><circle cx="5.8" cy="9.8" r="1.1"/></svg></button>`;
}

export function collapseBtnHtml(id) {
  const c = isCardCollapsed(id);
  return `<span class="card-head-actions"><button type="button" class="collapse-btn" data-collapse="${esc(id)}" title="${esc(c ? tr('expandBlock') : tr('collapseBlock'))}">${c ? '▸' : '▾'}</button>${dragHandleHtml(id)}</span>`;
}

export function fmtTime(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString(tr('locale'), { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function fmtTimeSec(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString(tr('locale'), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return '';
  }
}

export function buildTip(s, capInfo, sessionReset) {
  const c = capInfo || { cap: 150000, yellow: 105000, red: 142500 };
  const sr = sessionReset || s?.sessionReset;
  if (sr?.shouldStartNewChat) {
    const proc = fmtTokens(sr.totalProcessed || s.totalProcessed || s.grandTotalTokens || 0);
    const thrM = sr.thresholdM || 4;
    const compacts = sr.compactCount ?? s.compactCount ?? 0;
    if (s.currentWindow >= c.red) {
      return { cls: 'crit', text: tr('tipNewChatUrgent', proc, thrM, compacts) };
    }
    return { cls: 'warn', text: tr('tipNewChat', proc, thrM, compacts) };
  }
  if (s.currentWindow >= c.red) return { cls: 'crit', text: tr('tipRed', fmtTokens(c.cap)) };
  if (s.currentWindow >= c.yellow) return { cls: 'warn', text: tr('tipYellow', fmtTokens(c.yellow)) };
  if (s.flagshipRoutineSteps >= 4) return { cls: 'warn', text: tr('tipFlagship') };
  if (s.truncatedToolOutputs >= 2 || s.largeSpikeSteps >= 1) return { cls: 'warn', text: tr('tipBloat') };
  return { cls: 'good', text: tr('tipGood') };
}

export function applyStaticI18n() {
  document.documentElement.lang = ui.currentLang;
  const setText = (id, key) => { const el = document.getElementById(id); if (el) el.textContent = tr(key); };
  setText('tab-chat', 'tabChat');
  setText('tab-today', 'tabToday');
  const setTab = document.getElementById('tab-settings');
  if (setTab) setTab.title = tr('tabSettingsTitle');
  setText('cfg-display-title', 'displayTitle');
  setText('cfg-uimode-label', 'uiModeLabel');
  setText('cfg-uimode-hint', 'uiModeHint');
  setText('cfg-layout-label', 'layoutModeLabel');
  setText('cfg-layout-hint', 'layoutModeHint');
  setText('cfg-lang-label', 'langLabel');
  setText('cfg-lang-hint', 'langHint');
  setText('cfg-theme-label', 'themeLabel');
  setText('cfg-fontsize-label', 'fontSizeLabel');
  setText('cfg-fontsize-hint', 'fontSizeHint');
  setText('cfg-order-label', 'cardOrderLabel');
  setText('cfg-order-hint', 'cardOrderHint');
  setText('btn-reset-card-order', 'btnResetOrder');
  const umSel = document.getElementById('cfg-ui-mode');
  if (umSel && umSel.options.length >= 2) {
    umSel.options[0].textContent = tr('uiModeMinimal');
    umSel.options[1].textContent = tr('uiModeDetailed');
    umSel.value = ui.uiMode;
  }
  const lmSel = document.getElementById('cfg-layout-mode');
  if (lmSel && lmSel.options.length >= 2) {
    lmSel.options[0].textContent = tr('layout1Col');
    lmSel.options[1].textContent = tr('layoutBento');
    lmSel.value = ui.layoutMode;
  }
  const fsSel = document.getElementById('cfg-font-size');
  if (fsSel && fsSel.options.length >= 6) {
    fsSel.options[0].textContent = tr('fontSizeAuto');
    fsSel.options[1].textContent = tr('fontSize12');
    fsSel.options[2].textContent = tr('fontSize14');
    fsSel.options[3].textContent = tr('fontSize16');
    fsSel.options[4].textContent = tr('fontSize18');
    fsSel.options[5].textContent = tr('fontSize20');
    fsSel.value = ui.fontSizeMode;
  }
  const lSel = document.getElementById('cfg-lang');
  if (lSel) lSel.value = ui.currentLang;
  const thSel = document.getElementById('cfg-theme-mode');
  if (thSel && thSel.options.length > 0) thSel.options[0].textContent = tr('themeAutoOpt');
  setText('cfg-guard-title', 'guardTitle');
  setText('cfg-guard-desc', 'guardDesc');
  setText('cfg-guard-enable-lbl', 'guardEnableLbl');
  setText('cfg-guard-enable-hint', 'guardEnableHint');
  setText('cfg-antibloat-lbl', 'antiBloatLbl');
  setText('cfg-antibloat-hint', 'antiBloatHint');
  setText('cfg-thrashing-lbl', 'thrashingLbl');
  setText('cfg-thrashing-hint', 'thrashingHint');
  setText('cfg-context-guard-lbl', 'contextGuardLbl');
  setText('cfg-context-guard-hint', 'contextGuardHint');
  for (const selId of ['cfg-file-guard-mode', 'cfg-anti-bloat-mode', 'cfg-thrashing-mode', 'cfg-context-guard-mode']) {
    const gSel = document.getElementById(selId);
    if (!gSel) continue;
    gSel.title = tr('guardModeSelectTip');
    if (gSel.options.length >= 3) {
      gSel.options[0].textContent = tr('guardModeBlock');
      gSel.options[1].textContent = tr('guardModeWarn');
      gSel.options[2].textContent = tr('guardModeOff');
    }
  }
  setText('cfg-text-lbl', 'textLbl');
  const kbEl = document.getElementById('cfg-max-text-kb');
  const kbVal = Math.max(1, Number(kbEl?.value || 40) || 40);
  const textHintEl = document.getElementById('cfg-text-hint');
  if (textHintEl) textHintEl.textContent = tr('textHint', kbVal, Math.max(1, Math.round(kbVal * 0.3)));
  setText('cfg-pdf-lbl', 'pdfLbl');
  setText('cfg-pdf-hint', 'pdfHint');
  setText('cfg-media-lbl', 'mediaLbl');
  setText('cfg-media-hint', 'mediaHint');
  setText('cfg-img-lbl', 'imgLbl');
  setText('cfg-img-hint', 'imgHint');
  setText('cfg-newchat-lbl', 'newChatLbl');
  setText('cfg-newchat-hint', 'newChatHint');
  setText('cfg-proj-budget-lbl', 'projBudgetLbl');
  setText('cfg-proj-budget-hint', 'projBudgetHint');
  setText('cfg-early-compact-lbl', 'earlyCompactLbl');
  setText('cfg-early-compact-hint', 'earlyCompactHint');
  const ecSel = document.getElementById('cfg-early-compact-mode');
  if (ecSel && ecSel.options.length >= 2) {
    ecSel.options[0].textContent = tr('earlyCompactStrictOpt');
    ecSel.options[1].textContent = tr('earlyCompactStandardOpt');
    ecSel.value = ui.earlyCompactMode;
  }
  setText('cfg-model-switch-lbl', 'modelSwitchLbl');
  setText('cfg-model-switch-hint', 'modelSwitchHint');
  setText('cfg-model-diet-lbl', 'modelDietLbl');
  setText('cfg-model-diet-hint', 'modelDietHint');
  const mdEl = document.getElementById('cfg-model-diet');
  if (mdEl) mdEl.title = tr('modelDietTip');
  setText('cfg-chat-warnings-lbl', 'chatWarningsLbl');
  setText('cfg-chat-warnings-hint', 'chatWarningsHint');
  setText('cfg-save', 'btnSave');
  setText('cfg-reset', 'btnReset');
  setText('cfg-pricing-title', 'pricingTitle');
  setText('cfg-pricing-desc', 'pricingDesc');
  setText('cfg-pricing-last-lbl', 'pricingLastLbl');
  setText('btn-sync-pricing', 'btnSyncPricing');
  setText('cfg-ai-ignore-title', 'aiIgnTitle');
  setText('cfg-ai-ignore-desc', 'aiIgnDesc');
  setText('btn-ai-ignore-scan', 'aiIgnScanBtn');
  const aiRoot = document.getElementById('ai-ignore-root');
  if (aiRoot) aiRoot.placeholder = tr('aiIgnRootPlaceholder');
  setText('cfg-feedback-title', 'feedbackTitle');
  setText('cfg-feedback-desc', 'feedbackDesc');
  setText('btn-feedback-bug', 'feedbackBugBtn');
  setText('btn-feedback-idea', 'feedbackIdeaBtn');
}
