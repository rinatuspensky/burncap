import { esc, fmtUsd, isCardCollapsed } from './state.js';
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
    `<span class="outcome-diff"><span class="diff-add">+${added}</span>/<span class="diff-del">−${deleted}</span></span>`,
    `<span>${esc(tr('outcomeReworkShort', reworkPct))}</span>`,
  ];

  if (green > 0 || commits > 0) {
    parts.push(`<span class="outcome-ok">✓ ${esc(tr('outcomeChecksOk', green || commits))}</span>`);
  } else if (checks.unverified) {
    parts.push(`<span class="outcome-warn">⚠ ${esc(tr('outcomeNoChecks'))}</span>`);
  }

  return `<div class="outcome-strip">${parts.join('<span class="outcome-sep">·</span>')}</div>`;
}

/**
 * Renders a collapsible outcome & waste breakdown card for detailed mode.
 * @param {object | null | undefined} outcome
 * @param {(usd: number) => string} [fmtVal]
 * @param {string} [cardId]
 * @returns {string}
 */
export function buildOutcomeDetailCardHtml(outcome, fmtVal, cardId = 'outcome') {
  if (!outcome || typeof outcome !== 'object') return '';
  const fmt = typeof fmtVal === 'function' ? fmtVal : fmtUsd;
  const isCode = outcome.mode === 'code';
  const added = Math.max(0, Math.round(Number(outcome.linesAdded) || 0));
  const deleted = Math.max(0, Math.round(Number(outcome.linesDeleted) || 0));
  const files = Math.max(0, Math.round(Number(outcome.editedFilesCount) || 0));
  const totalEdits = Math.max(0, Math.round(Number(outcome.totalEditCalls) || 0));
  const repeatEdits = Math.max(0, Math.round(Number(outcome.repeatEditCalls) || 0));
  const reworkPct = Math.max(0, Math.round(Number(outcome.reworkPct) || 0));

  const w = outcome.waste || {};
  const wasteTotal = Math.max(0, Number(w.totalUsd) || 0);
  const wastePct = Math.max(0, Math.round(Number(w.pct) || 0));
  const errUsd = Math.max(0, Number(w.errorUsd) || 0);
  const fixUsd = Math.max(0, Number(w.reworkFixUsd) || 0);
  const tierUsd = Math.max(0, Number(w.tier2xOverpayUsd) || 0);
  const zeroUsd = Math.max(0, Number(w.zeroDiffUsd) || 0);

  const wasteTags = [];
  if (errUsd > 0) wasteTags.push(`${tr('outcomeWasteErr')}: ${fmt(errUsd)}`);
  if (fixUsd > 0) wasteTags.push(`${tr('outcomeWasteFix')}: ${fmt(fixUsd)}`);
  if (tierUsd > 0) wasteTags.push(`${tr('outcomeWaste2x')}: ${fmt(tierUsd)}`);
  if (zeroUsd > 0) wasteTags.push(`${tr('outcomeWasteZero')}: ${fmt(zeroUsd)}`);

  const checks = outcome.checks || {};
  const green = Math.max(0, Number(checks.green) || 0);
  const failed = Math.max(0, Number(checks.failed) || 0);
  const firstPass = checks.firstPassPct !== null && checks.firstPassPct !== undefined
    ? `${Math.round(Number(checks.firstPassPct) || 0)}%`
    : '—';
  const perCheck = outcome.costPerVerified !== null && outcome.costPerVerified !== undefined
    ? fmt(Number(outcome.costPerVerified) || 0)
    : '—';
  const per100 = outcome.costPer100NetLines !== null && outcome.costPer100NetLines !== undefined
    ? fmt(Number(outcome.costPer100NetLines) || 0)
    : null;
  const interventions = Math.max(0, Math.round(Number(outcome.interventions) || 0));

  const volumeRow = isCode
    ? `
      <div class="outcome-detail-row">
        <span class="outcome-detail-lbl">${esc(tr('outcomeVolumeLbl'))}</span>
        <span class="outcome-detail-val"><span class="diff-add">+${added}</span> / <span class="diff-del">−${deleted}</span> · ${esc(tr('outcomeFilesCount', files))}${per100 ? ` · ${esc(tr('outcomePer100Lines', per100))}` : ''}</span>
      </div>
      <div class="outcome-detail-row">
        <span class="outcome-detail-lbl">${esc(tr('outcomeReworkLbl'))}</span>
        <span class="outcome-detail-val">${reworkPct}% <span class="muted">(${esc(tr('outcomeRepeatEdits', repeatEdits, totalEdits))})</span></span>
      </div>`
    : '';

  const checksRow = isCode
    ? `
      <div class="outcome-detail-row">
        <span class="outcome-detail-lbl">${esc(tr('outcomeChecksLbl'))}</span>
        <span class="outcome-detail-val">${esc(tr('outcomeChecksSummary', green, failed))} · ${esc(tr('outcomeFirstPass', firstPass))} · ${esc(tr('outcomePerCheck', perCheck))}</span>
      </div>`
    : '';

  const modeBadge = isCode ? tr('outcomeModeCode') : tr('outcomeModeChat');

  return `
    <div class="card${isCardCollapsed(cardId) ? ' is-collapsed' : ''}" data-card-id="${esc(cardId)}">
      <div class="card-head" style="margin-bottom:6px">
        <div class="card-title">${esc(tr('outcomeCardTitle'))} <span class="title-pill">${esc(modeBadge)}</span></div>
        ${collapseBtnHtml(cardId)}
      </div>
      <div class="card-body">
        <div class="outcome-detail-grid">
          ${volumeRow}
          <div class="outcome-detail-row">
            <span class="outcome-detail-lbl">${esc(tr('outcomeWasteLbl'))}</span>
            <span class="outcome-detail-val">
              <strong class="${wasteBadgeClass(wastePct)} outcome-inline-pill">${fmt(wasteTotal)} (${wastePct}%)</strong>
              ${wasteTags.length ? `<div class="outcome-waste-tags">${esc(wasteTags.join(' · '))}</div>` : ''}
            </span>
          </div>
          ${checksRow}
          <div class="outcome-detail-row">
            <span class="outcome-detail-lbl">${esc(tr('outcomeInterventionsLbl'))}</span>
            <span class="outcome-detail-val">${interventions}</span>
          </div>
        </div>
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
  return `<div class="chat-subline"><span class="diff-add">+${added}</span>/<span class="diff-del">−${deleted}</span>${status}</div>`;
}
