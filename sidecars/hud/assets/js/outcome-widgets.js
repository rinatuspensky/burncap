import { esc, fmtUsd, fmtTokens, isCardCollapsed } from './state.js';
import { tr, collapseBtnHtml } from './i18n.js';

/**
 * Maps waste percentage to a semantic CSS class.
 * @param {number} pct
 * @returns {'waste-good'|'waste-warn'|'waste-bad'}
 */
export function wasteBadgeClass(pct) {
  const n = Number(pct) || 0;
  if (n <= 10) return 'waste-good';
  if (n <= 25) return 'waste-warn';
  return 'waste-bad';
}

function reworkLevel(pct) {
  if (pct <= 25) return { cls: 'waste-good', key: 'outcomeReworkOk' };
  if (pct <= 45) return { cls: 'waste-warn', key: 'outcomeReworkMed' };
  return { cls: 'waste-bad', key: 'outcomeReworkHigh' };
}

/**
 * Renders the compact hero waste badge (`Потери X%`) with breakdown tooltip.
 * @param {object | null | undefined} outcome
 * @param {(usd: number) => string} [fmtVal]
 * @returns {string}
 */
export function buildWasteBadgeHtml(outcome, fmtVal) {
  if (!outcome || typeof outcome !== 'object') return '';
  const fmt = typeof fmtVal === 'function' ? fmtVal : fmtUsd;
  const pct = Math.max(0, Math.round(Number(outcome.waste?.pct) || 0));
  const usd = Math.max(0, Number(outcome.waste?.totalUsd) || 0);
  const tip = tr('wasteBadgeTip', fmt(usd), pct);
  return `<div class="kpi-badge ${wasteBadgeClass(pct)}" title="${esc(tip)}">${esc(tr('wasteBadge', pct))}</div>`;
}

/**
 * Renders a single muted secondary line under `kpi-grid` for minimal & detailed modes.
 * @param {object | null | undefined} outcome
 * @param {(usd: number) => string} [fmtVal]
 * @returns {string}
 */
export function buildOutcomeStripHtml(outcome, fmtVal) {
  if (!outcome || typeof outcome !== 'object') return '';
  const fmt = typeof fmtVal === 'function' ? fmtVal : fmtUsd;
  const wasteUsd = Math.max(0, Number(outcome.waste?.totalUsd) || 0);
  const wastePct = Math.max(0, Math.round(Number(outcome.waste?.pct) || 0));

  if (outcome.mode !== 'code') {
    return `<div class="outcome-strip">${esc(tr('outcomeStripChat', fmt(wasteUsd), wastePct))}</div>`;
  }

  const added = Math.max(0, Math.round(Number(outcome.linesAdded) || 0));
  const deleted = Math.max(0, Math.round(Number(outcome.linesDeleted) || 0));
  const reworkPct = Math.max(0, Math.round(Number(outcome.reworkPct) || 0));
  const checks = outcome.checks || {};
  const green = Math.max(0, Number(checks.green) || 0);
  const commits = Math.max(0, Number(checks.commits) || 0);

  const parts = [
    `<span class="outcome-diff" title="${esc(tr('outcomeDiffTip', added, deleted))}"><span class="diff-add">+${added}</span>/<span class="diff-del">−${deleted}</span></span>`,
    `<span title="${esc(tr('outcomeReworkTip'))}">${esc(tr('outcomeReworkShort', reworkPct))}</span>`,
  ];

  if (green > 0 || commits > 0) {
    parts.push(`<span class="outcome-ok" title="${esc(tr('outcomeChecksOkTip'))}">✓ ${esc(tr('outcomeChecksOk', green || commits))}</span>`);
  } else if (checks.unverified) {
    parts.push(`<span class="outcome-warn" title="${esc(tr('outcomeNoChecksTip'))}">⚠ ${esc(tr('outcomeNoChecks'))}</span>`);
  }

  return `<div class="outcome-strip">${parts.join('<span class="outcome-sep">·</span>')}</div>`;
}

/**
 * Builds up to 2 actionable plain-language recommendations based on waste & session signals.
 * @param {object} outcome
 * @param {(usd: number) => string} fmt
 * @param {{ cacheRebuildPct?: number, modelSwitches?: number, isPeriod?: boolean }} [extra]
 * @returns {Array<{ cls: string, text: string }>}
 */
function buildOutcomeAdvice(outcome, fmt, extra = {}) {
  const tips = [];
  const w = outcome.waste || {};
  const wasteTotal = Math.max(0, Number(w.totalUsd) || 0);
  const wastePct = Math.max(0, Math.round(Number(w.pct) || 0));
  const errUsd = Math.max(0, Number(w.errorUsd) || 0);
  const fixUsd = Math.max(0, Number(w.reworkFixUsd) || 0);
  const tierUsd = Math.max(0, Number(w.tier2xOverpayUsd) || 0);
  const zeroUsd = Math.max(0, Number(w.zeroDiffUsd) || 0);

  const reworkPct = Math.max(0, Math.round(Number(outcome.reworkPct) || 0));
  const totalEdits = Math.max(0, Math.round(Number(outcome.totalEditCalls) || 0));
  const checks = outcome.checks || {};
  const firstPassPct = checks.firstPassPct !== null && checks.firstPassPct !== undefined
    ? Math.round(Number(checks.firstPassPct) || 0)
    : null;
  const cacheRebuildPct = Math.round(Number(extra.cacheRebuildPct) || 0);

  if (!extra.isPeriod && cacheRebuildPct >= 35) {
    tips.push({ cls: cacheRebuildPct >= 55 ? 'crit' : 'warn', text: tr('adviceCacheRebuild', cacheRebuildPct) });
  }
  if (errUsd >= 1 || (wastePct >= 10 && wasteTotal > 0 && errUsd >= wasteTotal * 0.4)) {
    tips.push({ cls: errUsd >= 5 ? 'crit' : 'warn', text: tr('adviceErrors', fmt(errUsd)) });
  }
  if (tierUsd >= 0.5) {
    tips.push({ cls: 'warn', text: tr('adviceLongChat', fmt(tierUsd)) });
  }
  if (reworkPct >= 30 && totalEdits >= 6) {
    tips.push({ cls: reworkPct >= 45 ? 'crit' : 'warn', text: tr('adviceRework', reworkPct) });
  }
  if (fixUsd >= 0.5 || (firstPassPct !== null && firstPassPct < 60 && ((checks.green || 0) + (checks.failed || 0)) >= 2)) {
    tips.push({ cls: 'warn', text: tr('adviceTestFix', fmt(fixUsd)) });
  }
  if (zeroUsd >= 0.5) {
    tips.push({ cls: 'warn', text: tr('adviceZeroDiff', fmt(zeroUsd)) });
  }
  if (!extra.isPeriod && checks.unverified) {
    tips.push({ cls: 'warn', text: tr('adviceUnverified') });
  }

  if (tips.length === 0) {
    return [{ cls: 'good', text: tr('adviceAllGood') }];
  }
  return tips.slice(0, 2);
}

/**
 * Renders a single-line contextual alert ONLY when an active context leak is happening
 * (repeated cache-breaking model switches in a long chat, or heavy rework above 110K).
 * Returns '' when healthy so Minimal mode stays clean (Invariant #3).
 * @param {object | null | undefined} stats
 * @param {object | null | undefined} outcome
 * @param {(usd: number) => string} [fmtVal]
 * @returns {string}
 */
export function buildContextLeakBannerHtml(stats, outcome, fmtVal) {
  if (!stats || typeof stats !== 'object') return '';
  const fmt = typeof fmtVal === 'function' ? fmtVal : fmtUsd;
  const w = outcome?.waste || {};
  const rebuildCount = Math.max(Number(stats.modelSwitchCacheRebuilds || 0), Number(w.cacheRebuildCount || 0));
  const rebuildUsd = Math.max(0, Number(w.cacheRebuildUsd) || 0);

  if (rebuildCount >= 2) {
    const costPart = rebuildUsd >= 0.01 ? ` (−${fmt(rebuildUsd)})` : '';
    return `<div class="tip warn" style="margin-top:8px" title="${esc(tr('leakBannerSwitchTip'))}">⚠ ${esc(tr('leakBannerSwitch', rebuildCount, costPart))}</div>`;
  }

  const curWin = Math.max(0, Number(stats.currentWindow) || 0);
  const reworkPct = Math.max(0, Math.round(Number(outcome?.reworkPct) || 0));
  const totalEdits = Math.max(0, Math.round(Number(outcome?.totalEditCalls) || 0));
  if (curWin >= 110_000 && reworkPct >= 35 && totalEdits >= 6) {
    return `<div class="tip warn" style="margin-top:8px" title="${esc(tr('leakBannerDegradeTip'))}">⚠ ${esc(tr('leakBannerDegrade', fmtTokens(curWin), reworkPct))}</div>`;
  }

  return '';
}

/**
 * Renders a simplified 3-row outcome & waste card with actionable advice for detailed mode.
 * @param {object | null | undefined} outcome
 * @param {(usd: number) => string} [fmtVal]
 * @param {string} [cardId]
 * @param {{ cacheRebuildPct?: number, modelSwitches?: number, isPeriod?: boolean }} [extra]
 * @returns {string}
 */
export function buildOutcomeDetailCardHtml(outcome, fmtVal, cardId = 'outcome', extra = {}) {
  if (!outcome || typeof outcome !== 'object') return '';
  const fmt = typeof fmtVal === 'function' ? fmtVal : fmtUsd;
  const isCode = outcome.mode === 'code';
  const added = Math.max(0, Math.round(Number(outcome.linesAdded) || 0));
  const deleted = Math.max(0, Math.round(Number(outcome.linesDeleted) || 0));
  const files = Math.max(0, Math.round(Number(outcome.editedFilesCount) || 0));
  const totalEdits = Math.max(0, Math.round(Number(outcome.totalEditCalls) || 0));
  const reworkPct = Math.max(0, Math.round(Number(outcome.reworkPct) || 0));

  const w = outcome.waste || {};
  const wasteTotal = Math.max(0, Number(w.totalUsd) || 0);
  const wastePct = Math.max(0, Math.round(Number(w.pct) || 0));
  const errUsd = Math.max(0, Number(w.errorUsd) || 0);
  const fixUsd = Math.max(0, Number(w.reworkFixUsd) || 0);
  const tierUsd = Math.max(0, Number(w.tier2xOverpayUsd) || 0);
  const cacheRebuildUsd = Math.max(0, Number(w.cacheRebuildUsd) || 0);
  const cacheRebuildCount = Math.max(0, Math.round(Number(w.cacheRebuildCount) || 0));
  const zeroUsd = Math.max(0, Number(w.zeroDiffUsd) || 0);

  const wasteTags = [];
  if (errUsd > 0) wasteTags.push({ text: `${tr('outcomeWasteErr')}: ${fmt(errUsd)}`, tip: tr('outcomeWasteErrTip') });
  if (fixUsd > 0) wasteTags.push({ text: `${tr('outcomeWasteFix')}: ${fmt(fixUsd)}`, tip: tr('outcomeWasteFixTip') });
  if (tierUsd > 0) wasteTags.push({ text: `${tr('outcomeWaste2x')}: ${fmt(tierUsd)}`, tip: tr('outcomeWaste2xTip') });
  if (cacheRebuildUsd > 0) wasteTags.push({ text: `${tr('outcomeWasteCache')}: ${fmt(cacheRebuildUsd)}`, tip: tr('outcomeWasteCacheTip', cacheRebuildCount) });
  if (zeroUsd > 0) wasteTags.push({ text: `${tr('outcomeWasteZero')}: ${fmt(zeroUsd)}`, tip: tr('outcomeWasteZeroTip') });

  const checks = outcome.checks || {};
  const green = Math.max(0, Number(checks.green) || 0);
  const commits = Math.max(0, Number(checks.commits) || 0);
  const firstPass = checks.firstPassPct !== null && checks.firstPassPct !== undefined
    ? Math.round(Number(checks.firstPassPct) || 0)
    : null;

  let checksTail = '';
  if (green > 0 || commits > 0) {
    const fpPart = firstPass !== null ? ` (${tr('outcomeFirstPassShort', firstPass)})` : '';
    checksTail = ` · <span class="outcome-ok">✓ ${esc(tr('outcomeChecksOk', green || commits))}${esc(fpPart)}</span>`;
  } else if (checks.unverified) {
    checksTail = ` · <span class="outcome-warn">⚠ ${esc(tr('outcomeNoChecks'))}</span>`;
  }

  const doneRow = isCode
    ? `
      <div class="outcome-detail-row" title="${esc(tr('outcomeDoneTip'))}">
        <span class="outcome-detail-lbl">${esc(tr('outcomeDoneLbl'))}</span>
        <span class="outcome-detail-val"><span class="diff-add">+${added}</span> / <span class="diff-del">−${deleted}</span> · ${esc(tr('outcomeFilesCount', files))}${checksTail}</span>
      </div>`
    : '';

  const rw = reworkLevel(reworkPct);
  const reworkRow = isCode && totalEdits > 0
    ? `
      <div class="outcome-detail-row" title="${esc(tr('outcomeReworkTip'))}">
        <span class="outcome-detail-lbl">${esc(tr('outcomeReworkLbl'))}</span>
        <span class="outcome-detail-val">${esc(tr('outcomeReworkDesc', reworkPct))} <span class="outcome-inline-pill ${rw.cls}">${esc(tr(rw.key))}</span></span>
      </div>`
    : '';

  const wasteTagsHtml = wasteTags.length
    ? `<div class="outcome-waste-tags">${wasteTags.map((t) => `<span class="outcome-waste-tag" title="${esc(t.tip)}">${esc(t.text)}</span>`).join(' · ')}</div>`
    : '';

  const adviceItems = buildOutcomeAdvice(outcome, fmt, extra);
  const adviceHtml = adviceItems.map((item) => `<div class="tip ${item.cls}">${esc(item.text)}</div>`).join('');
  const modeBadge = isCode ? tr('outcomeModeCode') : tr('outcomeModeChat');
  const modeTip = isCode ? tr('outcomeModeCodeTip') : tr('outcomeModeChatTip');

  return `
    <div class="card${isCardCollapsed(cardId) ? ' is-collapsed' : ''}" data-card-id="${esc(cardId)}">
      <div class="card-head" style="margin-bottom:6px">
        <div class="card-title">${esc(tr('outcomeCardTitle'))} <span class="title-pill" title="${esc(modeTip)}">${esc(modeBadge)}</span></div>
        ${collapseBtnHtml(cardId)}
      </div>
      <div class="card-body">
        <div class="outcome-detail-grid">
          ${doneRow}
          <div class="outcome-detail-row" title="${esc(tr('outcomeWasteRowTip'))}">
            <span class="outcome-detail-lbl">${esc(tr('outcomeWasteLbl'))}</span>
            <span class="outcome-detail-val">
              <strong class="${wasteBadgeClass(wastePct)} outcome-inline-pill">${fmt(wasteTotal)} (${wastePct}%)</strong>
              ${wasteTagsHtml}
            </span>
          </div>
          ${reworkRow}
        </div>
        <div class="outcome-advice-list">${adviceHtml}</div>
      </div>
    </div>
  `;
}

/**
 * Renders a compact muted subline under a chat title in `topChats`.
 * @param {object | null | undefined} outcomeSummary
 * @returns {string}
 */
export function buildChatSublineHtml(outcomeSummary) {
  if (!outcomeSummary || typeof outcomeSummary !== 'object') return '';
  if (outcomeSummary.mode !== 'code') {
    return `<div class="chat-subline">${esc(tr('outcomeModeChat'))}</div>`;
  }
  const added = Math.max(0, Math.round(Number(outcomeSummary.linesAdded) || 0));
  const deleted = Math.max(0, Math.round(Number(outcomeSummary.linesDeleted) || 0));
  const green = Math.max(0, Number(outcomeSummary.greenChecks) || 0);
  let status = '';
  if (green > 0) status = ' · <span class="outcome-ok">✓</span>';
  else if (outcomeSummary.unverified) status = ' · <span class="outcome-warn">⚠</span>';
  const tip = green > 0
    ? `${tr('outcomeDiffTip', added, deleted)} · ${tr('outcomeChecksOkTip')}`
    : (outcomeSummary.unverified ? `${tr('outcomeDiffTip', added, deleted)} · ${tr('outcomeNoChecksTip')}` : tr('outcomeDiffTip', added, deleted));
  return `<div class="chat-subline" title="${esc(tip)}"><span class="diff-add">+${added}</span>/<span class="diff-del">−${deleted}</span>${status}</div>`;
}
