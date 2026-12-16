import { ui, getQuotaLimits, persistServerPrefs, fmtTokens, fmtUsd, esc, kpiClass, isCardCollapsed } from './state.js';
import { tr, collapseBtnHtml } from './i18n.js';
import { buildTriggerCard } from './chat-widgets.js';

export function renderToday(d) {
  ui.lastTodayData = d;
  const isDetailed = ui.uiMode === 'detailed';
  const root = document.getElementById('today-body');
  if (!d) {
    root.className = 'card muted';
    root.innerHTML = esc(tr('noPeriodData'));
    return;
  }

  let rows = '';
  for (const c of (d.topChats || [])) {
    rows += `
      <tr class="clickable-row" data-conv="${esc(c.id)}">
        <td><strong>${esc(c.shortId)}</strong><div class="muted" style="font-size:10.5px">${esc(c.title)}</div></td>
        <td class="num">${fmtTokens(c.maxWindow)}</td>
        <td class="num"><span class="${kpiClass(c.score)}" style="padding:1px 6px;border-radius:999px;font-size:11px">${c.score}</span></td>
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
  if ((d.totalCompactCount || 0) > 0) daySavLines.push(tr('savCompact', d.totalCompactCount, fmtDayVal(d.totalCompactSavings || 0)));
  if ((d.totalRoutingSavings || 0) >= 0.01) daySavLines.push(tr('savRouting', fmtDayVal(d.totalRoutingSavings)));
  if ((d.totalHookBlocks || 0) > 0) daySavLines.push(tr('savStops', d.totalHookBlocks));
  const daySavTip = daySavLines.join('\n') || tr('savTipPeriod');
  const daySave = d.totalSavings >= 0.02
    ? `<span class="save-pill" title="${esc(daySavTip)}">${esc(tr('savedBadge', fmtDayVal(d.totalSavings)))}</span>`
    : '';
  const daySavParts = [];
  if (isDetailed) {
    if ((d.totalCompactCount || 0) > 0 && (d.totalCompactSavings || 0) >= 0.01) {
      daySavParts.push(`<span>${esc(tr('savCompact', d.totalCompactCount, fmtDayVal(d.totalCompactSavings)))}</span>`);
    }
    if ((d.totalRoutingSavings || 0) >= 0.01) {
      daySavParts.push(`<span>${esc(tr('savRouting', fmtDayVal(d.totalRoutingSavings)))}</span>`);
    }
    if ((d.totalHookBlocks || 0) > 0) {
      daySavParts.push(`<span>🛡 <strong>${esc(tr('savStopsShort'))}:</strong> ${d.totalHookBlocks}</span>`);
    }
  }
  const daySavBreakdownHtml = daySavParts.length > 0
    ? `<div style="display:flex;flex-wrap:wrap;gap:6px 12px;font-size:11px;color:var(--muted);margin:-2px 0 10px 0">${daySavParts.join('')}</div>`
    : '';

  const todayChatsCard = d.count > 0 ? `
    <div class="card${isCardCollapsed('top_chats') ? ' is-collapsed' : ''}" data-card-id="top_chats">
      <div class="card-head" style="margin-bottom:6px">
        <div class="card-title">${esc(tr('topChatsTitle'))} <span class="title-pill">${esc(tr('topChatsPill'))}</span></div>
        ${collapseBtnHtml('top_chats')}
      </div>
      <div class="card-body">
        <table>
          <thead>
            <tr>
              <th>${esc(tr('thChat'))}</th><th class="num">${esc(tr('thPeakWin'))}</th><th class="num">${esc(tr('thKpd'))}</th><th class="num">$</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>` : '';

  const dayQuota = (d.totalCost || 0) * dayQPerUsd;
  const dayPct5 = dayLim.window5h > 0 ? (dayQuota / dayLim.window5h) * 100 : 0;
  const dayPct7 = dayLim.window7d > 0 ? (dayQuota / dayLim.window7d) * 100 : 0;
  const dayUnitPill = ui.heroUnitMode === 'quota'
    ? `<span class="hero-unit-pill">${esc(tr('heroUnitUsd'))} | <b>${esc(tr('heroUnitQuota'))}</b></span>`
    : `<span class="hero-unit-pill"><b>${esc(tr('heroUnitUsd'))}</b> | ${esc(tr('heroUnitQuota'))}</span>`;
  const dayHeroMainHtml = ui.heroUnitMode === 'quota'
    ? `<span class="cost-val" style="font-size:21px">${dayPct5.toFixed(1)}% <span class="muted" style="font-size:14px">/ ${dayPct7.toFixed(1)}%</span></span>
       <span class="cost-sub">${esc(tr('ofQuotaDate', d.date))}</span> ${dayUnitPill}`
    : `<span class="cost-val">~${fmtUsd(d.totalCost)}</span>
       <span class="cost-sub" title="${esc(tr('apiEquivTip'))}">${esc(tr('forDate', d.date))}</span> ${dayUnitPill}`;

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
        <div class="kpi-badge ${kpiClass(d.avgScore)}" title="${esc(tr('todayCleanTip'))}">${esc(tr('todayClean', d.avgScore))}</div>
      </div>
      ${daySavBreakdownHtml}
      <div class="kpi-grid cols-3">
        <div class="kpi-cell"><div class="kpi-cell-lbl">${esc(tr('todaySessions'))}</div><div class="kpi-cell-val">${d.count}</div></div>
        <div class="kpi-cell"><div class="kpi-cell-lbl">${esc(tr('todaySteps'))}</div><div class="kpi-cell-val">${d.totalSteps}</div></div>
        <div class="kpi-cell"><div class="kpi-cell-lbl">${esc(tr('todayTokens'))}</div><div class="kpi-cell-val">${fmtTokens(d.totalTokens)}</div></div>
      </div>
    </div>
    ${todayChatsCard}
    ${isDetailed ? buildTriggerCard(d.triggerBreakdown, 'today_triggers', 'triggersDayTitle') : ''}
  `;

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
