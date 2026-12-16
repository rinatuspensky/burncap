import { ui, apiUrl, fmtTokens, fmtUsd, esc, getContextCap, isCardCollapsed } from './state.js';
import { tr, collapseBtnHtml } from './i18n.js';
import { formatTriggerMeta } from './chart-helpers.js';

export function updateCompactBadge(win, capInfo, sessionReset) {
  const btn = document.getElementById('compact-alert');
  if (!btn) return;
  const c = capInfo || getContextCap(ui.lastChatData, ui.lastChatData?.stats);
  const sr = sessionReset ?? ui.lastChatData?.sessionReset ?? ui.lastChatData?.stats?.sessionReset ?? null;
  if (Date.now() < ui.compactCopiedUntil) {
    btn.className = 'compact-alert copied';
    btn.classList.toggle('hidden', ui.activeTab !== 'chat');
    btn.textContent = ui.compactCopiedMode === 'new_chat' ? tr('newChatCopied') : tr('compactCopied');
    return;
  }
  if (sr?.shouldStartNewChat) {
    const proc = fmtTokens(sr.totalProcessed || 0);
    const thrM = sr.thresholdM || 4;
    const isCrit = win >= c.red || (sr.totalProcessed || 0) >= (sr.thresholdTokens || 4_000_000) * 1.5;
    btn.dataset.mode = 'new_chat';
    btn.title = tr('newChatBtnTitle', proc, thrM);
    btn.className = isCrit ? 'compact-alert crit' : 'compact-alert warn';
    btn.classList.toggle('hidden', ui.activeTab !== 'chat');
    btn.textContent = isCrit ? tr('newChatUrgent') : tr('newChatSoon');
    return;
  }
  btn.dataset.mode = 'compact';
  btn.title = tr('compactBtnTitle');
  if (!win || win < c.yellow) {
    btn.className = 'compact-alert';
    btn.classList.toggle('hidden', ui.activeTab !== 'chat');
    btn.textContent = '';
    return;
  }
  if (win >= c.red) {
    btn.className = 'compact-alert crit';
    btn.textContent = tr('compactUrgent');
  } else {
    btn.className = 'compact-alert warn';
    btn.textContent = tr('compactSoon');
  }
  btn.classList.toggle('hidden', ui.activeTab !== 'chat');
}

export async function copyCompactCommand() {
  const btn = document.getElementById('compact-alert');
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
    const c = getContextCap(ui.lastChatData, ui.lastChatData?.stats);
    const sr = ui.lastChatData?.sessionReset ?? ui.lastChatData?.stats?.sessionReset ?? null;
    updateCompactBadge(ui.lastChatData?.stats?.currentWindow || 0, c, sr);
    setTimeout(() => updateCompactBadge(ui.lastChatData?.stats?.currentWindow || 0, c, sr), 2500);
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
        subItems.push(`<div class="trig-ex-item" style="cursor:default">
          <span class="trig-ex-title">🤖 <b>${esc(aName)}</b>${esc(aRole)} · ${a.steps || 0} ${esc(tr('thSteps').toLowerCase())}${wsBadge}</span>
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
