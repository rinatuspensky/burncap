import {
  ui,
  getQuotaLimits,
  getModelPool,
  getPoolCal,
  savePoolCal,
  fmtQuota,
  limitBarColor,
  fmtUsd,
  esc,
  isCardCollapsed,
  shortModelLabel,
  modelBandColor,
} from './state.js';
import { tr, collapseBtnHtml } from './i18n.js';

export function buildLimitsCard(d) {
  const lim = getQuotaLimits(d?.quotaLimits);
  const cal = getPoolCal();
  const w5 = d?.limits?.window5h || { totalQuota: 0, byModel: [] };
  const w7 = d?.limits?.window7d || { totalQuota: 0, byModel: [] };

  const byModel = new Map();
  for (const m of (w7.byModel || [])) {
    byModel.set(m.model, { model: m.model, pool: getModelPool(m.model), q5: 0, q7: m.quotaUnits || 0, cost7: m.cost || 0 });
  }
  for (const m of (w5.byModel || [])) {
    const prev = byModel.get(m.model) || { model: m.model, pool: getModelPool(m.model), q5: 0, q7: 0, cost7: 0 };
    prev.q5 = m.quotaUnits || 0;
    byModel.set(m.model, prev);
  }

  const pools = {
    gemini: { label: 'Gemini Models', q5: 0, q7: 0, cost7: 0, rows: [] },
    claude: { label: 'Claude & GPT', q5: 0, q7: 0, cost7: 0, rows: [] },
  };
  for (const r of byModel.values()) {
    const p = pools[r.pool];
    p.q5 += r.q5; p.q7 += r.q7; p.cost7 += r.cost7;
    p.rows.push(r);
  }

  const nowMs = Date.now();
  const resolvedPools = d?.limits?.pools || null;
  const getResolvedWin = (poolKey, winKey) => resolvedPools?.[poolKey]?.[winKey] || null;
  const getEffectiveResetAt = (poolKey, winKey) => {
    const r = getResolvedWin(poolKey, winKey);
    if (r) return Number(r.resetAt || 0);
    const c = cal[poolKey]?.[winKey];
    if (!c?.resetAt) return 0;
    if (nowMs < c.resetAt) return c.resetAt;
    if (winKey === '7d') {
      const winMs = 7 * 24 * 3600000;
      return c.resetAt + (Math.floor((nowMs - c.resetAt) / winMs) + 1) * winMs;
    }
    return 0;
  };
  const calcUsedPct = (poolKey, winKey, used) => {
    const r = getResolvedWin(poolKey, winKey);
    if (r && typeof r.usedPct === 'number') return r.usedPct;
    const total = poolKey === 'claude'
      ? (winKey === '5h' ? (lim.claudeWindow5h || 14) : (lim.claudeWindow7d || 50))
      : (winKey === '5h' ? lim.window5h : lim.window7d);
    const c = cal[poolKey]?.[winKey];
    const active = c && (!c.resetAt || nowMs < c.resetAt) && !(c.usedPct === 100 && used === 0);
    if (active && typeof c.usedPct === 'number' && used >= (c.base || 0)) {
      const delta = total > 0 ? ((used - c.base) / total) * 100 : 0;
      return Math.max(0, Math.min(100, Math.round((c.usedPct + delta) * 10) / 10));
    }
    const usedPct = total > 0 ? (used / total) * 100 : 0;
    return Math.max(0, Math.min(100, Math.round(usedPct * 10) / 10));
  };

  const calcTimeInfo = (poolKey, winKey) => {
    const resetAt = getEffectiveResetAt(poolKey, winKey);
    if (!resetAt || nowMs >= resetAt) return null;
    const winMs = winKey === '5h' ? 5 * 3600000 : 7 * 24 * 3600000;
    const leftMs = resetAt - nowMs;
    const pct = Math.max(0, Math.min(100, ((winMs - leftMs) / winMs) * 100));
    const totalMin = Math.max(1, Math.round(leftMs / 60000));
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    const dReset = new Date(resetAt);
    const hhmm = dReset.toLocaleTimeString(tr('locale'), { hour: '2-digit', minute: '2-digit', hour12: false });
    const wd = tr('weekdays')[dReset.getDay()] || '';
    const uD = tr('durD'), uH = tr('durH'), uM = tr('durM');
    const dur = days > 0 ? `${days}${uD} ${hours}${uH}` : (hours > 0 ? `${hours}${uH} ${mins}${uM}` : `${mins}${uM}`);
    return { pct, label: days > 0 ? tr('resetsDays', wd, hhmm, dur) : tr('resetsTime', hhmm, dur) };
  };

  const renderQuotaRow = (label, poolKey, winKey, usedUnits) => {
    const r = getResolvedWin(poolKey, winKey);
    const effUsedUnits = r && typeof r.usedQuota === 'number' ? r.usedQuota : usedUnits;
    const usedPct = calcUsedPct(poolKey, winKey, effUsedUnits);
    const t = calcTimeInfo(poolKey, winKey);
    const overPace = Boolean(t && usedPct > t.pct);
    const overCol = usedPct >= 85 ? 'var(--red)' : 'var(--yellow)';
    const baseCol = usedPct >= 85 && !overPace ? 'var(--red)' : 'var(--green)';
    const labelCol = usedPct >= 85 ? 'var(--red)' : (overPace ? 'var(--yellow)' : limitBarColor(usedPct));
    const fillWidth = usedPct > 0 ? Math.max(1.5, usedPct) : 0;
    const baseFillWidth = overPace ? Math.max(0, Math.min(fillWidth, t.pct)) : fillWidth;
    const overFillWidth = overPace ? Math.max(0, fillWidth - t.pct) : 0;
    const reserveHtml = t && t.pct > fillWidth + 0.5
      ? `<div class="bar-pace-reserve" style="left:${fillWidth.toFixed(1)}%;width:${Math.max(0, t.pct - fillWidth).toFixed(1)}%"></div>`
      : '';
    const overHtml = overFillWidth > 0
      ? `<div class="bar-pace-over" style="left:${t.pct.toFixed(1)}%;width:${overFillWidth.toFixed(1)}%;background:${overCol}" title="${esc(tr('windowTimeTip', t.pct.toFixed(0)))}"></div>`
      : '';
    const rightText = t ? t.label : (usedPct === 0 ? tr('windowNotStarted') : `${fmtQuota(effUsedUnits)} ${tr('quotaUnits')}`);
    const rowTip = winKey === '5h' ? tr('pool5hTip') : tr('pool7dTip');
    return `
      <div class="bar-wrap" style="margin-bottom:8px" title="${esc(rowTip)}">
        <div class="bar-label">
          <span><strong>${esc(label)}</strong> <span style="margin-left:6px;color:${labelCol};font-weight:700">${usedPct.toFixed(0)}%</span></span>
          <span class="muted">${esc(rightText)}</span>
        </div>
        <div class="bar-track">
          ${reserveHtml}
          ${baseFillWidth > 0 ? `<div class="bar-fill" style="position:relative;z-index:1;width:${baseFillWidth.toFixed(1)}%;background:${baseCol}"></div>` : ''}
          ${overHtml}
          ${t ? `<div class="bar-time-mark" style="left:${t.pct.toFixed(1)}%" title="${esc(tr('windowTimeTip', t.pct.toFixed(0)))}"></div>` : ''}
        </div>
      </div>`;
  };

  const isDetailed = ui.uiMode === 'detailed';
  const allRows = [...pools.gemini.rows, ...pools.claude.rows].sort((a, b) => (b.q5 + b.q7) - (a.q5 + a.q7));
  const allRowsHtml = allRows.length > 0
    ? allRows.map((r) => `
        <tr>
          <td title="${esc(r.model)}"><span class="model-cell"><span class="model-dot" style="background:${modelBandColor(shortModelLabel(r.model))}"></span>${esc(r.model)}</span></td>
          <td class="num">${fmtQuota(r.q5)} ${esc(tr('quotaUnits'))}</td>
          <td class="num">${fmtQuota(r.q7)} ${esc(tr('quotaUnits'))}</td>
          <td class="num">${fmtUsd(r.cost7)}</td>
        </tr>`).join('')
    : `<tr><td colspan="4" class="muted">${esc(tr('noActivity7d'))}</td></tr>`;

  const gLeft5 = Math.max(0, Math.min(100, Math.round(100 - calcUsedPct('gemini', '5h', pools.gemini.q5))));
  const gLeft7 = Math.max(0, Math.min(100, Math.round(100 - calcUsedPct('gemini', '7d', pools.gemini.q7))));
  const cLeft5 = Math.max(0, Math.min(100, Math.round(100 - calcUsedPct('claude', '5h', pools.claude.q5))));
  const cLeft7 = Math.max(0, Math.min(100, Math.round(100 - calcUsedPct('claude', '7d', pools.claude.q7))));
  const fmtCalDur = (poolKey, winKey) => {
    const resetAt = getEffectiveResetAt(poolKey, winKey);
    if (!resetAt || nowMs >= resetAt) return '';
    const totalMin = Math.max(1, Math.round((resetAt - nowMs) / 60000));
    const d = Math.floor(totalMin / 1440), h = Math.floor((totalMin % 1440) / 60), m = totalMin % 60;
    const uD = tr('durD'), uH = tr('durH'), uM = tr('durM');
    return d > 0 ? `${d}${uD} ${h}${uH}` : (h > 0 ? `${h}${uH} ${m}${uM}` : `${m}${uM}`);
  };
  const durInputHtml = (id, poolKey, winKey, placeholder) => {
    const val = fmtCalDur(poolKey, winKey);
    const origReset = getEffectiveResetAt(poolKey, winKey);
    return `<input id="${id}" class="limit-input" style="width:68px" type="text" placeholder="${esc(placeholder)}" value="${esc(val)}" data-orig-val="${esc(val)}" data-orig-reset="${origReset || 0}" />`;
  };

  const detectedPlan = (() => {
    const w7 = Number(lim.window7d || 1000);
    if (Math.abs(w7 - 1000) / 1000 <= 0.25) return 'pro';
    if (Math.abs(w7 - 5000) / 5000 <= 0.25) return 'ultra5';
    if (Math.abs(w7 - 20000) / 20000 <= 0.25) return 'ultra20';
    return 'custom';
  })();
  const planBtnStyle = (id) => (detectedPlan === id ? 'style="border-color:var(--accent);color:var(--text);font-weight:700"' : '');

  const cfgHtml = ui.showLimitCfg ? `
    <div class="limit-cfg" style="flex-direction:column;align-items:stretch;gap:6px">
      <div style="font-size:1.1rem;color:var(--muted)">${tr('calHint')}</div>
      <div style="font-size:1.1rem;font-weight:700;color:var(--text)">${esc(tr('calGemini'))}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <label style="min-width:84px">${esc(tr('calWeekly'))}</label>
        <label><input id="cal-gem-7d" class="limit-input" type="number" min="0" max="100" value="${gLeft7}" /> ${esc(tr('calLeft'))}</label>
        <label>${esc(tr('calResetsIn'))} ${durInputHtml('cal-gem-7d-t', 'gemini', '7d', `1${tr('durD')} 18${tr('durH')}`)}</label>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <label style="min-width:84px">${esc(tr('cal5h'))}</label>
        <label><input id="cal-gem-5h" class="limit-input" type="number" min="0" max="100" value="${gLeft5}" /> ${esc(tr('calLeft'))}</label>
        <label>${esc(tr('calResetsIn'))} ${durInputHtml('cal-gem-5h-t', 'gemini', '5h', `4${tr('durH')} 43${tr('durM')}`)}</label>
      </div>
      <div style="font-size:1.1rem;font-weight:700;color:var(--text);margin-top:2px">${esc(tr('calClaude'))}</div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <label style="min-width:84px">${esc(tr('calWeekly'))}</label>
        <label><input id="cal-cl-7d" class="limit-input" type="number" min="0" max="100" value="${cLeft7}" /> ${esc(tr('calLeft'))}</label>
        <label>${esc(tr('calResetsIn'))} ${durInputHtml('cal-cl-7d-t', 'claude', '7d', '—')}</label>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <label style="min-width:84px">${esc(tr('cal5h'))}</label>
        <label><input id="cal-cl-5h" class="limit-input" type="number" min="0" max="100" value="${cLeft5}" /> ${esc(tr('calLeft'))}</label>
        <label>${esc(tr('calResetsIn'))} ${durInputHtml('cal-cl-5h-t', 'claude', '5h', '—')}</label>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;border-top:1px solid var(--border);padding-top:6px;margin-top:2px" title="${esc(tr('calPoolCapTip'))}">
        <span style="font-size:1.05rem;color:var(--muted)">${esc(tr('calPoolCap'))}</span>
        <button type="button" class="cfg-btn cal-plan-btn" data-plan="pro" ${planBtnStyle('pro')}>${esc(tr('calPlanPro'))}</button>
        <button type="button" class="cfg-btn cal-plan-btn" data-plan="ultra5" ${planBtnStyle('ultra5')}>${esc(tr('calPlanUltra5'))}</button>
        <button type="button" class="cfg-btn cal-plan-btn" data-plan="ultra20" ${planBtnStyle('ultra20')}>${esc(tr('calPlanUltra20'))}</button>
      </div>
      <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;font-size:1.05rem">
        <label>Gem 5ч <input id="cal-lim-g5" class="limit-input" style="width:52px" type="number" min="1" step="any" value="${lim.window5h}" /></label>
        <label>7д <input id="cal-lim-g7" class="limit-input" style="width:58px" type="number" min="1" step="any" value="${lim.window7d}" /></label>
        <label>Cl 5ч <input id="cal-lim-c5" class="limit-input" style="width:46px" type="number" min="1" step="any" value="${lim.claudeWindow5h || 14}" /></label>
        <label>7д <input id="cal-lim-c7" class="limit-input" style="width:52px" type="number" min="1" step="any" value="${lim.claudeWindow7d || 50}" /></label>
        <button type="button" class="cfg-btn" id="btn-cal-apply" style="margin-left:auto;color:var(--text);border-color:var(--accent)">${esc(tr('calApply'))}</button>
      </div>
    </div>` : '';

  const detailsHtml = isDetailed ? `
    <details class="quota-details">
      <summary>${esc(tr('quotaDetails7d', fmtUsd(w7.totalCost || 0)))}</summary>
      <table style="margin-top:6px">
        <thead>
          <tr><th>${esc(tr('thModel'))}</th><th class="num" title="${esc(tr('thQuotaUnitsTip'))}">${esc(tr('th5h'))}</th><th class="num" title="${esc(tr('thQuotaUnitsTip'))}">${esc(tr('th7d'))}</th><th class="num" title="${esc(tr('thCostTip'))}">${esc(tr('thUsd7d'))}</th></tr>
        </thead>
        <tbody>${allRowsHtml}</tbody>
      </table>
    </details>` : '';

  const isCodexAgent = (d?.agent || ui.lastChatData?.agent) === 'codex';
  const quotaRowsHtml = isCodexAgent
    ? `${renderQuotaRow(tr('poolCodex5h'), 'claude', '5h', pools.claude.q5)}${renderQuotaRow(tr('poolCodex7d'), 'claude', '7d', pools.claude.q7)}`
    : `${renderQuotaRow(tr('poolGemini5h'), 'gemini', '5h', pools.gemini.q5)}${renderQuotaRow(tr('poolGemini7d'), 'gemini', '7d', pools.gemini.q7)}${renderQuotaRow(tr('poolClaude5h'), 'claude', '5h', pools.claude.q5)}${renderQuotaRow(tr('poolClaude7d'), 'claude', '7d', pools.claude.q7)}`;

  return `
    <div class="card${isCardCollapsed('limits') ? ' is-collapsed' : ''}" data-card-id="limits">
      <div class="card-head" style="margin-bottom:8px">
        <div class="card-title">${esc(tr('limitsTitle'))} <span class="title-pill">${esc(tr('limitsPill'))}</span></div>
        <div class="ctrl-group">
          ${isCodexAgent ? '' : `<button type="button" class="cfg-btn" id="btn-limit-cfg">${esc(tr('btnCal'))}</button>`}
          ${collapseBtnHtml('limits')}
        </div>
      </div>
      <div class="card-body">${cfgHtml}${quotaRowsHtml}${detailsHtml}</div>
    </div>
  `;
}

export function bindLimitsCard(d) {
  const cfgBtn = document.getElementById('btn-limit-cfg');
  if (cfgBtn) {
    cfgBtn.addEventListener('click', () => {
      ui.showLimitCfg = !ui.showLimitCfg;
      if (ui.activeTab === 'chat' && ui.lastChatData) ui.onRenderChat(ui.lastChatData);
      else if (ui.lastTodayData) ui.onRenderToday(ui.lastTodayData);
    });
  }
  const PLAN_PRESETS = {
    pro: { g5: 150, g7: 1000, c5: 14, c7: 50 },
    ultra5: { g5: 750, g7: 5000, c5: 70, c7: 250 },
    ultra20: { g5: 3000, g7: 20000, c5: 280, c7: 1000 },
  };
  document.querySelectorAll('.cal-plan-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = PLAN_PRESETS[btn.dataset.plan];
      if (!p) return;
      const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
      setVal('cal-lim-g5', p.g5);
      setVal('cal-lim-g7', p.g7);
      setVal('cal-lim-c5', p.c5);
      setVal('cal-lim-c7', p.c7);
    });
  });

  const calApplyBtn = document.getElementById('btn-cal-apply');
  if (calApplyBtn) {
    calApplyBtn.addEventListener('click', () => {
      const clampPct = (v) => {
        const s = String(v ?? '').trim();
        if (s === '') return 100;
        const n = Number(s);
        return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 100;
      };
      const parseDurMs = (id, maxMs) => {
        const s = String(document.getElementById(id)?.value || '').trim().toLowerCase();
        if (!s) return 0;
        const dm = s.match(/(\d+(?:[.,]\d+)?)\s*(d|д)/);
        const hm = s.match(/(\d+(?:[.,]\d+)?)\s*(h|ч)/);
        const mm = s.match(/(\d+(?:[.,]\d+)?)\s*(m|м)/);
        let ms = 0;
        if (dm || hm || mm) {
          ms = ((dm ? Number(dm[1].replace(',', '.')) : 0) * 24 * 3600 + (hm ? Number(hm[1].replace(',', '.')) : 0) * 3600 + (mm ? Number(mm[1].replace(',', '.')) : 0) * 60) * 1000;
        } else {
          const plain = Number(s.replace(',', '.'));
          if (Number.isFinite(plain) && plain > 0) ms = plain * 3600000;
        }
        return Number.isFinite(ms) && ms > 0 ? Math.min(ms, maxMs) : 0;
      };
      const nowSaveMs = Date.now();
      const toResetAt = (id, maxMs) => {
        const el = document.getElementById(id);
        const rawVal = String(el?.value || '').trim();
        const origVal = String(el?.dataset?.origVal || '').trim();
        const origReset = Number(el?.dataset?.origReset || 0);
        if (rawVal !== '' && rawVal === origVal && origReset > nowSaveMs) return origReset;
        const ms = parseDurMs(id, maxMs);
        return ms > 0 ? nowSaveMs + ms : 0;
      };
      const sumPool = (poolKey, arr) => (arr || []).reduce((s, m) => s + (getModelPool(m.model) === poolKey ? (m.quotaUnits || 0) : 0), 0);
      const w5List = d?.limits?.window5h?.byModel || [];
      const w7List = d?.limits?.window7d?.byModel || [];
      const MS_5H = 5 * 3600000, MS_7D = 7 * 24 * 3600000;
      const parsePosNum = (id, fallback) => {
        const n = Number(document.getElementById(id)?.value);
        return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : fallback;
      };
      const curLim = getQuotaLimits(d?.quotaLimits);
      const cal = getPoolCal();
      const resolvedPools = d?.limits?.pools || null;
      const getResolvedWin = (poolKey, winKey) => resolvedPools?.[poolKey]?.[winKey] || null;
      const userEditedLim =
        parsePosNum('cal-lim-g5', curLim.window5h) !== curLim.window5h ||
        parsePosNum('cal-lim-g7', curLim.window7d) !== curLim.window7d ||
        parsePosNum('cal-lim-c5', curLim.claudeWindow5h || 14) !== (curLim.claudeWindow5h || 14) ||
        parsePosNum('cal-lim-c7', curLim.claudeWindow7d || 50) !== (curLim.claudeWindow7d || 50);

      const inferLimitIfSameWin = (poolKey, winKey, newUsedPct, fallbackLim) => {
        if (userEditedLim) return fallbackLim;
        const prev = cal?.[poolKey]?.[winKey];
        const resolvedCur = getResolvedWin(poolKey, winKey);
        if (!prev || !prev.resetAt || nowSaveMs >= prev.resetAt || !prev.calibratedAt) return fallbackLim;
        const deltaPct = newUsedPct - Number(prev.usedPct || 0);
        if (deltaPct < 3) return fallbackLim;
        const curUsedPct = Number(resolvedCur?.usedPct);
        const estDeltaPct = Number.isFinite(curUsedPct) ? curUsedPct - Number(prev.usedPct || 0) : 0;
        if (estDeltaPct <= 0) return fallbackLim;
        const deltaQuota = (estDeltaPct / 100) * fallbackLim;
        const inferred = Math.round((deltaQuota / (deltaPct / 100)) * 10) / 10;
        return inferred >= 5 && inferred <= 50000 ? inferred : fallbackLim;
      };

      const g5Used = 100 - clampPct(document.getElementById('cal-gem-5h')?.value);
      const g7Used = 100 - clampPct(document.getElementById('cal-gem-7d')?.value);
      const c5Used = 100 - clampPct(document.getElementById('cal-cl-5h')?.value);
      const c7Used = 100 - clampPct(document.getElementById('cal-cl-7d')?.value);

      let nextG5 = inferLimitIfSameWin('gemini', '5h', g5Used, parsePosNum('cal-lim-g5', curLim.window5h || 150));
      const nextG7 = inferLimitIfSameWin('gemini', '7d', g7Used, parsePosNum('cal-lim-g7', curLim.window7d || 1000));
      let nextC5 = inferLimitIfSameWin('claude', '5h', c5Used, parsePosNum('cal-lim-c5', curLim.claudeWindow5h || 14));
      let nextC7 = inferLimitIfSameWin('claude', '7d', c7Used, parsePosNum('cal-lim-c7', curLim.claudeWindow7d || 50));

      // If Gemini window auto-calibrated to a different tier scale (e.g. 5x / 20x), scale uncalibrated pools to match
      if (!userEditedLim && nextG7 !== (curLim.window7d || 1000)) {
        const scale = nextG7 / 1000;
        if (nextG5 === 150) nextG5 = Math.round(150 * scale * 10) / 10;
        if (nextC5 === 14) nextC5 = Math.round(14 * scale * 10) / 10;
        if (nextC7 === 50) nextC7 = Math.round(50 * scale * 10) / 10;
      }

      const nextQuotaLimits = {
        window5h: nextG5,
        window7d: nextG7,
        claudeWindow5h: nextC5,
        claudeWindow7d: nextC7,
      };
      savePoolCal({
        gemini: {
          '5h': { usedPct: g5Used, base: sumPool('gemini', w5List), resetAt: toResetAt('cal-gem-5h-t', MS_5H), calibratedAt: nowSaveMs },
          '7d': { usedPct: g7Used, base: sumPool('gemini', w7List), resetAt: toResetAt('cal-gem-7d-t', MS_7D), calibratedAt: nowSaveMs },
        },
        claude: {
          '5h': { usedPct: c5Used, base: sumPool('claude', w5List), resetAt: toResetAt('cal-cl-5h-t', MS_5H), calibratedAt: nowSaveMs },
          '7d': { usedPct: c7Used, base: sumPool('claude', w7List), resetAt: toResetAt('cal-cl-7d-t', MS_7D), calibratedAt: nowSaveMs },
        },
      }, nextQuotaLimits);
      ui.showLimitCfg = false;
      if (ui.activeTab === 'chat' && ui.lastChatData) ui.onRenderChat(ui.lastChatData);
      else if (ui.lastTodayData) ui.onRenderToday(ui.lastTodayData);
    });
  }
}
