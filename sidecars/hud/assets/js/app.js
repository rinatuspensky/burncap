import { ui, apiUrl, persistServerPrefs, syncPoolCalFromToday, saveCardOrderFromDom, resetCardOrder } from './state.js';
import { UI_I18N, tr, applyStaticI18n } from './i18n.js';
import { applyHostTheme } from './theme.js';
import { showBgHoverTip, hideBgHoverTip } from './chart-helpers.js';
import { copyCompactCommand } from './chat-widgets.js';
import { renderChat } from './render-chat.js';
import { renderToday } from './render-today.js';
import { initAiIgnorePanel, loadAiIgnoreScan, renderAiIgnoreScan } from './ai-ignore-panel.js';
import {
  updateTextLimitHint,
  renderGuardStats,
  loadSettings,
  saveSettings,
  syncPricingNow,
} from './settings-panel.js';

export function switchTab(tab) {
  ui.activeTab = tab;
  document.getElementById('tab-chat').classList.toggle('active', tab === 'chat');
  document.getElementById('tab-today').classList.toggle('active', tab === 'today');
  document.getElementById('tab-settings').classList.toggle('active', tab === 'settings');
  document.getElementById('view-chat').classList.toggle('hidden', tab !== 'chat');
  document.getElementById('view-today').classList.toggle('hidden', tab !== 'today');
  document.getElementById('view-settings').classList.toggle('hidden', tab !== 'settings');
}

export async function refresh() {
  try {
    if (ui.activeTab === 'settings') return;
    if (ui.activeTab === 'chat') {
      if (!ui.todayInFlight) {
        ui.todayInFlight = true;
        fetch(apiUrl('/api/today'))
          .then((r) => r.json())
          .then((todayData) => {
            if (todayData && !todayData.error) {
              ui.lastTodayData = todayData;
              syncPoolCalFromToday(todayData);
              if (ui.activeTab === 'chat' && ui.lastChatData && !ui.showLimitCfg && !ui.isDraggingCard) renderChat(ui.lastChatData);
            }
          })
          .catch(() => {})
          .finally(() => { ui.todayInFlight = false; });
      }
      const chatRes = await fetch(apiUrl('/api/chat', { convId: ui.selectedConv }));
      const data = await chatRes.json();
      if (data?.theme) applyHostTheme(data.theme);
      if (ui.showLimitCfg || ui.isDraggingCard) ui.lastChatData = data;
      else renderChat(data);
    } else {
      const res = await fetch(apiUrl('/api/today', { period: ui.todayPeriod }));
      const data = await res.json();
      if (data?.theme) applyHostTheme(data.theme);
      syncPoolCalFromToday(data);
      if (ui.showLimitCfg || ui.isDraggingCard) ui.lastTodayData = data;
      else renderToday(data);
    }
  } catch {
    // Keep last rendered state on transient local poll failure
  }
}

ui.onRefresh = refresh;
ui.onRenderChat = renderChat;
ui.onRenderToday = renderToday;
ui.onSwitchTab = switchTab;

document.getElementById('tab-chat').addEventListener('click', () => { switchTab('chat'); refresh(); });
document.getElementById('tab-today').addEventListener('click', () => { switchTab('today'); refresh(); });
document.getElementById('tab-settings').addEventListener('click', () => { switchTab('settings'); loadSettings(); loadAiIgnoreScan(); });

const uiModeSelectEl = document.getElementById('cfg-ui-mode');
if (uiModeSelectEl) {
  uiModeSelectEl.value = ui.uiMode;
  uiModeSelectEl.addEventListener('change', () => {
    ui.uiMode = uiModeSelectEl.value === 'detailed' ? 'detailed' : 'minimal';
    try { localStorage.setItem('chat_cost_hud_ui_mode_v1', ui.uiMode); } catch {}
    persistServerPrefs({ uiMode: ui.uiMode });
    if (ui.lastChatData) renderChat(ui.lastChatData);
    if (ui.lastTodayData) renderToday(ui.lastTodayData);
  });
}

const layoutSelectEl = document.getElementById('cfg-layout-mode');
if (layoutSelectEl) {
  layoutSelectEl.value = ui.layoutMode;
  layoutSelectEl.addEventListener('change', () => {
    ui.layoutMode = layoutSelectEl.value === 'bento' ? 'bento' : '1col';
    try { localStorage.setItem('chat_cost_hud_layout_v1', ui.layoutMode); } catch {}
    if (ui.lastChatData) renderChat(ui.lastChatData);
    if (ui.lastTodayData) renderToday(ui.lastTodayData);
  });
}

const langSelectEl = document.getElementById('cfg-lang');
if (langSelectEl) {
  langSelectEl.value = ui.currentLang;
  langSelectEl.addEventListener('change', () => {
    ui.currentLang = UI_I18N[langSelectEl.value] ? langSelectEl.value : 'ru';
    try { localStorage.setItem('chat_cost_hud_lang_v1', ui.currentLang); } catch {}
    persistServerPrefs({ lang: ui.currentLang });
    applyStaticI18n();
    renderGuardStats();
    applyHostTheme(ui.lastHostTheme);
    renderAiIgnoreScan();
    if (ui.lastChatData) renderChat(ui.lastChatData);
    if (ui.lastTodayData) renderToday(ui.lastTodayData);
  });
}

const themeSelectEl = document.getElementById('cfg-theme-mode');
if (themeSelectEl) {
  themeSelectEl.value = ui.themeMode;
  themeSelectEl.addEventListener('change', () => {
    ui.themeMode = themeSelectEl.value || 'auto';
    try { localStorage.setItem('chat_cost_hud_theme_v1', ui.themeMode); } catch {}
    persistServerPrefs({ hudThemeMode: ui.themeMode });
    applyHostTheme(ui.lastHostTheme);
  });
}

const fontSizeSelectEl = document.getElementById('cfg-font-size');
if (fontSizeSelectEl) {
  fontSizeSelectEl.value = ui.fontSizeMode;
  fontSizeSelectEl.addEventListener('change', () => {
    ui.fontSizeMode = fontSizeSelectEl.value || 'auto';
    try { localStorage.setItem('chat_cost_hud_font_size_v1', ui.fontSizeMode); } catch {}
    applyHostTheme(ui.lastHostTheme);
  });
}

const resetOrderBtnEl = document.getElementById('btn-reset-card-order');
if (resetOrderBtnEl) {
  resetOrderBtnEl.addEventListener('click', () => {
    resetCardOrder();
    if (ui.lastChatData) renderChat(ui.lastChatData);
    if (ui.lastTodayData) renderToday(ui.lastTodayData);
    const prev = resetOrderBtnEl.textContent;
    resetOrderBtnEl.textContent = tr('orderResetDone');
    setTimeout(() => { resetOrderBtnEl.textContent = tr('btnResetOrder') || prev; }, 1800);
  });
}

document.getElementById('cfg-save').addEventListener('click', () => saveSettings(null));
document.getElementById('cfg-reset').addEventListener('click', () => saveSettings({
  guardModes: {
    fileGuard: ui.settingsDefaults.guardModes?.fileGuard || 'block',
    antiBloatGuard: ui.settingsDefaults.guardModes?.antiBloatGuard || 'block',
    thrashingGuard: ui.settingsDefaults.guardModes?.thrashingGuard || 'block',
    contextGuard: ui.settingsDefaults.guardModes?.contextGuard || 'block',
  },
  modelSwitchGuardEnabled: ui.settingsDefaults.modelSwitchGuardEnabled ?? true,
  enableModelDiet: false,
  chatWarningsEnabled: ui.settingsDefaults.chatWarningsEnabled,
  maxTextKb: ui.settingsDefaults.maxTextKb,
  maxPdfMb: ui.settingsDefaults.maxPdfMb,
  maxMediaMb: ui.settingsDefaults.maxMediaMb,
  maxImageCount: ui.settingsDefaults.maxImageCount,
  newChatThresholdM: ui.settingsDefaults.newChatThresholdM,
  projectBudgetUsd: ui.settingsDefaults.projectBudgetUsd ?? 0,
}));
document.getElementById('btn-sync-pricing').addEventListener('click', syncPricingNow);
const maxTextKbEl = document.getElementById('cfg-max-text-kb');
if (maxTextKbEl) {
  maxTextKbEl.addEventListener('input', updateTextLimitHint);
  maxTextKbEl.addEventListener('change', updateTextLimitHint);
}
updateTextLimitHint();
initAiIgnorePanel();
document.getElementById('conv-select').addEventListener('change', (e) => {
  ui.selectedConv = e.target.value;
  refresh();
});

document.addEventListener('click', (e) => {
  const compactBtn = e.target?.closest?.('[data-action="compact-cta"]');
  if (compactBtn) {
    copyCompactCommand(compactBtn);
    return;
  }
  const collapseBtn = e.target?.closest?.('[data-collapse]');
  if (collapseBtn) {
    const id = collapseBtn.getAttribute('data-collapse');
    const card = collapseBtn.closest('.card');
    if (!id || !card) return;
    const next = !card.classList.contains('is-collapsed');
    card.classList.toggle('is-collapsed', next);
    ui.collapsedCards[id] = next;
    collapseBtn.textContent = next ? '▸' : '▾';
    collapseBtn.title = next ? tr('expandBlock') : tr('collapseBlock');
    try { localStorage.setItem('chat_cost_hud_collapsed_v1', JSON.stringify(ui.collapsedCards)); } catch {}
    persistServerPrefs({ collapsedCards: ui.collapsedCards });
    return;
  }
  const exItem = e.target?.closest?.('.trig-ex-item[data-conv]');
  if (exItem) {
    ui.selectedConv = exItem.getAttribute('data-conv');
    switchTab('chat');
    refresh();
    return;
  }
  const trigRow = e.target?.closest?.('.trig-row[data-trig-key]');
  if (trigRow) {
    const key = trigRow.getAttribute('data-trig-key');
    if (ui.expandedTriggerKeys.has(key)) ui.expandedTriggerKeys.delete(key);
    else ui.expandedTriggerKeys.add(key);
    if (ui.activeTab === 'today' && ui.lastTodayData) renderToday(ui.lastTodayData);
    else if (ui.activeTab === 'chat' && ui.lastChatData) renderChat(ui.lastChatData);
  }
});

let activeDrag = null;

function animateSiblingFlip(el, prevTop) {
  const deltaY = prevTop - el.getBoundingClientRect().top;
  if (Math.abs(deltaY) < 1) return;
  el.style.transition = 'none';
  el.style.transform = `translateY(${deltaY}px)`;
  requestAnimationFrame(() => {
    el.style.transition = 'transform 160ms cubic-bezier(0.2, 0, 0, 1)';
    el.style.transform = '';
    const cleanup = () => {
      el.style.transition = '';
      el.removeEventListener('transitionend', cleanup);
    };
    el.addEventListener('transitionend', cleanup);
  });
}

function finishCardDrag() {
  if (!activeDrag) return;
  const { handle, pointerId, card, container, scope, changed } = activeDrag;
  activeDrag = null;
  ui.isDraggingCard = false;
  card.classList.remove('is-dragging');
  document.body.classList.remove('is-reordering-cards');
  try {
    if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
  } catch {}
  if (changed) {
    const domIds = [...container.querySelectorAll(':scope > [data-card-id]')]
      .map((el) => el.getAttribute('data-card-id'))
      .filter(Boolean);
    saveCardOrderFromDom(scope, domIds);
  }
}

document.addEventListener('pointerdown', (e) => {
  const handle = e.target?.closest?.('[data-drag-handle]');
  if (!handle) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const card = handle.closest('[data-card-id]');
  const container = card?.parentElement;
  const scope = container?.id === 'today-body' ? 'today' : (container?.id === 'chat-body' ? 'chat' : '');
  if (!card || !container || !scope) return;
  const cards = [...container.querySelectorAll(':scope > [data-card-id]')];
  if (cards.length < 2) return;

  e.preventDefault();
  e.stopPropagation();
  ui.isDraggingCard = true;
  card.classList.add('is-dragging');
  document.body.classList.add('is-reordering-cards');
  try { handle.setPointerCapture(e.pointerId); } catch {}
  activeDrag = { handle, pointerId: e.pointerId, card, container, scope, changed: false };
});

document.addEventListener('pointermove', (e) => {
  if (!activeDrag || e.pointerId !== activeDrag.pointerId) return;
  const { card, container } = activeDrag;
  const cards = [...container.querySelectorAll(':scope > [data-card-id]')];
  const idx = cards.indexOf(card);
  if (idx < 0) return;

  if (idx > 0) {
    const prevEl = cards[idx - 1];
    const prevRect = prevEl.getBoundingClientRect();
    if (e.clientY < prevRect.top + prevRect.height / 2) {
      container.insertBefore(card, prevEl);
      animateSiblingFlip(prevEl, prevRect.top);
      activeDrag.changed = true;
      return;
    }
  }
  if (idx < cards.length - 1) {
    const nextEl = cards[idx + 1];
    const nextRect = nextEl.getBoundingClientRect();
    if (e.clientY > nextRect.top + nextRect.height / 2) {
      container.insertBefore(nextEl, card);
      animateSiblingFlip(nextEl, nextRect.top);
      activeDrag.changed = true;
    }
  }
});

document.addEventListener('pointerup', (e) => {
  if (activeDrag && e.pointerId === activeDrag.pointerId) finishCardDrag();
});
document.addEventListener('pointercancel', (e) => {
  if (activeDrag && e.pointerId === activeDrag.pointerId) finishCardDrag();
});

document.addEventListener('pointerover', (e) => {
  const seg = e.target?.closest?.('.bg-seg[data-bg-idx]');
  if (seg) showBgHoverTip(seg);
});
document.addEventListener('pointerout', (e) => {
  if (!ui.activeBgSeg) return;
  if (!e.relatedTarget?.closest?.('.bg-seg[data-bg-idx]')) hideBgHoverTip();
});
document.addEventListener('focusin', (e) => {
  const seg = e.target?.closest?.('.bg-seg[data-bg-idx]');
  if (seg) showBgHoverTip(seg);
});
document.addEventListener('focusout', (e) => {
  if (ui.activeBgSeg && !e.relatedTarget?.closest?.('.bg-seg[data-bg-idx]')) hideBgHoverTip();
});

applyStaticI18n();
applyHostTheme(null);
loadSettings().then(() => {
  if (ui.activeTab === 'chat' && ui.lastChatData && !ui.showLimitCfg) renderChat(ui.lastChatData);
  else if (ui.activeTab === 'today' && ui.lastTodayData && !ui.showLimitCfg) renderToday(ui.lastTodayData);
});
refresh();
setInterval(refresh, 3000);
