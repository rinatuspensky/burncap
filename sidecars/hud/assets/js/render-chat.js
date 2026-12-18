import {
  ui,
  getQuotaLimits,
  getModelPool,
  persistServerPrefs,
  saveVisibleCats,
  fmtTokens,
  fmtUsd,
  esc,
  getContextCap,
  windowColor,
  isCardCollapsed,
  resolveCardOrder,
  shortModelLabel,
  modelBandColor,
} from './state.js';
import { tr, collapseBtnHtml, dragHandleHtml, fmtTime } from './i18n.js';
import { buildBreakdownCard } from './chart-helpers.js';
import { buildPlotPoints, buildChartBlock } from './chart.js';
import { buildHeroClusterHtml, buildTriggerCard } from './chat-widgets.js';
import { buildLimitsCard, bindLimitsCard } from './limits-card.js';
import { buildWasteBadgeHtml, buildOutcomeStripHtml, buildOutcomeDetailCardHtml, buildContextLeakBannerHtml } from './outcome-widgets.js';

export function renderChat(data) {
  ui.lastChatData = data;
  const isDetailed = ui.uiMode === 'detailed';
  const capInfo = getContextCap(data, data?.stats);
  const sr = data?.sessionReset || data?.stats?.sessionReset || null;

  const sel = document.getElementById('conv-select');
  const prevVal = ui.selectedConv;
  sel.innerHTML = `<option value="auto">${esc(tr('autoChat'))}</option>`;
  for (const r of (data.recent || [])) {
    const opt = document.createElement('option');
    opt.value = r.id;
    const prefix = r.isBtw ? '💬 /btw · ' : (r.hasSubagents ? '🤖 ' : '');
    opt.textContent = `${prefix}${r.title}`;
    sel.appendChild(opt);
  }
  sel.value = prevVal;

  const root = document.getElementById('chat-body');
  const s = data.stats;
  if (!s || !s.plannerSteps) {
    root.className = 'card muted';
    root.innerHTML = esc(tr('noSteps'));
    return;
  }

  const tlRaw = s.timeline || [];
  const bgRaw = s.bgTimeline || [];
  const chatQuota = [...tlRaw, ...bgRaw].reduce((sum, pt) => sum + Number(pt.stepQuota || 0), 0);
  const heroLim = getQuotaLimits(ui.lastTodayData?.quotaLimits);
  const heroPool = getModelPool(s.byModel?.[0]?.label || s.timeline?.[s.timeline.length - 1]?.model || '');
  const heroLim5 = heroPool === 'claude' ? (heroLim.claudeWindow5h || 14) : heroLim.window5h;
  const heroLim7 = heroPool === 'claude' ? (heroLim.claudeWindow7d || 50) : heroLim.window7d;
  const qPerUsd = s.grandCost > 0 && chatQuota > 0 ? chatQuota / s.grandCost : 0;
  const fmtVal = (usd) => {
    if (ui.heroUnitMode === 'quota' && qPerUsd > 0) {
      const q = usd * qPerUsd;
      const p5 = heroLim5 > 0 ? (q / heroLim5) * 100 : 0;
      const p7 = heroLim7 > 0 ? (q / heroLim7) * 100 : 0;
      return `${p5.toFixed(1)}% / ${p7.toFixed(1)}%`;
    }
    return fmtUsd(usd);
  };

  const totalSav = s.totalSavingsUsd ?? s.routingSavingsUsd ?? 0;
  const savLines = [];
  if ((s.compactCount || 0) > 0) savLines.push(tr('savCompact', s.compactCount, fmtVal(s.compactSavingsUsd || 0)));
  if (s.routingSavingsUsd >= 0.01 && s.byModel.length > 1) savLines.push(tr('savRouting', fmtVal(s.routingSavingsUsd)));
  if ((s.hookBlocks || 0) > 0) savLines.push(tr('savStops', s.hookBlocks));
  const savTip = savLines.join('\n') || tr('savTipDefault');
  const saveBadge = totalSav >= 0.01
    ? `<span class="save-pill" title="${esc(savTip)}">${esc(tr('savedBadge', fmtVal(totalSav)))}</span>`
    : ((s.hookBlocks || 0) > 0 ? `<span class="save-pill" title="${esc(savTip)}">${esc(tr('stopsBadge', s.hookBlocks))}</span>` : '');
  const savParts = [];
  if (isDetailed) {
    if (s.routingSavingsUsd >= 0.01 && s.byModel.length > 1) {
      savParts.push(`<span>${esc(tr('savRouting', fmtVal(s.routingSavingsUsd)))}</span>`);
    }
    if (totalSav >= 0.01 && (s.hookBlocks || 0) > 0) {
      savParts.push(`<span>🛡 <strong>${esc(tr('savStopsShort'))}:</strong> ${s.hookBlocks}</span>`);
    }
  }
  const savBreakdownHtml = savParts.length > 0
    ? `<div style="display:flex;flex-wrap:wrap;gap:6px 12px;font-size:1.1rem;color:var(--muted);margin:-4px 0 9px 0">${savParts.join('')}</div>`
    : '';

  const tierMult = s.currentTierMultiplier || 1;
  const tierColor = tierMult > 1 ? '#f87171' : (!capInfo.hasTier ? '#38bdf8' : '#34d399');
  const tierLabel = !capInfo.hasTier ? tr('tierFlat') : (tierMult > 1 ? tr('tierDoubled', tierMult) : tr('tierFlat'));
  const tierTip = !capInfo.hasTier
    ? tr('tierFlatTip')
    : (tierMult > 1 ? tr('tierOverTip', fmtTokens(capInfo.cap), tierMult) : tr('tierBaseTip', fmtTokens(capInfo.cap), capInfo.mult));

  const showModeToggle = isDetailed && ui.chartView !== 'overview';
  const prevChartView = ui.chartView;
  if (!isDetailed) ui.chartView = 'overview';
  const chartCardHtml = isDetailed ? `
    <div class="card${isCardCollapsed('chart') ? ' is-collapsed' : ''}" data-card-id="chart">
      <div class="card-head">
        <div class="card-title">${esc(tr('chartTitle'))} <span class="title-pill">${esc(tr('stepsPill', tlRaw.length))}</span></div>
        <div class="ctrl-group">
          <div class="seg">
            <button type="button" class="seg-btn${ui.chartView === 'overview' ? ' active' : ''}" data-view="overview">${esc(tr('viewOverview'))}</button>
            <button type="button" class="seg-btn${ui.chartView === 'tokens' ? ' active' : ''}" data-view="tokens">${esc(tr('viewTokens'))}</button>
            <button type="button" class="seg-btn${ui.chartView === 'cache' ? ' active' : ''}" data-view="cache">${esc(tr('viewCache'))}</button>
          </div>
          ${showModeToggle ? `
            <div class="seg">
              <button type="button" class="seg-btn${(ui.chartMode === 'cum' || (ui.chartView === 'tokens' && ui.chartMode === 'step')) ? ' active' : ''}" data-mode="cum">${esc(tr('modeCum'))}</button>
              ${ui.chartView === 'tokens' ? `<button type="button" class="seg-btn${ui.chartMode === 'win' ? ' active' : ''}" data-mode="win" title="${esc(tr('modeWinTip'))}">${esc(tr('modeWin'))}</button>` : ''}
              ${ui.chartView !== 'tokens' ? `<button type="button" class="seg-btn${ui.chartMode === 'step' ? ' active' : ''}" data-mode="step">${esc(tr('modeStep'))}</button>` : ''}
            </div>` : ''}
          ${collapseBtnHtml('chart')}
        </div>
      </div>
      <div class="card-body">
        ${buildChartBlock(tlRaw, bgRaw)}
      </div>
    </div>
  ` : '';
  ui.chartView = prevChartView;

  let modelsCardHtml = '';
  if (isDetailed) {
    let modelRows = '';
    for (const m of s.byModel) {
      const shortName = shortModelLabel(m.label);
      const col = modelBandColor(shortName);
      modelRows += `
        <tr>
          <td title="${esc(m.label)}"><span class="model-cell"><span class="model-dot" style="background:${col}"></span>${esc(shortName)}</span></td>
          <td class="num">${m.steps}</td>
          <td class="num">${fmtTokens(m.inp)}</td>
          <td class="num">${fmtTokens(m.cache)}</td>
          <td class="num"><strong>${fmtUsd(m.cost)}</strong></td>
        </tr>`;
    }
    if (Array.isArray(s.subByModel) && s.subByModel.length > 0) {
      for (const m of s.subByModel) {
        const shortName = shortModelLabel(m.label);
        const col = modelBandColor(shortName);
        modelRows += `
          <tr>
            <td title="${esc(tr('subagentTitle', m.label))}"><span class="model-cell"><span class="model-dot" style="background:${col}"></span>${esc(shortName)}<span class="bg-pill">${esc(tr('bgTag'))}</span></span></td>
            <td class="num">${m.steps}</td>
            <td class="num">${fmtTokens(m.inp)}</td>
            <td class="num">${fmtTokens(m.cache)}</td>
            <td class="num"><strong>${fmtUsd(m.cost)}</strong></td>
          </tr>`;
      }
    } else if (s.subagents && s.subagents.length > 0) {
      const subSteps = s.subagents.reduce((a, x) => a + x.plannerSteps, 0);
      const subInp = s.subagents.reduce((a, x) => a + x.totalInp, 0);
      const subCache = s.subagents.reduce((a, x) => a + x.totalCache, 0);
      modelRows += `
        <tr>
          <td><span class="model-cell muted"><span class="model-dot" style="background:#64748b"></span>${esc(tr('subagentsLbl', s.subagents.length))}</span></td>
          <td class="num">${subSteps}</td>
          <td class="num">${fmtTokens(subInp)}</td>
          <td class="num">${fmtTokens(subCache)}</td>
          <td class="num"><strong>${fmtUsd(s.subCost)}</strong></td>
        </tr>`;
    }

    modelsCardHtml = `
      <div class="card${isCardCollapsed('models') ? ' is-collapsed' : ''}" data-card-id="models">
        <div class="card-head" style="margin-bottom:6px">
          <div class="card-title">${esc(tr('modelsTitle'))} <span class="title-pill" title="${esc(tr('switchesPillTip'))}">${esc(tr('switchesPill', s.modelSwitches))}</span></div>
          ${collapseBtnHtml('models')}
        </div>
        <div class="card-body">
          <table>
            <thead>
              <tr>
                <th>${esc(tr('thModel'))}</th>
                <th class="num" title="${esc(tr('thStepsTip'))}">${esc(tr('thSteps'))}</th>
                <th class="num" title="${esc(tr('thInTip'))}">${esc(tr('thIn'))}</th>
                <th class="num" title="${esc(tr('thCacheTip'))}">${esc(tr('thCache'))}</th>
                <th class="num" title="${esc(tr('thCostTip'))}">$</th>
              </tr>
            </thead>
            <tbody>${modelRows}</tbody>
          </table>
        </div>
      </div>`;
  }

  const chatPct5 = heroLim5 > 0 ? (chatQuota / heroLim5) * 100 : 0;
  const chatPct7 = heroLim7 > 0 ? (chatQuota / heroLim7) * 100 : 0;
  const unitPillHtml = ui.heroUnitMode === 'quota'
    ? `<span class="hero-unit-pill">${esc(tr('heroUnitUsd'))} | <b>${esc(tr('heroUnitQuota'))}</b></span>`
    : `<span class="hero-unit-pill"><b>${esc(tr('heroUnitUsd'))}</b> | ${esc(tr('heroUnitQuota'))}</span>`;
  const heroMainHtml = ui.heroUnitMode === 'quota'
    ? `<span class="cost-val" style="font-size:2.1rem">${chatPct5.toFixed(1)}% <span class="muted" style="font-size:1.4rem">/ ${chatPct7.toFixed(1)}%</span></span>
       <span class="cost-sub">${esc(tr('ofQuota'))}</span> ${unitPillHtml}`
    : `<span class="cost-val">~${fmtUsd(s.grandCost)}</span>
       <span class="cost-sub" title="${esc(tr('apiEquivTip'))}">${esc(tr('apiEquiv'))}</span> ${unitPillHtml}`;

  const freshInpTotal = tlRaw.reduce((sum, pt) => sum + Number(pt.inp || 0), 0);
  const rebuildInpTotal = tlRaw.reduce((sum, pt) => sum + Number(pt.inpCacheRebuild || 0), 0);
  const cacheRebuildPct = freshInpTotal > 0 ? Math.round((rebuildInpTotal / freshInpTotal) * 100) : 0;

  const fourthCellTip = s.editedFilesCount > 0
    ? tr('editsCellTip', s.editedFilesCount, s.plannerSteps)
    : tr('stepsCellTip', s.plannerSteps);

  const heroCardHtml = `
    <div class="hero" data-card-id="chat_hero">
      <div class="hero-top">
        <div class="cost-group">
          <span id="hero-cost-toggle" style="display:inline-flex;align-items:baseline;gap:6px;cursor:pointer" title="${esc(tr('toggleUnitTip'))}">
            ${heroMainHtml}
          </span>
          ${saveBadge}
        </div>
        <div class="hero-top-right">
          ${buildWasteBadgeHtml(s.outcome, fmtVal)}
          ${dragHandleHtml('chat_hero')}
        </div>
      </div>
      ${savBreakdownHtml}
      ${buildHeroClusterHtml(s, capInfo, sr, fmtVal)}
      <div class="hero-meta-row">
        <div class="hero-meta-cell" title="${esc(tierTip)}">
          <div class="hero-meta-lbl">${esc(tr('tierLbl'))}</div>
          <div class="hero-meta-val"><span class="status-dot" style="background:${tierColor}"></span>${esc(tierLabel)}</div>
        </div>
        <div class="hero-meta-cell" title="${esc(tr('cacheTip'))}">
          <div class="hero-meta-lbl">${esc(tr('cacheLbl'))}</div>
          <div class="hero-meta-val">${s.cacheHitRate}%</div>
        </div>
        <div class="hero-meta-cell" title="${esc(tr('stepTip'))}">
          <div class="hero-meta-lbl">${esc(tr('stepLbl'))}</div>
          <div class="hero-meta-val">~${fmtUsd(s.lastStepCost || 0)}</div>
        </div>
        <div class="hero-meta-cell" title="${esc(fourthCellTip)}">
          <div class="hero-meta-lbl">${esc(s.editedFilesCount > 0 ? tr('editsLbl') : tr('stepsLbl'))}</div>
          <div class="hero-meta-val">${s.editedFilesCount > 0 ? esc(tr('filesShort', s.editedFilesCount)) : s.plannerSteps}</div>
        </div>
      </div>
      ${buildOutcomeStripHtml(s.outcome, fmtVal)}
      ${buildContextLeakBannerHtml(s, s.outcome, fmtVal)}
    </div>`;

  const cardsById = {
    chat_hero: heroCardHtml,
    limits: ui.lastTodayData ? buildLimitsCard(ui.lastTodayData) : '',
    chart: chartCardHtml,
    chat_outcome: isDetailed ? buildOutcomeDetailCardHtml(s.outcome, fmtVal, 'chat_outcome', { cacheRebuildPct, modelSwitches: s.modelSwitches }) : '',
    breakdown: isDetailed ? buildBreakdownCard(tlRaw) : '',
    models: modelsCardHtml,
    triggers: isDetailed ? buildTriggerCard(s.triggerBreakdown, 'triggers', 'triggersTitle', s.webSearch) : '',
  };

  root.className = '';
  const orderedChatIds = resolveCardOrder('chat');
  if (ui.layoutMode === 'bento') {
    const leftSet = new Set(['chat_hero', 'chart']);
    const leftHtml = orderedChatIds.filter((id) => leftSet.has(id)).map((id) => cardsById[id] || '').join('');
    const rightHtml = orderedChatIds.filter((id) => !leftSet.has(id)).map((id) => cardsById[id] || '').join('');
    root.innerHTML = `<div class="bento-grid"><div class="bento-col">${leftHtml}</div><div class="bento-col">${rightHtml}</div></div>`;
  } else {
    root.innerHTML = orderedChatIds.map((id) => cardsById[id] || '').join('');
  }

  root.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const v = btn.getAttribute('data-view');
      if (!v || v === ui.chartView) return;
      ui.chartView = v;
      try { localStorage.setItem('chat_cost_hud_view_v1', ui.chartView); } catch {}
      if (ui.lastChatData) renderChat(ui.lastChatData);
    });
  });

  root.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.getAttribute('data-mode');
      if (m !== 'cum' && m !== 'step' && m !== 'win') return;
      ui.chartMode = m;
      try { localStorage.setItem('chat_cost_hud_mode', ui.chartMode); } catch {}
      if (ui.lastChatData) renderChat(ui.lastChatData);
    });
  });

  root.querySelectorAll('[data-cat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-cat');
      if (!key) return;
      ui.visibleCats[key] = !ui.visibleCats[key];
      saveVisibleCats();
      if (ui.lastChatData) renderChat(ui.lastChatData);
    });
  });

  if (ui.lastTodayData) bindLimitsCard(ui.lastTodayData);

  const heroToggle = document.getElementById('hero-cost-toggle');
  if (heroToggle) {
    heroToggle.addEventListener('click', () => {
      ui.heroUnitMode = ui.heroUnitMode === 'usd' ? 'quota' : 'usd';
      try { localStorage.setItem('chat_cost_hud_hero_unit_v1', ui.heroUnitMode); } catch {}
      persistServerPrefs({ heroUnitMode: ui.heroUnitMode });
      if (ui.lastChatData) renderChat(ui.lastChatData);
    });
  }

  const plotBox = document.getElementById('plot-box');
  const cursorEl = document.getElementById('hover-cursor');
  const tipEl = document.getElementById('chart-tip');
  const effMode = ui.chartView === 'overview'
    ? 'step'
    : (ui.chartView === 'tokens' && ui.chartMode === 'step' ? 'cum' : (ui.chartView === 'cache' && ui.chartMode === 'win' ? 'step' : ui.chartMode));
  const tl = buildPlotPoints(tlRaw, effMode);

  if (plotBox && tipEl && tl.length >= 2) {
    const showStep = (idx) => {
      const p = tl[idx];
      if (!p) return;
      const pctX = (idx / (tl.length - 1)) * 100;
      if (cursorEl) { cursorEl.style.display = 'block'; cursorEl.style.left = pctX.toFixed(2) + '%'; }
      const tStr = fmtTime(p.ts);
      const badges = [];
      if (p.switched) badges.push(Number(p.cacheRebuildUsd || 0) >= 0.005 ? tr('legHotSwitch') : tr('legSwitch'));
      if (p.compacted) badges.push(tr('legCompact'));
      const badgeStr = badges.length ? ' · ' + badges.join(' · ') : '';
      const modeTag = effMode === 'cum' ? tr('modeTagCum') : effMode === 'win' ? tr('modeTagWin') : '';

      const burnFlags = [];
      if (Number(p.overpayUsd || 0) >= 0.005) {
        burnFlags.push(`<span class="tip-flag is-red">${esc(tr('tipOverpay', Number(p.tierMult) || 2, fmtUsd(p.overpayUsd)))}</span>`);
      }
      if (Number(p.cacheRebuildUsd || 0) >= 0.005) {
        burnFlags.push(`<span class="tip-flag is-orange">${esc(tr('tipCacheRebuild', fmtUsd(p.cacheRebuildUsd)))}</span>`);
      }
      if (p.inpSpike) {
        burnFlags.push(`<span class="tip-flag is-amber">${esc(tr('tipInpSpike', fmtTokens(p.inp)))}</span>`);
      }
      if (p.error) {
        burnFlags.push(`<span class="tip-flag is-red">${esc(tr('tipStepError'))}</span>`);
      } else if (p.rework) {
        burnFlags.push(`<span class="tip-flag is-amber">${esc(tr('tipStepRework'))}</span>`);
      }
      const burnLineHtml = burnFlags.length ? `<br/>${burnFlags.join(' · ')}` : '';

      const inParts = [];
      if (p.inpDocs > 0) inParts.push(`${esc(tr('tipCatDocs'))}: <strong>${fmtTokens(p.inpDocs)}</strong>`);
      if (p.inpCode > 0) inParts.push(`${esc(tr('tipCatCode'))}: <strong>${fmtTokens(p.inpCode)}</strong>`);
      if (p.inpTerm > 0) inParts.push(`${esc(tr('tipCatTerm'))}: <strong>${fmtTokens(p.inpTerm)}</strong>`);
      if (p.inpCacheRebuild > 0) inParts.push(`${esc(tr('tipCatRebuild'))}: <strong>${fmtTokens(p.inpCacheRebuild)}</strong>`);
      if (p.inpUser > 0) inParts.push(`${esc(tr('tipCatUser'))}: <strong>${fmtTokens(p.inpUser)}</strong>`);

      const outParts = [];
      if (p.outText > 0) outParts.push(`${esc(tr('tipCatText'))}: <strong>${fmtTokens(p.outText)}</strong>`);
      if (p.outTools > 0) outParts.push(`${esc(tr('tipCatTools'))}: <strong>${fmtTokens(p.outTools)}</strong>`);
      if (p.outThink > 0) outParts.push(`${esc(tr('tipCatThink'))}: <strong>${fmtTokens(p.outThink)}</strong>`);

      const inStepTotal = (p.inpDocs || 0) + (p.inpCode || 0) + (p.inpTerm || 0) + (p.inpCacheRebuild || 0) + (p.inpUser || 0);
      const outStepTotal = (p.outText || 0) + (p.outTools || 0) + (p.outThink || 0);

      tipEl.style.display = 'block';
      tipEl.innerHTML =
        `<strong>${esc(tr('stepWord'))} #${p.idx}</strong>${esc(modeTag)} ${tStr ? '(' + esc(tStr) + ')' : ''} · ${esc(shortModelLabel(p.model))}${esc(badgeStr)}<br/>` +
        `${esc(tr('tipWin'))}: <strong>${fmtTokens(p.win)}</strong> · ${esc(tr('tipCache'))}: <strong>${fmtTokens(p.cache)}</strong> · ${esc(tr('tipBill'))}: <strong>${fmtUsd(p.cumCost)}</strong> <span class="muted">(+${fmtUsd(p.stepCost)})</span>` +
        burnLineHtml +
        (inParts.length ? `<br/><span class="muted">${esc(tr('tipIn'))} (${fmtTokens(inStepTotal)}): ${inParts.join(' · ')}</span>` : '') +
        (outParts.length ? `<br/><span class="muted">${esc(tr('tipOut'))} (${fmtTokens(outStepTotal)}): ${outParts.join(' · ')}</span>` : '');
    };

    plotBox.addEventListener('mousemove', (e) => {
      const rect = plotBox.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      showStep(Math.round(ratio * (tl.length - 1)));
    });
    plotBox.addEventListener('mouseleave', () => {
      if (cursorEl) cursorEl.style.display = 'none';
      if (ui.uiMode === 'minimal' && tipEl) tipEl.style.display = 'none';
    });
  }
}
