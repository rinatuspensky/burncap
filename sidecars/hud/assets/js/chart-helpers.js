import { ui, TOKEN_CATS, fmtTokens, fmtUsd, esc, isCardCollapsed, shortModelLabel } from './state.js';
import { tr, catLabel, collapseBtnHtml } from './i18n.js';

export function formatTriggerMeta(trig) {
  if (!trig || !trig.kind) {
    return { icon: '🤖', name: tr('bgTag'), badge: tr('trigKindModel'), cls: 'model', extra: '' };
  }
  const extra = Array.isArray(trig.secondary) && trig.secondary.length > 0
    ? ` + ${trig.secondary.join(', ')}`
    : '';
  if (trig.kind === 'command') {
    const isAuto = trig.mode === 'auto';
    return {
      icon: '⚡',
      name: trig.label || '/boost',
      badge: isAuto ? tr('trigKindAutoCmd') : tr('trigKindCmd'),
      cls: isAuto ? 'auto' : 'cmd',
      extra,
    };
  }
  if (trig.kind === 'skill') {
    const isAuto = trig.mode === 'auto';
    return {
      icon: isAuto ? '🤖' : '🎯',
      name: trig.label || 'skill',
      badge: isAuto ? tr('trigKindAutoSkill') : tr('trigKindSkill'),
      cls: isAuto ? 'auto' : 'skill',
      extra,
    };
  }
  const subLbl = (trig.label && trig.label !== 'model' && trig.label !== 'subagent') ? trig.label : tr('bgTag');
  return { icon: '🤖', name: subLbl, badge: tr('trigKindModel'), cls: 'model', extra: '' };
}

export function buildBreakdownCard(timeline) {
  if (!Array.isArray(timeline) || timeline.length === 0) return '';
  const totals = {};
  for (const c of TOKEN_CATS) totals[c.key] = 0;
  for (const p of timeline) {
    for (const c of TOKEN_CATS) totals[c.key] += Number(p[c.key] || 0);
  }

  const inCats = TOKEN_CATS.filter((c) => c.dir === 'in')
    .map((c) => ({ ...c, val: totals[c.key] }))
    .filter((x) => x.val > 0)
    .sort((a, b) => b.val - a.val);
  const outCats = TOKEN_CATS.filter((c) => c.dir === 'out')
    .map((c) => ({ ...c, val: totals[c.key] }))
    .filter((x) => x.val > 0)
    .sort((a, b) => b.val - a.val);

  const inTotal = inCats.reduce((a, x) => a + x.val, 0);
  const outTotal = outCats.reduce((a, x) => a + x.val, 0);
  const grand = inTotal + outTotal;
  if (!grand) return '';

  const catTipMap = {
    inpCacheRebuild: 'catRebuildTip',
    inpDocs: 'catDocsTip',
    inpCode: 'catCodeTip',
    inpTerm: 'catTermTip',
    inpUser: 'catUserTip',
    outTools: 'catToolsTip',
    outThink: 'catThinkTip',
    outText: 'catTextTip',
  };

  function renderGroup(title, items, sum) {
    if (!sum) return '';
    const shareOfGrand = Math.round((sum / grand) * 100);
    const barHtml = items.map((x) => {
      const pct = Math.max(1.2, (x.val / sum) * 100);
      const hint = catTipMap[x.key] ? ` — ${tr(catTipMap[x.key])}` : '';
      return `<div class="stack-seg" style="width:${pct.toFixed(2)}%;background:${x.color}" title="${esc(catLabel(x))}: ${fmtTokens(x.val)} (${Math.round((x.val / sum) * 100)}%)${esc(hint)}"></div>`;
    }).join('');
    const rowsHtml = items.map((x) => {
      const pct = Math.round((x.val / sum) * 100);
      const tip = catTipMap[x.key] ? tr(catTipMap[x.key]) : '';
      return `
        <div class="bd-row"${tip ? ` title="${esc(tip)}"` : ''}>
          <span class="bd-left">
            <span class="bd-dot" style="background:${x.color}"></span>
            <span class="bd-name">${esc(catLabel(x))}</span>
          </span>
          <span class="bd-val">${fmtTokens(x.val)}<span class="bd-pct">${pct}%</span></span>
        </div>`;
    }).join('');
    return `
      <div class="bd-section">
        <div class="bd-section-head">
          <span>${esc(title)}</span>
          <span><strong>${fmtTokens(sum)}</strong> <span class="muted">(${shareOfGrand}%)</span></span>
        </div>
        <div class="stack-bar">${barHtml}</div>
        <div class="breakdown-grid">${rowsHtml}</div>
      </div>`;
  }

  return `
    <div class="card${isCardCollapsed('breakdown') ? ' is-collapsed' : ''}" data-card-id="breakdown">
      <div class="card-head" style="margin-bottom:8px">
        <div class="card-title">${esc(tr('breakdownTitle'))} <span class="title-pill">${esc(tr('noCachePill', fmtTokens(grand)))}</span></div>
        ${collapseBtnHtml('breakdown')}
      </div>
      <div class="card-body">
        ${renderGroup(tr('groupIn'), inCats, inTotal)}
        ${renderGroup(tr('groupOut'), outCats, outTotal)}
      </div>
    </div>
  `;
}

export const bgHoverTip = (() => {
  const el = document.createElement('div');
  el.className = 'bg-hover-tip';
  document.body.appendChild(el);
  return el;
})();

export function renderBgHoverTip(sp) {
  const isParallel = sp.source === 'parallel';
  const typeTitle = isParallel ? tr('bgTipParallel') : (sp.typeName || tr('bgTag'));
  const rolePart = (!isParallel && sp.role && sp.role !== sp.typeName)
    ? `<span class="bg-tip-role">${esc(sp.role)}</span>`
    : '';
  const reqPart = (sp.requestedModel && sp.requestedModel !== 'inherit' && sp.requestedModel !== 'unknown')
    ? ` <span class="muted">(${esc(tr('bgTipRequested', sp.requestedModel))})</span>`
    : '';
  const tokStr = `${fmtTokens(sp.inp || 0)} / ${fmtTokens(sp.out || 0)}`;
  const callerName = sp.spawnedBy === '__main__' ? tr('bgTipMainChat') : (sp.spawnedBy || tr('bgTipMainChat'));
  const callerFull = sp.callerModel ? `${callerName} (${shortModelLabel(sp.callerModel)})` : callerName;
  const trigMeta = !isParallel ? formatTriggerMeta(sp.trigger) : null;
  const trigRowHtml = trigMeta
    ? `<div class="bg-tip-row"><span>${esc(tr('bgTipTrigger'))}</span> <b>${trigMeta.icon} ${esc(trigMeta.name)}${esc(trigMeta.extra)}</b>${sp.trigger?.kind !== 'model' ? `<span class="trig-pill ${trigMeta.cls}">${esc(trigMeta.badge)}</span>` : ''}</div>`
    : '';
  const toolMap = tr('bgTipToolMap') || {};
  const activityText = sp.toolSummary
    ? sp.toolSummary.split(',').filter(Boolean).map((pair) => {
        const [k, v] = pair.split(':');
        return `${toolMap[k] || k} ×${v}`;
      }).join(' · ')
    : '';
  const filesText = Array.isArray(sp.touchedFiles) && sp.touchedFiles.length > 0 ? sp.touchedFiles.slice(0, 4).join(', ') : '';
  const taskText = isParallel ? tr('bgTipParallelDesc') : (sp.task || tr('bgTipNoTask'));

  bgHoverTip.innerHTML = `
    <div class="bg-tip-head">
      <span class="bg-tip-type">${isParallel ? '⚡' : '🤖'} ${esc(typeTitle)}</span>
      ${rolePart}
    </div>
    ${trigRowHtml}
    ${!isParallel ? `<div class="bg-tip-row"><span>${esc(tr('bgTipCaller'))}</span> <b>${esc(callerFull)}</b></div>` : ''}
    <div class="bg-tip-row"><span>${esc(tr('bgTipModel'))}</span> <b>${esc(sp.fullModel || sp.label)}</b>${reqPart}</div>
    <div class="bg-tip-row"><b>${esc(tr('bgTipStats', sp.steps, fmtUsd(sp.cost), tokStr))}${sp.webSearch > 0 ? ` · 🌐 ${esc(tr('bgTipWebSearch', sp.webSearch))}` : ''}</b></div>
    ${activityText ? `<div class="bg-tip-row"><span>${esc(tr('bgTipActivity'))}</span> <b>${esc(activityText)}</b></div>` : ''}
    ${filesText ? `<div class="bg-tip-row"><span>${esc(tr('bgTipFiles'))}</span> <b>${esc(filesText)}</b></div>` : ''}
    <div class="bg-tip-task">
      <span class="bg-tip-task-lbl">${esc(tr('bgTipTask'))}</span>
      ${esc(taskText)}
    </div>
  `;
}

export function positionBgHoverTip(anchorEl) {
  if (!anchorEl) return;
  const r = anchorEl.getBoundingClientRect();
  const pad = 8;
  const tipW = bgHoverTip.offsetWidth || 260;
  const tipH = bgHoverTip.offsetHeight || 110;
  let left = r.left + r.width / 2 - tipW / 2;
  left = Math.max(pad, Math.min(window.innerWidth - tipW - pad, left));
  let top = r.top - tipH - 8;
  if (top < pad) top = r.bottom + 8;
  bgHoverTip.style.left = `${Math.round(left)}px`;
  bgHoverTip.style.top = `${Math.round(top)}px`;
}

export function showBgHoverTip(el) {
  const idx = Number(el?.dataset?.bgIdx);
  const sp = Array.isArray(window.__bgSpanTips) ? window.__bgSpanTips[idx] : null;
  if (!sp) return;
  ui.activeBgSeg = el;
  renderBgHoverTip(sp);
  bgHoverTip.classList.add('show');
  positionBgHoverTip(el);
}

export function hideBgHoverTip() {
  ui.activeBgSeg = null;
  bgHoverTip.classList.remove('show');
}
