import { ui, getQuotaLimits, persistServerPrefs, fmtTokens, fmtUsd, esc, isCardCollapsed, resolveCardOrder } from './state.js';
import { tr, collapseBtnHtml, dragHandleHtml } from './i18n.js';
import { buildTriggerCard } from './chat-widgets.js';
import {
  wasteBadgeClass,
  buildWasteBadgeHtml,
  buildOutcomeStripHtml,
  buildOutcomeDetailCardHtml,
  buildChatSublineHtml,
} from './outcome-widgets.js';

function formatEntityLimitCell(item, d, dayLim, dayQPerUsd, isEntityGroup) {
  const budget = Number(d?.projectBudgetUsd || 0);
  const cost = Number(item.cost || 0);
  const quota = Number(item.quotaUnits || 0) > 0 ? Number(item.quotaUnits) : cost * dayQPerUsd;
  const p5 = dayLim.window5h > 0 ? (quota / dayLim.window5h) * 100 : 0;
  const p7 = dayLim.window7d > 0 ? (quota / dayLim.window7d) * 100 : 0;

  let pct = d.totalCost > 0 ? (cost / d.totalCost) * 100 : 0;
  let tip = `${p5.toFixed(1)}% (${tr('th5h')}) · ${p7.toFixed(1)}% (${tr('th7d')})`;
  let barCls = '';
  let txtCls = '';

  if (isEntityGroup && budget > 0) {
    pct = (cost / budget) * 100;
    tip = tr('budgetPctTip', Math.round(pct), budget);
    if (pct >= 100) {
      barCls = 'danger';
      txtCls = 'ent-pct-danger';
    } else if (pct >= 80) {
      barCls = 'warn';
      txtCls = 'ent-pct-warn';
    }
  } else if (ui.heroUnitMode === 'quota') {
    pct = p7;
  }

  const widthPct = Math.max(2, Math.min(100, Math.round(pct)));
  const pctLabel = pct >= 10 ? `${Math.round(pct)}%` : `${pct.toFixed(1)}%`;
  return `
    <td class="num" title="${esc(tip)}">
      <span class="ent-bar-wrap">
        <span class="ent-bar-track"><span class="ent-bar-fill ${barCls}" style="width:${widthPct}%"></span></span>
        <span class="${txtCls}" style="font-size:1.1rem;min-width:34px;text-align:right">${pctLabel}</span>
      </span>
    </td>`;
}

function formatEntityCostCell(item, dayLim, dayQPerUsd) {
  const cost = Number(item.cost || 0);
  const quota = Number(item.quotaUnits || 0) > 0 ? Number(item.quotaUnits) : cost * dayQPerUsd;
  const p5 = dayLim.window5h > 0 ? (quota / dayLim.window5h) * 100 : 0;
  const p7 = dayLim.window7d > 0 ? (quota / dayLim.window7d) * 100 : 0;
  if (ui.heroUnitMode === 'quota') {
    const tip = `${fmtUsd(cost)} · ${tr('th5h')}: ${p5.toFixed(1)}% · ${tr('th7d')}: ${p7.toFixed(1)}%`;
    return `<td class="num" title="${esc(tip)}"><strong>${p7.toFixed(1)}%</strong></td>`;
  }
  const tip = `${tr('th5h')}: ${p5.toFixed(1)}% · ${tr('th7d')}: ${p7.toFixed(1)}%`;
  return `<td class="num" title="${esc(tip)}"><strong>${fmtUsd(cost)}</strong></td>`;
}

function buildBreakdownRows(d, mode, dayLim, dayQPerUsd) {
  if (mode === 'projects') {
    return (d.projects || []).map((p) => {
      const name = p.name || tr('noProject');
      const parts = [];
      if (p.foldersCount > 0) parts.push(tr('foldersCountShort', p.foldersCount));
      parts.push(tr('chatsCountShort', p.chatsCount));
      return `
        <tr>
          <td><strong>${esc(name)}</strong><div class="muted" style="font-size:1.05rem">${esc(parts.join(' · '))}</div></td>
          <td class="num">${fmtTokens(p.tokens)}</td>
          ${formatEntityLimitCell(p, d, dayLim, dayQPerUsd, true)}
          ${formatEntityCostCell(p, dayLim, dayQPerUsd)}
        </tr>`;
    }).join('');
  }

  if (mode === 'folders') {
    return (d.folders || []).map((f) => {
      const name = f.name || tr('noFolder');
      const subParts = [];
      if (f.projectName) subParts.push(f.projectName);
      subParts.push(tr('chatsCountShort', f.chatsCount));
      return `
        <tr title="${esc(f.path || name)}">
          <td><strong>${esc(name)}</strong><div class="muted" style="font-size:1.05rem">${esc(subParts.join(' · '))}</div></td>
          <td class="num">${fmtTokens(f.tokens)}</td>
          ${formatEntityLimitCell(f, d, dayLim, dayQPerUsd, true)}
          ${formatEntityCostCell(f, dayLim, dayQPerUsd)}
        </tr>`;
    }).join('');
  }

  return (d.topChats || []).map((c) => {
    const wsLabel = c.folderName || c.projectName || '';
    const subLine = wsLabel ? `${wsLabel} · ${c.title}` : c.title;
    const hasOut = Boolean(c.outcomeSummary && typeof c.outcomeSummary === 'object');
    const wPct = hasOut ? Math.max(0, Math.round(Number(c.outcomeSummary.wastePct) || 0)) : null;
    const wasteCell = wPct !== null
      ? `<span class="waste-pill ${wasteBadgeClass(wPct)}" title="${esc(tr('thWasteTip'))}">${wPct}%</span>`
      : '<span class="muted">—</span>';
    return `
      <tr class="clickable-row" data-conv="${esc(c.id)}">
        <td><strong>${esc(c.shortId)}</strong><div class="muted" style="font-size:1.05rem">${esc(subLine)}</div>${buildChatSublineHtml(c.outcomeSummary)}</td>
        <td class="num">${fmtTokens(c.tokens)}</td>
        <td class="num">${wasteCell}</td>
        ${formatEntityCostCell(c, dayLim, dayQPerUsd)}
      </tr>`;
  }).join('');
}

export function renderToday(d) {
  ui.lastTodayData = d;
  const isDetailed = ui.uiMode === 'detailed';
  const root = document.getElementById('today-body');
  if (!d) {
    root.className = 'card muted';
    root.innerHTML = esc(tr('noPeriodData'));
    return;
  }

  const period = d.period === '7d' ? '7d' : 'today';
  if (ui.todayPeriod !== period) ui.todayPeriod = period;
  const mode = ui.todayGroupMode || 'projects';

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
  const daySave = (d.totalSavings || 0) >= 0.02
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
    ? `<div style="display:flex;flex-wrap:wrap;gap:6px 12px;font-size:1.1rem;color:var(--muted);margin:-2px 0 10px 0">${daySavParts.join('')}</div>`
    : '';

  const entityColLabel = mode === 'projects'
    ? tr('thProject')
    : mode === 'folders'
      ? tr('thFolder')
      : tr('thChat');
  const thirdColLabel = mode === 'chats' ? tr('thWaste') : tr('thLimitShare');
  const costColLabel = ui.heroUnitMode === 'quota' ? tr('thQuotaPct') : '$';
  const rows = buildBreakdownRows(d, mode, dayLim, dayQPerUsd);

  const breakdownCard = d.count > 0 ? `
    <div class="card${isCardCollapsed('top_chats') ? ' is-collapsed' : ''}" data-card-id="top_chats">
      <div class="today-card-head">
        <div class="card-title">${esc(tr('spendingTitle'))}</div>
        <div style="display:flex;align-items:center;gap:6px">
          <div class="seg" role="group">
            <button type="button" class="seg-btn${mode === 'projects' ? ' active' : ''}" data-today-group="projects">${esc(tr('groupProjects'))}</button>
            <button type="button" class="seg-btn${mode === 'folders' ? ' active' : ''}" data-today-group="folders">${esc(tr('groupFolders'))}</button>
            <button type="button" class="seg-btn${mode === 'chats' ? ' active' : ''}" data-today-group="chats">${esc(tr('groupChats'))}</button>
          </div>
          ${collapseBtnHtml('top_chats')}
        </div>
      </div>
      <div class="card-body">
        <table>
          <thead>
            <tr>
              <th>${esc(entityColLabel)}</th>
              <th class="num" title="${esc(tr('thTokensTip'))}">${esc(tr('thTokens'))}</th>
              <th class="num" title="${esc(mode === 'chats' ? tr('thWasteTip') : tr('thLimitShareTip'))}">${esc(thirdColLabel)}</th>
              <th class="num" title="${esc(ui.heroUnitMode === 'quota' ? tr('thQuotaPctTip') : tr('thCostTip'))}">${esc(costColLabel)}</th>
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
  const subQuotaLbl = period === '7d' ? tr('ofQuota7d') : tr('ofQuotaDate', d.date);
  const subUsdLbl = period === '7d' ? tr('for7d') : tr('forDate', d.date);
  const dayHeroMainHtml = ui.heroUnitMode === 'quota'
    ? `<span class="cost-val" style="font-size:2.1rem">${dayPct5.toFixed(1)}% <span class="muted" style="font-size:1.4rem">/ ${dayPct7.toFixed(1)}%</span></span>
       <span class="cost-sub">${esc(subQuotaLbl)}</span> ${dayUnitPill}`
    : `<span class="cost-val">~${fmtUsd(d.totalCost)}</span>
       <span class="cost-sub" title="${esc(tr('apiEquivTip'))}">${esc(subUsdLbl)}</span> ${dayUnitPill}`;

  const todayHeroCardHtml = `
    <div class="hero" data-card-id="today_hero">
      <div class="hero-top">
        <div class="cost-group">
          <span id="today-cost-toggle" style="display:inline-flex;align-items:baseline;gap:6px;cursor:pointer" title="${esc(tr('toggleUnitTip'))}">
            ${dayHeroMainHtml}
          </span>
          ${daySave}
        </div>
        <div class="hero-top-right">
          ${buildWasteBadgeHtml(d.outcome, fmtDayVal)}
          ${dragHandleHtml('today_hero')}
        </div>
      </div>
      ${daySavBreakdownHtml}
      <div class="kpi-grid cols-3">
        <div class="kpi-cell" title="${esc(tr('todaySessionsTip'))}"><div class="kpi-cell-lbl">${esc(tr('todaySessions'))}</div><div class="kpi-cell-val">${d.count || 0}</div></div>
        <div class="kpi-cell" title="${esc(tr('todayStepsTip'))}"><div class="kpi-cell-lbl">${esc(tr('todaySteps'))}</div><div class="kpi-cell-val">${d.totalSteps || 0}</div></div>
        <div class="kpi-cell" title="${esc(tr('todayTokensTip'))}"><div class="kpi-cell-lbl">${esc(tr('todayTokens'))}</div><div class="kpi-cell-val">${fmtTokens(d.totalTokens || 0)}</div></div>
      </div>
      ${buildOutcomeStripHtml(d.outcome, fmtDayVal)}
    </div>`;

  const todayCardsById = {
    today_hero: todayHeroCardHtml,
    today_outcome: isDetailed ? buildOutcomeDetailCardHtml(d.outcome, fmtDayVal, 'today_outcome', { isPeriod: true }) : '',
    top_chats: breakdownCard,
    today_triggers: isDetailed ? buildTriggerCard(d.triggerBreakdown, 'today_triggers', 'triggersDayTitle') : '',
  };

  const orderedTodayIds = resolveCardOrder('today');
  const todayCardsHtml = (() => {
    if (ui.layoutMode !== 'bento') return orderedTodayIds.map((id) => todayCardsById[id] || '').join('');
    const leftSet = new Set(['today_hero', 'today_outcome']);
    const leftHtml = orderedTodayIds.filter((id) => leftSet.has(id)).map((id) => todayCardsById[id] || '').join('');
    const rightHtml = orderedTodayIds.filter((id) => !leftSet.has(id)).map((id) => todayCardsById[id] || '').join('');
    return `<div class="bento-grid"><div class="bento-col">${leftHtml}</div><div class="bento-col">${rightHtml}</div></div>`;
  })();

  root.className = '';
  root.innerHTML = `
    <div class="today-toolbar">
      <div class="seg" role="group">
        <button type="button" class="seg-btn${period === 'today' ? ' active' : ''}" data-today-period="today">${esc(tr('periodToday'))}</button>
        <button type="button" class="seg-btn${period === '7d' ? ' active' : ''}" data-today-period="7d">${esc(tr('period7d'))}</button>
      </div>
      <div class="seg" role="group" title="${esc(tr('toggleUnitTip'))}">
        <button type="button" class="seg-btn${ui.heroUnitMode === 'usd' ? ' active' : ''}" data-today-unit="usd">$</button>
        <button type="button" class="seg-btn${ui.heroUnitMode === 'quota' ? ' active' : ''}" data-today-unit="quota">%</button>
      </div>
    </div>
    ${todayCardsHtml}
  `;

  root.querySelectorAll('tr[data-conv]').forEach((row) => {
    row.addEventListener('click', () => {
      ui.selectedConv = row.getAttribute('data-conv');
      ui.onSwitchTab('chat');
      ui.onRefresh();
    });
  });

  root.querySelectorAll('[data-today-period]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-today-period') === '7d' ? '7d' : 'today';
      if (next === ui.todayPeriod) return;
      ui.todayPeriod = next;
      try { localStorage.setItem('chat_cost_hud_today_period_v1', next); } catch {}
      ui.onRefresh();
    });
  });

  root.querySelectorAll('[data-today-group]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-today-group');
      if (!next || next === ui.todayGroupMode) return;
      ui.todayGroupMode = next;
      try { localStorage.setItem('chat_cost_hud_today_group_v1', next); } catch {}
      if (ui.lastTodayData) renderToday(ui.lastTodayData);
    });
  });

  const setUnitMode = (next) => {
    ui.heroUnitMode = next;
    try { localStorage.setItem('chat_cost_hud_hero_unit_v1', next); } catch {}
    persistServerPrefs({ heroUnitMode: next });
    if (ui.lastTodayData) renderToday(ui.lastTodayData);
  };

  root.querySelectorAll('[data-today-unit]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-today-unit') === 'quota' ? 'quota' : 'usd';
      if (next !== ui.heroUnitMode) setUnitMode(next);
    });
  });

  const todayToggle = document.getElementById('today-cost-toggle');
  if (todayToggle) {
    todayToggle.addEventListener('click', () => {
      setUnitMode(ui.heroUnitMode === 'usd' ? 'quota' : 'usd');
    });
  }
}
