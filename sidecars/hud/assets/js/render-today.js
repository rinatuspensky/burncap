import { ui, getQuotaLimits, persistServerPrefs, fmtTokens, fmtUsd, esc, isCardCollapsed } from './state.js';
import { tr, collapseBtnHtml } from './i18n.js';
import { buildTriggerCard } from './chat-widgets.js';
import {
  wasteBadgeClass,
  buildWasteBadgeHtml,
  buildOutcomeStripHtml,
  buildOutcomeDetailCardHtml,
  buildChatSublineHtml,
} from './outcome-widgets.js';

export function renderToday(d) {
  ui.lastTodayData = d;
  const isDetailed = ui.uiMode === 'detailed';
  const root = document.getElementById('today-body');
  if (!d) {
    root.className = 'card muted';
    root.innerHTML = esc(tr('noPeriodData'));
    return;
  }

  const has7d = Boolean(d.period7d && typeof d.period7d === 'object');
  const is7d = ui.todayPeriod === '7d' && has7d;
  const active = is7d ? d.period7d : d;

  let rows = '';
  for (const c of (active.topChats || [])) {
    const hasOut = Boolean(c.outcomeSummary && typeof c.outcomeSummary === 'object');
    const wPct = hasOut ? Math.max(0, Math.round(Number(c.outcomeSummary.wastePct) || 0)) : null;
    const wasteCell = wPct !== null
      ? `<span class="waste-pill ${wasteBadgeClass(wPct)}">${wPct}%</span>`
      : '<span class="muted">—</span>';
    rows += `
      <tr class="clickable-row" data-conv="${esc(c.id)}">
        <td><strong>${esc(c.shortId)}</strong><div class="muted" style="font-size:10.5px">${esc(c.title)}</div>${buildChatSublineHtml(c.outcomeSummary)}</td>
        <td class="num">${fmtTokens(c.maxWindow)}</td>
        <td class="num">${wasteCell}</td>
        <td class="num"><strong>${fmtUsd(c.cost)}</strong></td>
      </tr>`;
  }

  const dayLim = getQuotaLimits(d?.quotaLimits);
  const w7q = d?.limits?.window7d?.totalQuota || 0;
  const w7c = d?.limits?.window7d?.totalCost || 0;
  const dayQPerUsd = w7c > 0 && w7q > 0 ? w7q / w7c : 2.5;
  const fmtDayVal = (usd) => {
    if (ui.heroUnitMode === 'quota') {
      const q = usd * dayQPerUsd;
      const p5 = dayLim.window5h > 0 ? (q / dayLim.window5h) * 100 : 0;
      const p7 = dayLim.window7d > 0 ? (q / dayLim.window7d) * 100 : 0;
      return `${p5.toFixed(1)}% / ${p7.toFixed(1)}%`;
    }
    return fmtUsd(usd);
  };

  const daySavLines = [];
  if ((active.totalCompactCount || 0) > 0) daySavLines.push(tr('savCompact', active.totalCompactCount, fmtDayVal(active.totalCompactSavings || 0)));
  if ((active.totalRoutingSavings || 0) >= 0.01) daySavLines.push(tr('savRouting', fmtDayVal(active.totalRoutingSavings)));
  if ((active.totalHookBlocks || 0) > 0) daySavLines.push(tr('savStops', active.totalHookBlocks));
  const daySavTip = daySavLines.join('\n') || tr('savTipPeriod');
  const daySave = (active.totalSavings || 0) >= 0.02
    ? `<span class="save-pill" title="${esc(daySavTip)}">${esc(tr('savedBadge', fmtDayVal(active.totalSavings)))}</span>`
    : '';
  const daySavParts = [];
  if (isDetailed) {
    if ((active.totalCompactCount || 0) > 0 && (active.totalCompactSavings || 0) >= 0.01) {
      daySavParts.push(`<span>✂ <strong>/compact (${active.totalCompactCount}×):</strong> −${fmtDayVal(active.totalCompactSavings)}</span>`);
    }
    if ((active.totalRoutingSavings || 0) >= 0.01) {
      daySavParts.push(`<span>⚡ <strong>${esc(tr('savModelsShort'))}:</strong> −${fmtDayVal(active.totalRoutingSavings)}</span>`);
    }
    if ((active.totalHookBlocks || 0) > 0) {
      daySavParts.push(`<span>🛑 <strong>${esc(tr('savStopsShort'))}:</strong> ${active.totalHookBlocks}</span>`);
    }
  }
  const daySavBreakdownHtml = daySavParts.length > 0
    ? `<div style="display:flex;flex-wrap:wrap;gap:6px 12px;font-size:11px;color:var(--muted);margin:-2px 0 10px 0">${daySavParts.join('')}</div>`
    : '';

  const todayChatsCard = (active.count || 0) > 0 ? `
    <div class="card${isCardCollapsed('top_chats') ? ' is-collapsed' : ''}" data-card-id="top_chats">
      <div class="card-head" style="margin-bottom:6px">
        <div class="card-title">${esc(tr(is7d ? 'topChatsTitle7d' : 'topChatsTitle'))} <span class="title-pill">${esc(tr('topChatsPill'))}</span></div>
        ${collapseBtnHtml('top_chats')}
      </div>
      <div class="card-body">
        <table>
          <thead>
            <tr>
              <th>${esc(tr('thChat'))}</th><th class="num">${esc(tr('thPeakWin'))}</th><th class="num">${esc(tr('thWaste'))}</th><th class="num">$</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>` : '';

  const dayQuota = (active.totalCost || 0) * dayQPerUsd;
  const dayPct5 = dayLim.window5h > 0 ? (dayQuota / dayLim.window5h) * 100 : 0;
  const dayPct7 = dayLim.window7d > 0 ? (dayQuota / dayLim.window7d) * 100 : 0;
  const periodLabel = is7d ? tr('period7dLabel') : d.date;
  const dayHeroMainHtml = ui.heroUnitMode === 'quota'
    ? `<span class="cost-val" style="font-size:21px">${dayPct5.toFixed(1)}% <span class="muted" style="font-size:14px">/ ${dayPct7.toFixed(1)}%</span></span>
       <span class="cost-sub">${esc(tr('ofQuotaDate', periodLabel))} ⇄</span>`
    : `<span class="cost-val">${fmtUsd(active.totalCost || 0)}</span>
       <span class="cost-sub">${esc(tr('forDate', periodLabel))} ⇄</span>`;

  root.className = '';
  root.innerHTML = `
    <div class="hero">
      <div class="hero-top">
        <div class="cost-group">
          <span id="today-cost-toggle" style="display:inline-flex;align-items:baseline;gap:6px;cursor:pointer" title="${esc(tr('toggleUnitTip'))}">
            ${dayHeroMainHtml}
          </span>
          ${daySave}
        </div>
        <div class="hero-top-actions">
          <div class="seg today-period-seg">
            <button type="button" class="seg-btn${!is7d ? ' active' : ''}" data-period="today">${esc(tr('periodToday'))}</button>
            <button type="button" class="seg-btn${is7d ? ' active' : ''}" data-period="7d"${has7d ? '' : ' disabled'}>${esc(tr('period7d'))}</button>
          </div>
          ${buildWasteBadgeHtml(active.outcome, fmtDayVal)}
        </div>
      </div>
      ${daySavBreakdownHtml}
      <div class="kpi-grid cols-3">
        <div class="kpi-cell"><div class="kpi-cell-lbl">${esc(tr('todaySessions'))}</div><div class="kpi-cell-val">${active.count || 0}</div></div>
        <div class="kpi-cell"><div class="kpi-cell-lbl">${esc(tr('todaySteps'))}</div><div class="kpi-cell-val">${active.totalSteps || 0}</div></div>
        <div class="kpi-cell"><div class="kpi-cell-lbl">${esc(tr('todayTokens'))}</div><div class="kpi-cell-val">${fmtTokens(active.totalTokens || 0)}</div></div>
      </div>
      ${buildOutcomeStripHtml(active.outcome, fmtDayVal)}
    </div>
    ${isDetailed ? buildOutcomeDetailCardHtml(active.outcome, fmtDayVal, 'today_outcome') : ''}
    ${todayChatsCard}
    ${isDetailed ? buildTriggerCard(d.triggerBreakdown, 'today_triggers', 'triggersDayTitle') : ''}
  `;

  root.querySelectorAll('[data-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = btn.getAttribute('data-period');
      if ((p !== 'today' && p !== '7d') || p === ui.todayPeriod) return;
      ui.todayPeriod = p;
      if (ui.lastTodayData) renderToday(ui.lastTodayData);
    });
  });

  root.querySelectorAll('tr[data-conv]').forEach((row) => {
    row.addEventListener('click', () => {
      ui.selectedConv = row.getAttribute('data-conv');
      ui.onSwitchTab('chat');
      ui.onRefresh();
    });
  });

  const todayToggle = document.getElementById('today-cost-toggle');
  if (todayToggle) {
    todayToggle.addEventListener('click', () => {
      ui.heroUnitMode = ui.heroUnitMode === 'usd' ? 'quota' : 'usd';
      try { localStorage.setItem('chat_cost_hud_hero_unit_v1', ui.heroUnitMode); } catch {}
      persistServerPrefs({ heroUnitMode: ui.heroUnitMode });
      if (ui.lastTodayData) renderToday(ui.lastTodayData);
    });
  }
}
