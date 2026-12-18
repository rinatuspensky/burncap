import { ui, apiUrl, fmtTokens, fmtMillionsNum, fmtUsd, esc, getContextCap, windowColor, isCardCollapsed } from './state.js';
import { tr, collapseBtnHtml } from './i18n.js';
import { formatTriggerMeta } from './chart-helpers.js';

function gaugePt(frac, r = 58) {
  const a = Math.PI * (1 - frac);
  return [(78 + r * Math.cos(a)).toFixed(2), (74 - r * Math.sin(a)).toFixed(2)];
}

function gaugeArc(f0, f1, r = 58) {
  const [x0, y0] = gaugePt(f0, r);
  const [x1, y1] = gaugePt(f1, r);
  return `M ${x0} ${y0} A ${r} ${r} 0 0 1 ${x1} ${y1}`;
}

function gaugeTickLine(frac) {
  const [x0, y0] = gaugePt(frac, 53.5);
  const [x1, y1] = gaugePt(frac, 62.5);
  return `<line x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}" class="speedo-tick" />`;
}

export function buildWindowSpeedometerHtml(win, capInfo) {
  const c = capInfo || getContextCap(ui.lastChatData, ui.lastChatData?.stats);
  const cur = Math.max(0, Number(win) || 0);
  const cap = Math.max(1, Number(c.cap) || 150000);
  const rawPct = Math.round((cur / cap) * 100);
  const frac = Math.max(0, Math.min(1, cur / cap));
  const col = windowColor(cur, c);
  const [nx, ny] = gaugePt(frac, 58);

  const isOverTier = c.hasTier && cur > cap;
  const caption = isOverTier
    ? tr('speedoCapOverTier', c.mult)
    : (c.hasTier ? tr('speedoCapTier', c.mult) : tr('speedoCapCompact'));
  const tip = c.hasTier
    ? tr('speedoTipTier', fmtTokens(cur), fmtTokens(cap), rawPct, c.mult, fmtTokens(c.yellow))
    : tr('speedoTipFlat', fmtTokens(cur), fmtTokens(cap), rawPct, fmtTokens(c.yellow));

  const yr = Number(c.yellowRatio) > 0 && Number(c.yellowRatio) < 0.9 ? Number(c.yellowRatio) : 0.7;
  const fillArc = frac > 0.004
    ? `<path d="${gaugeArc(0, frac)}" class="speedo-fill" style="stroke:${col};filter:drop-shadow(0 0 6px color-mix(in srgb, ${col} 38%, transparent))" />`
    : '';

  return `
    <div class="speedo-box${isOverTier ? ' is-over' : ''}" title="${esc(tip)}">
      <svg class="speedo-svg" viewBox="0 0 156 80" aria-hidden="true">
        <path d="${gaugeArc(0, yr - 0.012)}" class="speedo-zone speedo-zone-green" />
        <path d="${gaugeArc(yr + 0.012, 0.938)}" class="speedo-zone speedo-zone-yellow" />
        <path d="${gaugeArc(0.962, 1)}" class="speedo-zone speedo-zone-red" />
        ${gaugeTickLine(yr)}
        ${gaugeTickLine(0.95)}
        ${fillArc}
        <circle cx="${nx}" cy="${ny}" r="3.8" class="speedo-dot" style="stroke:${col}" />
        <text x="78" y="53" text-anchor="middle" class="speedo-val">${esc(fmtTokens(cur))}</text>
        <text x="78" y="68" text-anchor="middle" class="speedo-sub">/ ${esc(fmtTokens(cap))} · ${rawPct}%</text>
      </svg>
      <div class="speedo-caption">${esc(caption)}</div>
    </div>`;
}

export function buildHeroClusterHtml(s, capInfo, sr, fmtVal) {
  const c = capInfo || getContextCap(ui.lastChatData, s);
  const fmt = typeof fmtVal === 'function' ? fmtVal : fmtUsd;
  const win = Math.max(0, Number(s?.currentWindow) || 0);
  const compacts = Math.max(0, Number(sr?.compactCount ?? s?.compactCount) || 0);
  const compactSavUsd = Math.max(0, Number(s?.compactSavingsUsd) || 0);
  const savLabel = compactSavUsd >= 0.01 ? fmt(compactSavUsd) : '';
  const rem = Math.max(0, c.cap - win);

  const totalAll = Math.max(0, Number(s?.grandTotalTokens ?? s?.totalProcessed) || 0);
  const totalMain = Math.max(0, Number(s?.totalProcessed ?? totalAll) || 0);
  const thrM = Number(sr?.thresholdM || ui.settingsDefaults?.newChatThresholdM || 4);
  const thrTokens = Number(sr?.thresholdTokens || thrM * 1_000_000);

  const isCopied = Date.now() < ui.compactCopiedUntil;
  const isNewChat = Boolean(sr?.shouldStartNewChat);
  const mode = isNewChat ? 'new_chat' : 'compact';

  let stateCls = 'calm';
  let titleText = tr('compactCtaCalm');
  let subText = tr('compactBtnIdleSub', fmtTokens(rem));
  let btnTip = tr('compactCtaTip', compacts, savLabel);

  if (isCopied) {
    stateCls = 'copied';
    titleText = ui.compactCopiedMode === 'new_chat' ? tr('newChatCopied') : tr('compactCopied');
    subText = ui.compactCopiedMode === 'new_chat' ? tr('newChatSubCopied') : tr('compactSubCopied');
  } else if (isNewChat) {
    const procTokens = sr?.totalProcessed || totalAll;
    const isCrit = win >= c.red || procTokens >= thrTokens * 1.5;
    const ncReason = compacts >= 2
      ? tr('newChatReasonCompacts', compacts)
      : tr('newChatReasonVolume', fmtTokens(procTokens));
    stateCls = isCrit ? 'crit' : 'warn';
    titleText = isCrit ? tr('newChatUrgent') : tr('newChatSoon');
    subText = tr('compactSubNewChat', ncReason);
    btnTip = tr('newChatBtnTitle', fmtTokens(procTokens), thrM);
  } else if (win >= c.red) {
    stateCls = 'crit';
    titleText = tr('compactUrgent');
    subText = tr('compactBtnCritSub', win >= c.cap, fmtTokens(rem));
  } else if (win >= c.yellow) {
    stateCls = 'warn';
    titleText = tr('compactSoon');
    subText = tr('compactBtnWarnSub', fmtTokens(rem));
  }

  const mAllStr = fmtMillionsNum(totalAll);
  const mMainStr = fmtMillionsNum(totalMain);
  const odoCls = isNewChat ? (stateCls === 'crit' ? ' is-crit' : ' is-warn') : '';
  const odoTip = tr('odometerTip', mAllStr, mMainStr, thrM);
  const savInlineHtml = savLabel ? `<span class="stat-sav-tag">−${esc(savLabel)}</span>` : '';
  const iconGlyph = isCopied ? '✓' : '⧉';

  return `
    <div class="hero-cluster">
      ${buildWindowSpeedometerHtml(win, c)}
      <div class="hero-right-col">
        <div class="hero-stats-inline">
          <div class="hero-stat-item${odoCls}" title="${esc(odoTip)}">
            <span class="hero-stat-lbl">${esc(tr('odometerLbl'))}</span>
            <span class="hero-stat-val">${esc(tr('odometerVal', mAllStr))}</span>
          </div>
          <div class="hero-stat-item" title="${esc(btnTip)}">
            <span class="hero-stat-lbl">${esc(tr('compactsStatLbl'))}</span>
            <span class="hero-stat-val">${compacts}${savInlineHtml}</span>
          </div>
        </div>
        <button type="button" class="compact-cta ${stateCls}" data-action="compact-cta" data-mode="${mode}" title="${esc(btnTip)}">
          <span class="compact-cta-main">
            <span class="compact-cta-title">${esc(titleText)}</span>
            <span class="compact-cta-dot">·</span>
            <span class="compact-cta-sub">${esc(subText)}</span>
          </span>
          <span class="compact-cta-glyph" aria-hidden="true">${iconGlyph}</span>
        </button>
      </div>
    </div>`;
}

export async function copyCompactCommand(triggerEl) {
  const btn = triggerEl || document.querySelector('[data-action="compact-cta"]');
  const mode = btn?.dataset?.mode === 'new_chat' ? 'new_chat' : 'compact';
  let textToCopy = '/compact';
  if (mode === 'new_chat') {
    const activeId = ui.lastChatData?.activeId || '';
    const activeTitle = ui.lastChatData?.activeTitle || '';
    textToCopy = tr('newChatHandoffPrompt', activeId, activeTitle);
    if (activeId) {
      try {
        const resp = await fetch(apiUrl('/api/handoff', { convId: activeId }));
        if (resp.ok) {
          const data = await resp.json();
          if (data?.prompt) textToCopy = data.prompt;
        }
      } catch {
        // Fall back to client-side handoff prompt
      }
    }
  }
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(textToCopy);
    } else {
      const ta = document.createElement('textarea');
      ta.value = textToCopy;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    }
    ui.compactCopiedMode = mode;
    ui.compactCopiedUntil = Date.now() + 2400;
    if (ui.lastChatData) ui.onRenderChat(ui.lastChatData);
    setTimeout(() => {
      if (ui.lastChatData && ui.activeTab === 'chat') ui.onRenderChat(ui.lastChatData);
    }, 2500);
  } catch {}
}

export function renderPenaltyRow(label, pts, meta) {
  const fillPct = Math.min(100, Math.round((pts / 30) * 100));
  const col = pts >= 15 ? 'var(--red)' : (pts >= 6 ? 'var(--yellow)' : 'var(--green)');
  const u = tr('ptsUnit', pts);
  const valText = pts > 0 ? `−${pts} ${u}` : `0 ${u}`;
  return `
    <div class="pen-row">
      <span>${esc(label)}</span>
      <div class="pen-track"><div class="pen-fill" style="width:${fillPct}%;background:${col}"></div></div>
      <span class="pen-val" style="color:${pts > 0 ? col : 'var(--muted)'}">${valText} <span class="pen-meta">(${esc(meta)})</span></span>
    </div>`;
}

export function buildTriggerCard(triggers, cardId, titleKey, webSearch = null) {
  const hasWs = Boolean(webSearch && webSearch.hits > 0);
  if ((!Array.isArray(triggers) || triggers.length === 0) && !hasWs) return '';
  const list = Array.isArray(triggers) ? triggers : [];
  const sumCost = list.reduce((s, t) => s + (t.totalCost || 0), 0);
  const top = list[0];
  const topMeta = top ? formatTriggerMeta(top) : null;
  const topShare = top && sumCost > 0 ? Math.min(100, Math.round(((top.totalCost || 0) / sumCost) * 100)) : 0;
  const topRuns = top ? Math.max(1, top.hits || top.subagentCount || 1) : 1;
  const topAvg = top ? (top.avgCost ?? ((top.totalCost || 0) / topRuns)) : 0;
  const summaryHtml = top && (top.totalCost || 0) >= 0.01
    ? `<div class="trig-summary">${esc(tr('trigSummaryTop', topMeta.name, fmtUsd(top.totalCost), topShare, fmtUsd(topAvg)))}</div>`
    : '';

  const rows = list.slice(0, 12).map((t) => {
    const meta = formatTriggerMeta(t);
    const runs = Math.max(1, t.hits || t.subagentCount || 1);
    const avgCost = t.avgCost ?? ((t.totalCost || 0) / runs);
    const sharePct = Number.isFinite(t.sharePct)
      ? t.sharePct
      : (sumCost > 0 ? Math.min(100, Math.round(((t.totalCost || 0) / sumCost) * 100)) : 0);
    const subs = Array.isArray(t.subagents) ? t.subagents : [];
    const nestedCount = subs.reduce((s, a) => s + (Array.isArray(a.children) ? a.children.length : 0), 0);
    const metaParts = [];
    if (sharePct > 0) metaParts.push(`${sharePct}%`);
    if ((t.subagentCount || 0) > 0) {
      const baseSub = tr('trigMetaSubs', t.subagentCount, fmtUsd(t.subagentCost || 0));
      metaParts.push(nestedCount > 0 ? `${baseSub} (${tr('trigMetaNested', nestedCount)})` : baseSub);
    }
    const examples = Array.isArray(t.examples) ? t.examples : [];
    const hasExpandable = examples.length > 0 || subs.length > 0;
    const rowKey = `${cardId}:${t.key || meta.name}`;
    const isOpen = hasExpandable && ui.expandedTriggerKeys.has(rowKey);

    let exHtml = '';
    if (isOpen && examples.length > 0) {
      const hiddenHtml = (t.hiddenExamplesCount || 0) > 0
        ? `<div class="trig-ex-item muted" style="cursor:default"><span class="trig-ex-title">${esc(tr('trigHiddenMore', t.hiddenExamplesCount, fmtUsd(t.hiddenExamplesCost || 0), t.hiddenSubagentsCount || 0))}</span></div>`
        : '';
      exHtml = `<tr class="trig-ex-row"><td colspan="4"><div class="trig-ex-list">${examples.map((ex) => {
        const subPart = ex.subagents > 0 ? ` · ${ex.subagents} ${tr('thSubs').toLowerCase()}` : '';
        return `<div class="trig-ex-item" data-conv="${esc(ex.convId)}" title="${esc(ex.title)}">
          <span class="trig-ex-title">↳ ${esc(ex.title)}${esc(subPart)}</span>
          <span class="trig-ex-val">${fmtUsd(ex.cost || 0)}</span>
        </div>`;
      }).join('')}${hiddenHtml}</div></td></tr>`;
    } else if (isOpen && subs.length > 0) {
      const subItems = [];
      for (const a of subs) {
        const aName = a.typeName || a.role || tr('bgTag');
        const aRole = a.role && a.role !== aName ? ` (${a.role})` : '';
        const wsBadge = a.webSearchHits > 0 ? ` · <span title="${esc(tr('webSearchTip'))}">🌐×${a.webSearchHits}</span>` : '';
        const isBloatedSub = (a.maxWindow || 0) >= 150_000 || (a.steps || 0) > 30;
        const bloatBadge = isBloatedSub
          ? ` · <span class="outcome-warn" title="${esc(tr('bloatedSubagentTip', fmtTokens(a.maxWindow || 0), a.steps || 0))}">⚠ ${esc(tr('bloatedSubagentBadge'))}</span>`
          : '';
        subItems.push(`<div class="trig-ex-item" style="cursor:default">
          <span class="trig-ex-title">🤖 <b>${esc(aName)}</b>${esc(aRole)} · ${a.steps || 0} ${esc(tr('thSteps').toLowerCase())}${wsBadge}${bloatBadge}</span>
          <span class="trig-ex-val">${fmtUsd(a.cost || 0)}</span>
        </div>`);
        for (const c of a.children || []) {
          const cName = c.typeName || c.role || tr('bgTag');
          const cWs = c.webSearchHits > 0 ? ` · 🌐×${c.webSearchHits}` : '';
          subItems.push(`<div class="trig-ex-item" style="cursor:default;padding-left:14px">
            <span class="trig-ex-title muted">↳ ${esc(cName)} · ${c.steps || 0} ${esc(tr('thSteps').toLowerCase())}${esc(cWs)}</span>
            <span class="trig-ex-val muted">${fmtUsd(c.cost || 0)}</span>
          </div>`);
        }
      }
      exHtml = `<tr class="trig-ex-row"><td colspan="4"><div class="trig-ex-list">${subItems.join('')}</div></td></tr>`;
    }

    return `
      <tr class="trig-row${hasExpandable ? ' is-expandable' : ''}${isOpen ? ' is-open' : ''}" ${hasExpandable ? `data-trig-key="${esc(rowKey)}" title="${esc(tr('trigExpandTip'))}"` : ''}>
        <td>
          <div>${hasExpandable ? '<span class="trig-caret">▸</span>' : ''}${meta.icon} <strong>${esc(meta.name)}</strong><span class="trig-pill ${meta.cls}">${esc(meta.badge)}</span></div>
          <div class="trig-bar-wrap">
            <div class="trig-bar-track"><div class="trig-bar-fill ${meta.cls}" style="width:${Math.max(4, sharePct)}%"></div></div>
            <span class="trig-meta">${esc(metaParts.join(' · '))}</span>
          </div>
        </td>
        <td class="num">${t.hits || t.subagentCount || 0}</td>
        <td class="num muted">${fmtUsd(avgCost)}</td>
        <td class="num"><strong>${fmtUsd(t.totalCost || 0)}</strong></td>
      </tr>${exHtml}`;
  }).join('');

  const wsRowHtml = hasWs
    ? `<tr class="trig-row">
        <td>
          <div>🌐 <strong>${esc(tr('webSearchRow'))}</strong><span class="trig-pill auto">${esc(tr('webSearchBadge'))}</span></div>
        </td>
        <td class="num">${webSearch.hits}</td>
        <td class="num muted">${fmtUsd((webSearch.cost || 0) / Math.max(1, webSearch.hits))}</td>
        <td class="num muted">${esc(tr('webSearchIncl', fmtUsd(webSearch.cost || 0)))}</td>
      </tr>`
    : '';

  return `
    <div class="card${isCardCollapsed(cardId) ? ' is-collapsed' : ''}" data-card-id="${esc(cardId)}">
      <div class="card-head" style="margin-bottom:6px">
        <div class="card-title">${esc(tr(titleKey))} <span class="title-pill">${fmtUsd(sumCost)}</span></div>
        ${collapseBtnHtml(cardId)}
      </div>
      <div class="card-body">
        ${summaryHtml}
        <table>
          <thead>
            <tr>
              <th>${esc(tr('thTrigger'))}</th>
              <th class="num" title="${esc(tr('thHitsTip'))}">${esc(tr('thHits'))}</th>
              <th class="num" title="${esc(tr('thAvgTip'))}">${esc(tr('thAvg'))}</th>
              <th class="num" title="${esc(tr('thTotalTip'))}">${esc(tr('thTotal'))}</th>
            </tr>
          </thead>
          <tbody>${rows}${wsRowHtml}</tbody>
        </table>
      </div>
    </div>
  `;
}
