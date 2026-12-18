import { ui, TOKEN_CATS, fmtTokens, fmtUsd, esc, shortModelLabel, modelBandColor } from './state.js';
import { tr, catLabel, fmtTime, fmtTimeSec } from './i18n.js';
import {
  getStepTieredInfo,
  buildTierThresholdSpans,
  buildOverageSegments,
  isCostlyModelSwitch,
  detectCostSpikes,
  detectContextSpikes,
  buildStallSpans,
  msToChartPct,
} from './chart-burn.js';

export function buildPlotPoints(timeline, mode) {
  if (mode === 'step' || mode === false) return timeline;
  const acc = { win: 0, cache: 0, inpCacheRebuild: 0, inpCode: 0, inpDocs: 0, inpTerm: 0, inpUser: 0, outAnswer: 0, outText: 0, outTools: 0, outThink: 0 };
  if (mode === 'win') {
    const winKeys = ['inpCode', 'inpDocs', 'inpTerm', 'inpUser', 'outText', 'outTools', 'outThink'];
    let prevWin = 0;
    return timeline.map((p) => {
      const curWin = Number(p.win || 0);
      if (p.compacted && prevWin > 0) {
        const ratio = curWin > 0 ? Math.min(1, curWin / prevWin) : 0;
        for (const k of winKeys) acc[k] = Math.round(acc[k] * ratio);
      }
      for (const k of winKeys) acc[k] += Number(p[k] || 0);
      if (curWin > 0) {
        const sum = winKeys.reduce((s, k) => s + acc[k], 0);
        if (sum > curWin) {
          const scale = curWin / sum;
          for (const k of winKeys) acc[k] = Math.round(acc[k] * scale);
        }
      }
      if (curWin > 0) prevWin = curWin;
      return { ...p, ...acc, win: curWin, cache: Number(p.cache || 0), inpCacheRebuild: Number(p.inpCacheRebuild || 0), _step: p };
    });
  }
  return timeline.map((p) => {
    for (const k of Object.keys(acc)) acc[k] += Number(p[k] || 0);
    return { ...p, ...acc, _step: p };
  });
}

export function getModelTieredInfo(modelId) {
  return getStepTieredInfo({ modelId });
}

function layoutAbsTicks(ticks, minGap = 11) {
  ticks.sort((a, b) => a.pct - b.pct);
  for (let i = 1; i < ticks.length; i++) {
    if (ticks[i].pct - ticks[i - 1].pct < minGap) ticks[i].pct = ticks[i - 1].pct + minGap;
  }
  if (ticks.length > 0 && ticks[ticks.length - 1].pct > 94) {
    ticks[ticks.length - 1].pct = 94;
    for (let i = ticks.length - 2; i >= 0; i--) {
      if (ticks[i + 1].pct - ticks[i].pct < minGap) ticks[i].pct = ticks[i + 1].pct - minGap;
    }
  }
  return ticks.map((t) =>
    `<span class="y-tick-abs" style="top:${Math.max(6, Math.min(94, t.pct)).toFixed(1)}%;color:${t.color}" title="${esc(t.title)}">${esc(t.label)}</span>`
  ).join('');
}

function subagentBandColor(sp) {
  const key = `${sp.typeName || ''} ${sp.role || ''}`.toLowerCase();
  if (/deepinvestigatorworker|worker/.test(key) && /investigat/.test(key)) return '#38bdf8';
  if (/deepinvestigatorimprovement|improvement/.test(key) && /investigat/.test(key)) return '#2dd4bf';
  if (/deepinvestigator/.test(key)) return '#a78bfa';
  if (/deepcoderworker|deepcoderimprovement/.test(key)) return '#34d399';
  if (/deepcoder/.test(key)) return '#10b981';
  if (/browser/.test(key)) return '#fb923c';
  if (/research/.test(key)) return '#f59e0b';
  return modelBandColor(sp.label);
}

function buildBgRibbonHtml(pts, bgTimeline) {
  window.__bgSpanTips = [];
  if (!Array.isArray(bgTimeline) || bgTimeline.length === 0) return '';
  const tTimes = pts.map((p) => (p.ts ? Date.parse(p.ts) : NaN)).filter(Number.isFinite);
  const tMin = tTimes.length ? Math.min(...tTimes) : 0;
  const tMax = tTimes.length ? Math.max(...tTimes) : 1;
  const span = Math.max(1000, tMax - tMin);

  const bgSpans = [];
  for (const b of bgTimeline) {
    const ms = b.ts ? Date.parse(b.ts) : tMax;
    const lbl = shortModelLabel(b.model);
    const groupKey = `${b.source || 'subagent'}|${b.convId || ''}|${b.model || lbl}`;
    const last = bgSpans[bgSpans.length - 1];
    if (last && last.groupKey === groupKey && Math.abs(ms - last.endMs) <= 20000) {
      last.endMs = Math.max(last.endMs, ms);
      last.steps += 1;
      last.cost += b.stepCost || 0;
      last.inp += (b.inp || 0) + (b.cache || 0);
      last.out += b.out || 0;
      last.webSearch = (last.webSearch || 0) + (b.webSearch || 0);
      if (!last.role && b.role) last.role = b.role;
      if (!last.typeName && b.typeName) last.typeName = b.typeName;
      if (!last.task && b.task) last.task = b.task;
      if (!last.spawnedBy && b.spawnedBy) last.spawnedBy = b.spawnedBy;
      if (!last.callerModel && b.callerModel) last.callerModel = b.callerModel;
      if (!last.toolSummary && b.toolSummary) last.toolSummary = b.toolSummary;
      if ((!last.touchedFiles || !last.touchedFiles.length) && Array.isArray(b.touchedFiles)) last.touchedFiles = b.touchedFiles;
      if (!last.trigger && b.trigger) last.trigger = b.trigger;
    } else {
      bgSpans.push({
        groupKey, label: lbl, fullModel: b.model || lbl, source: b.source || 'subagent',
        role: b.role || '', typeName: b.typeName || '', requestedModel: b.requestedModel || '',
        task: b.task || '', spawnedBy: b.spawnedBy || '', callerModel: b.callerModel || '',
        toolSummary: b.toolSummary || '', touchedFiles: Array.isArray(b.touchedFiles) ? b.touchedFiles : [],
        trigger: b.trigger || null, startMs: ms, endMs: ms, steps: 1,
        cost: b.stepCost || 0, inp: (b.inp || 0) + (b.cache || 0), out: b.out || 0,
        webSearch: b.webSearch || 0,
      });
    }
  }

  const segsHtml = bgSpans.map((sp, idx) => {
    const startPct = msToChartPct(sp.startMs, pts);
    const endPct = msToChartPct(sp.endMs, pts);
    const spanPct = Math.max(0, endPct - startPct);
    const widthPct = Math.max(2.5, Math.min(100, spanPct || 2.5));
    const midPct = (startPct + endPct) / 2;
    const leftPct = Math.max(0, Math.min(100 - widthPct, midPct - widthPct / 2));
    const col = subagentBandColor(sp);
    const barText = sp.typeName || sp.role || sp.label;
    const wsPrefix = sp.webSearch > 0 ? '🌐 ' : '';
    const visText = widthPct >= 14 ? `${wsPrefix}${barText}` : (sp.webSearch > 0 && widthPct >= 2.5 ? '🌐' : '');
    window.__bgSpanTips[idx] = sp;
    return `<div class="bg-seg" tabindex="0" data-bg-idx="${idx}" style="left:${leftPct.toFixed(2)}%;width:${widthPct.toFixed(2)}%;background:${col}38;border:1px solid ${col}88">${esc(visText)}</div>`;
  }).join('');

  return `<div class="bg-ribbon" aria-label="${esc(tr('bgRibbonTitle'))}"><span class="bg-ribbon-lbl">${esc(tr('bgTag'))}</span><div class="bg-ribbon-track">${segsHtml}</div></div>`;
}

export function buildChartBlock(timeline, bgTimeline = []) {
  if (!Array.isArray(timeline) || timeline.length < 2) {
    return `<div class="muted" style="font-size:1.15rem">${esc(tr('need2Steps'))}</div>`;
  }

  const effMode = ui.chartView === 'overview'
    ? 'step'
    : (ui.chartView === 'tokens' && ui.chartMode === 'step' ? 'cum' : (ui.chartView === 'cache' && ui.chartMode === 'win' ? 'step' : ui.chartMode));
  const pts = buildPlotPoints(timeline, effMode);
  const n = pts.length;
  const VW = 1000, VH = 300, padT = 18, padB = 10;
  const plotH = VH - padT - padB;
  const xAt = (i) => (n === 1 ? VW / 2 : (i / (n - 1)) * VW);
  const xPct = (i) => (n === 1 ? 50 : (i / (n - 1)) * 100);

  let series = [], leftMax = 1000, rightMax = 0, rightType = null, rightColor = '#34d399';
  const { spans: tierSpans, distinctThresholds } = buildTierThresholdSpans(pts);
  const maxTierThreshold = distinctThresholds.length > 0 ? distinctThresholds[distinctThresholds.length - 1].threshold : 0;

  if (ui.chartView === 'overview') {
    const rawWin = Math.max(0, ...pts.map((p) => p.win || 0));
    leftMax = Math.max(maxTierThreshold > 0 ? maxTierThreshold * 1.08 : 50000, Math.ceil(rawWin * 1.08));
    rightMax = Math.max(0.02, ...pts.map((p) => p.cumCost || 0));
    rightType = 'usd';
    series = [
      { key: 'win', label: tr('seriesWin'), color: '#38bdf8', width: 2.2, area: 'winGrad', axis: 'left', get: (p) => p.win || 0 },
      { key: 'cost', label: tr('seriesCost'), color: '#34d399', width: 2.0, dash: '5,4', axis: 'right', get: (p) => p.cumCost || 0 },
    ];
  } else if (ui.chartView === 'cache') {
    leftMax = Math.max(10000, Math.ceil(Math.max(0, ...pts.map((p) => p.cache || 0)) * 1.12));
    rightMax = Math.max(1000, Math.ceil(Math.max(0, ...pts.map((p) => p.inpCacheRebuild || 0)) * 1.12));
    rightType = 'tokens';
    rightColor = '#f59e0b';
    series = [
      { key: 'cache', label: tr('seriesCache'), color: '#38bdf8', width: 2.0, area: 'cacheGrad', axis: 'left', get: (p) => p.cache || 0 },
      { key: 'inpCacheRebuild', label: tr('seriesRebuild'), color: '#f59e0b', width: 2.5, area: 'rebuildGrad', axis: 'right', get: (p) => p.inpCacheRebuild || 0 },
    ];
  } else {
    const activeCats = TOKEN_CATS.filter((c) => ui.visibleCats[c.key]);
    let rawMax = 0;
    for (const p of pts) for (const c of activeCats) rawMax = Math.max(rawMax, Number(p[c.key] || 0));
    leftMax = Math.max(1000, Math.ceil(rawMax * 1.12));
    series = activeCats.map((c) => ({ key: c.key, label: catLabel(c), color: c.color, width: 1.9, axis: 'left', get: (p) => p[c.key] || 0 }));
  }

  const yLeft = (v) => padT + plotH - (Math.max(0, v) / leftMax) * plotH;
  const yRight = (v) => padT + plotH - (Math.max(0, v) / (rightMax || 1)) * plotH;
  const makePath = (getter, yFn) => pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yFn(getter(p)).toFixed(1)}`).join(' ');

  const hGridSvg = ui.chartView === 'overview' ? '' : [0.25, 0.5, 0.75].map((r) =>
    `<line x1="0" y1="${(padT + plotH * r).toFixed(1)}" x2="${VW}" y2="${(padT + plotH * r).toFixed(1)}" stroke="rgba(255,255,255,0.06)" stroke-width="1" vector-effect="non-scaling-stroke" />`
  ).join('');

  let threshSvg = '';
  const peakWin = ui.chartView === 'overview' ? Math.max(0, ...pts.map((p) => p.win || 0)) : 0;
  const curWinVal = ui.chartView === 'overview' ? (pts[n - 1]?.win || 0) : 0;
  const showPeakLine = ui.chartView === 'overview' && peakWin > 0 && Math.abs(yLeft(peakWin) - yLeft(curWinVal)) > 6;
  if (ui.chartView === 'overview') {
    for (const sp of tierSpans) {
      if (sp.threshold > leftMax) continue;
      const y = yLeft(sp.threshold);
      const x1 = sp.start === 0 ? 0 : xAt(sp.start);
      const x2 = sp.end === n - 1 ? VW : xAt(sp.end + 1);
      threshSvg += `<line x1="${x1.toFixed(1)}" y1="${y.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#ef4444" stroke-opacity="0.78" stroke-width="1.3" stroke-dasharray="5,4" vector-effect="non-scaling-stroke" />`;
    }
    if (showPeakLine) {
      const yPeak = yLeft(peakWin);
      threshSvg += `<line x1="0" y1="${yPeak.toFixed(1)}" x2="${VW}" y2="${yPeak.toFixed(1)}" stroke="#94a3b8" stroke-opacity="0.65" stroke-width="1.2" stroke-dasharray="4,4" vector-effect="non-scaling-stroke" />`;
    }
    if (curWinVal > 0) {
      const yCur = yLeft(curWinVal);
      threshSvg += `<line x1="0" y1="${yCur.toFixed(1)}" x2="${VW}" y2="${yCur.toFixed(1)}" stroke="#38bdf8" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="4,4" vector-effect="non-scaling-stroke" />`;
    }
  }

  let eventLinesSvg = '', eventTagsHtml = '';
  const swEvents = [];
  const hotSwEvents = [];
  const cpEvents = [];
  pts.forEach((p, i) => {
    if (!p.switched && !p.compacted) return;
    const x = xAt(i).toFixed(1), pctVal = xPct(i);
    if (p.switched) {
      const hot = isCostlyModelSwitch(p);
      const rebuildUsd = Number(p.cacheRebuildUsd || 0);
      if (hot) {
        eventLinesSvg += `<line x1="${x}" y1="0" x2="${x}" y2="${VH}" stroke="#f97316" stroke-opacity="0.7" stroke-width="1.3" stroke-dasharray="3,3" vector-effect="non-scaling-stroke" />`;
        hotSwEvents.push({ pctVal, step: i + 1, label: shortModelLabel(p.model), rebuildUsd });
      } else {
        eventLinesSvg += `<line x1="${x}" y1="0" x2="${x}" y2="${VH}" stroke="#c084fc" stroke-opacity="0.45" stroke-width="1" stroke-dasharray="3,3" vector-effect="non-scaling-stroke" />`;
        swEvents.push({ pctVal, step: i + 1, label: shortModelLabel(p.model) });
      }
    }
    if (p.compacted) {
      const prevWin = i > 0 ? (timeline[i - 1]?.win || 0) : 0;
      const curWin = timeline[i]?.win || 0;
      const savedWin = prevWin > curWin ? prevWin - curWin : 0;
      const cpTitle = savedWin > 0 ? `/compact (#${i + 1}): ${fmtTokens(prevWin)} → ${fmtTokens(curWin)} (−${fmtTokens(savedWin)})` : `/compact (#${i + 1})`;
      eventLinesSvg += `<line x1="${x}" y1="0" x2="${x}" y2="${VH}" stroke="#2dd4bf" stroke-opacity="0.6" stroke-width="1.2" stroke-dasharray="3,3" vector-effect="non-scaling-stroke" />`;
      cpEvents.push({ pctVal, title: cpTitle });
    }
  });
  const clusterEvents = (evts, minGapPct = 3.5) => {
    const out = [];
    for (const ev of evts) {
      const prev = out[out.length - 1];
      if (prev && Math.abs(ev.pctVal - prev.pctVal) < minGapPct) {
        prev.items.push(ev);
      } else {
        out.push({ pctVal: ev.pctVal, items: [ev] });
      }
    }
    return out;
  };
  for (const cl of clusterEvents(swEvents)) {
    const pct = Math.max(1.5, Math.min(98.5, cl.pctVal)).toFixed(2);
    const tip = cl.items.map((e) => `#${e.step} → ${e.label}`).join('\n');
    const txt = cl.items.length > 1 ? `⚡×${cl.items.length}` : '⚡';
    eventTagsHtml += `<span class="event-tag sw" style="left:${pct}%" title="${esc(tip)}">${txt}</span>`;
  }
  for (const cl of clusterEvents(hotSwEvents)) {
    const pct = Math.max(1.5, Math.min(98.5, cl.pctVal)).toFixed(2);
    const tip = cl.items.map((e) => tr('hotSwitchTip', e.step, e.label, e.rebuildUsd >= 0.005 ? fmtUsd(e.rebuildUsd) : '')).join('\n');
    const txt = cl.items.length > 1 ? `🔥⚡×${cl.items.length}` : '🔥⚡';
    eventTagsHtml += `<span class="event-tag sw-hot" style="left:${pct}%" title="${esc(tip)}">${txt}</span>`;
  }
  for (const cl of clusterEvents(cpEvents)) {
    const pct = Math.max(1.5, Math.min(98.5, cl.pctVal)).toFixed(2);
    const tip = cl.items.map((e) => e.title).join('\n');
    const txt = cl.items.length > 1 ? `✂×${cl.items.length}` : '✂';
    eventTagsHtml += `<span class="event-tag cp" style="left:${pct}%" title="${esc(tip)}">${txt}</span>`;
  }

  const wsRaw = [];
  pts.forEach((p, i) => {
    if ((p.webSearch || 0) > 0) wsRaw.push({ pctVal: xPct(i), count: p.webSearch });
  });
  for (const b of bgTimeline || []) {
    if ((b.webSearch || 0) > 0) {
      const ms = b.ts ? Date.parse(b.ts) : NaN;
      const pctVal = Number.isFinite(ms) ? msToChartPct(ms, pts) : 100;
      wsRaw.push({ pctVal, count: b.webSearch });
    }
  }
  wsRaw.sort((a, b) => a.pctVal - b.pctVal);
  const wsMerged = [];
  for (const w of wsRaw) {
    const prev = wsMerged[wsMerged.length - 1];
    if (prev && Math.abs(w.pctVal - prev.pctVal) < 2.5) prev.count += w.count;
    else wsMerged.push({ ...w });
  }
  for (const w of wsMerged) {
    const x = ((w.pctVal / 100) * VW).toFixed(1);
    const pct = Math.max(1.5, Math.min(98.5, w.pctVal)).toFixed(2);
    eventLinesSvg += `<line x1="${x}" y1="0" x2="${x}" y2="${VH}" stroke="#fbbf24" stroke-opacity="0.55" stroke-width="1.2" stroke-dasharray="3,3" vector-effect="non-scaling-stroke" />`;
    eventTagsHtml += `<span class="event-tag ws" style="left:${pct}%" title="${esc(tr('webSearchTip', w.count))}">🌐</span>`;
  }

  let pathsSvg = '';
  for (const s of series) {
    const d = makePath(s.get, s.axis === 'right' ? yRight : yLeft);
    if (s.area) {
      pathsSvg += `<path d="${d} L${xAt(n - 1).toFixed(1)},${(padT + plotH).toFixed(1)} L${xAt(0).toFixed(1)},${(padT + plotH).toFixed(1)} Z" fill="url(#${s.area})" />`;
    }
    const dash = s.dash ? ` stroke-dasharray="${s.dash}"` : '';
    pathsSvg += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width}" stroke-linecap="round" stroke-linejoin="round"${dash} vector-effect="non-scaling-stroke" />`;
  }

  let hasOverage = false;
  if (ui.chartView === 'overview') {
    const overage = buildOverageSegments(pts, xAt, yLeft, VW);
    hasOverage = overage.hasOverage;
    for (const fd of overage.fillPaths) {
      pathsSvg += `<path d="${fd}" fill="url(#overageGrad)" />`;
    }
    for (const sd of overage.strokePaths) {
      pathsSvg += `<path d="${sd}" fill="none" stroke="#ef4444" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />`;
    }

    const reasonLabelFor = (cs) => {
      if (cs.reason === 'overpay') return tr('costSpikeReasonOverpay', cs.tierMult > 1 ? cs.tierMult : 2);
      if (cs.reason === 'rebuild') return tr('costSpikeReasonRebuild');
      if (cs.reason === 'spike') return tr('costSpikeReasonSpike');
      return tr('costSpikeReasonHeavy');
    };
    for (const cs of detectCostSpikes(pts)) {
      const leftPct = Math.max(1, Math.min(99, xPct(cs.i))).toFixed(2);
      const topPct = Math.max(4, Math.min(96, (yRight(cs.cumCost) / VH) * 100)).toFixed(2);
      const tip = tr('costSpikeTip', cs.i + 1, fmtUsd(cs.stepCost), reasonLabelFor(cs));
      const hotCls = cs.reason === 'overpay' ? ' is-crit' : '';
      eventTagsHtml += `<span class="burn-dot${hotCls}" style="left:${leftPct}%;top:${topPct}%" title="${esc(tip)}"></span>`;
    }
    for (const sp of detectContextSpikes(pts)) {
      const leftPct = Math.max(1, Math.min(99, xPct(sp.i))).toFixed(2);
      const topPct = Math.max(4, Math.min(96, (yLeft(sp.win) / VH) * 100)).toFixed(2);
      const tip = tr('ctxSpikeTip', sp.i + 1, fmtTokens(sp.delta));
      eventTagsHtml += `<span class="ctx-spike" style="left:${leftPct}%;top:${topPct}%" title="${esc(tip)}">▲</span>`;
    }
  }

  let legendHtml = '', legendClass = 'chart-legend';
  if (ui.chartView === 'tokens') {
    legendClass = 'chart-legend grouped';
    const inSum = timeline.reduce((s, p) => s + Number(p.inp || 0), 0);
    const outSum = timeline.reduce((s, p) => s + Number(p.out || 0), 0);
    const mkBtn = (c) => `<button type="button" class="leg-btn${ui.visibleCats[c.key] ? '' : ' off'}" data-cat="${c.key}"><span class="leg-line" style="background:${c.color}"></span>${esc(catLabel(c))}</button>`;
    legendHtml =
      `<div class="legend-row"><span class="legend-row-lbl">${esc(tr('legIn'))} · ${fmtTokens(inSum)}</span>${TOKEN_CATS.filter((c) => c.dir === 'in').map(mkBtn).join('')}</div>` +
      `<div class="legend-row"><span class="legend-row-lbl">${esc(tr('legOut'))} · ${fmtTokens(outSum)}</span>${TOKEN_CATS.filter((c) => c.dir === 'out').map(mkBtn).join('')}</div>`;
  } else {
    const maxOverMult = distinctThresholds.length > 0 ? Math.max(...distinctThresholds.map((d) => d.mult)) : 2;
    const overageLeg = hasOverage ? `<span class="leg-static" style="color:#ef4444"><span class="leg-line" style="background:#ef4444"></span>${esc(tr('legOverage', maxOverMult))}</span>` : '';
    const hotSwLeg = hotSwEvents.length > 0 ? `<span class="leg-static" style="color:#f97316">${esc(tr('legHotSwitch'))}</span>` : '';
    const wsLeg = wsMerged.length > 0 ? `<span class="leg-static" style="color:#fbbf24">${esc(tr('legWebSearch'))}</span>` : '';
    legendHtml = series.map((s) => `<span class="leg-static"><span class="leg-line" style="background:${s.color}"></span>${esc(s.label)}</span>`).join('') +
      `${overageLeg}<span class="leg-static" style="color:#c084fc">${esc(tr('legSwitch'))}</span>${hotSwLeg}<span class="leg-static" style="color:#2dd4bf">${esc(tr('legCompact'))}</span>${wsLeg}`;
  }

  const segments = [];
  for (let i = 0; i < n; i++) {
    const lbl = shortModelLabel(pts[i].model);
    if (segments.length > 0 && segments[segments.length - 1].label === lbl) {
      segments[segments.length - 1].count++; segments[segments.length - 1].end = i;
    } else segments.push({ label: lbl, start: i, end: i, count: 1 });
  }
  const ribbonHtml = segments.map((seg, idx) => {
    const leftPct = idx === 0 ? 0 : xPct(seg.start);
    const rightPct = idx === segments.length - 1 ? 100 : xPct(segments[idx + 1].start);
    const pct = Math.max(0, rightPct - leftPct);
    const col = modelBandColor(seg.label);
    const leftGap = idx === 0 ? 0 : 1;
    const rightGap = idx === segments.length - 1 ? 0 : 1;
    const posStyle = leftPct >= 99.5 && pct < 1.5
      ? 'right:0;width:4px'
      : `left:${leftGap ? `calc(${leftPct.toFixed(2)}% + ${leftGap}px)` : '0%'};width:${(leftGap + rightGap) ? `calc(${pct.toFixed(2)}% - ${leftGap + rightGap}px)` : `${pct.toFixed(2)}%`};min-width:2px`;
    return `<div class="ribbon-seg" style="${posStyle};background:${col}28;border:1px solid ${col}66" title="${esc(tr('ribbonTip', seg.label, seg.start + 1, seg.end + 1))}">${pct >= 14 ? esc(seg.label) : ''}</div>`;
  }).join('');

  const stallTicksHtml = buildStallSpans(pts).map((st) => {
    const leftPct = xPct(st.start);
    const rightPct = st.end === n - 1 ? 100 : xPct(st.end + 1);
    const widthPct = Math.max(0.8, rightPct - leftPct);
    const tip = st.kind === 'error'
      ? tr('stallErrTip', st.start + 1, st.end + 1, st.count)
      : tr('stallReworkTip', st.start + 1, st.end + 1, st.count);
    return `<span class="ribbon-stall is-${st.kind}" style="left:${leftPct.toFixed(2)}%;width:${widthPct.toFixed(2)}%" title="${esc(tip)}"></span>`;
  }).join('');

  let leftAxisHtml = '';
  if (ui.chartView === 'overview') {
    const leftTicks = [{ label: fmtTokens(curWinVal), pct: Math.max(6, Math.min(94, (yLeft(curWinVal) / VH) * 100)), color: '#38bdf8', title: tr('tickCurWin') }];
    if (showPeakLine) leftTicks.push({ label: fmtTokens(peakWin), pct: Math.max(6, Math.min(94, (yLeft(peakWin) / VH) * 100)), color: '#94a3b8', title: tr('tickPeakWin') });
    for (const dt of distinctThresholds) {
      if (dt.threshold <= leftMax) {
        leftTicks.push({ label: fmtTokens(dt.threshold), pct: Math.max(6, Math.min(94, (yLeft(dt.threshold) / VH) * 100)), color: '#ef4444', title: tr('tickTier', dt.mult) });
      }
    }
    leftAxisHtml = `<div class="y-axis left">${layoutAbsTicks(leftTicks)}</div>`;
  } else {
    leftAxisHtml = `<div class="y-axis left"><span>${fmtTokens(leftMax)}</span><span>${fmtTokens(leftMax / 2)}</span><span>0</span></div>`;
  }

  const curCost = pts[n - 1]?.cumCost || 0;
  const rightTicks = rightType && ui.chartView === 'overview' ? [{ label: fmtUsd(curCost), pct: Math.max(6, Math.min(94, (yRight(curCost) / VH) * 100)), color: rightColor, title: tr('tickCurCost') }] : [];
  if (ui.chartView === 'overview') {
    for (const dt of distinctThresholds) {
      if (dt.threshold <= leftMax) {
        rightTicks.push({ label: `${dt.mult}x`, pct: Math.max(6, Math.min(94, (yLeft(dt.threshold) / VH) * 100)), color: '#ef4444', title: tr('tickMult', fmtTokens(dt.threshold)) });
      }
    }
  }
  const rightAxisHtml = rightType
    ? ui.chartView === 'overview'
      ? `<div class="y-axis right">${layoutAbsTicks(rightTicks)}</div>`
      : `<div class="y-axis right"><span style="color:${rightColor};font-weight:600">${rightType === 'usd' ? fmtUsd(rightMax) : fmtTokens(rightMax)}</span><span>${rightType === 'usd' ? fmtUsd(rightMax / 2) : fmtTokens(rightMax / 2)}</span><span>0</span></div>`
    : '';

  return `
    <div class="${legendClass}">${legendHtml}</div>
    <div class="chart-shell">
      ${leftAxisHtml}
      <div class="plot-col">
        <div class="plot-box" id="plot-box">
          <svg class="plot-svg" viewBox="0 0 ${VW} ${VH}" preserveAspectRatio="none">
            <defs>
              <linearGradient id="winGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38bdf8" stop-opacity="0.22" /><stop offset="100%" stop-color="#38bdf8" stop-opacity="0.01" /></linearGradient>
              <linearGradient id="overageGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#ef4444" stop-opacity="0.48" /><stop offset="100%" stop-color="#ef4444" stop-opacity="0.16" /></linearGradient>
              <linearGradient id="cacheGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#38bdf8" stop-opacity="0.20" /><stop offset="100%" stop-color="#38bdf8" stop-opacity="0.01" /></linearGradient>
              <linearGradient id="rebuildGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#f59e0b" stop-opacity="0.28" /><stop offset="100%" stop-color="#f59e0b" stop-opacity="0.02" /></linearGradient>
            </defs>
            ${hGridSvg}${threshSvg}${eventLinesSvg}${pathsSvg}
          </svg>
          <div class="event-layer">${eventTagsHtml}</div>
          <div class="hover-cursor" id="hover-cursor"></div>
        </div>
        <div class="model-ribbon">${ribbonHtml}${stallTicksHtml}</div>
        ${buildBgRibbonHtml(pts, bgTimeline)}
        ${(() => {
          const midIdx = Math.floor(n / 2);
          const t0 = fmtTime(pts[0].ts);
          const tMid = fmtTime(pts[midIdx].ts);
          const tEnd = fmtTime(pts[n - 1].ts);
          const sameMinute = Boolean(t0 && t0 === tEnd);
          const s0 = sameMinute ? fmtTimeSec(pts[0].ts) : t0;
          const sMid = sameMinute ? fmtTimeSec(pts[midIdx].ts) : tMid;
          const sEnd = sameMinute ? fmtTimeSec(pts[n - 1].ts) : tEnd;
          const useSteps = !s0 || (sameMinute && s0 === sEnd);
          const x0 = useSteps ? '#1' : s0;
          const xM = useSteps ? `#${midIdx + 1}` : (sMid || `#${midIdx + 1}`);
          const xE = useSteps ? `#${n}` : (sEnd || `#${n}`);
          return `<div class="x-axis"><span>${esc(x0)}</span><span>${esc(xM)}</span><span>${esc(xE)}</span></div>`;
        })()}
      </div>
      ${rightAxisHtml}
    </div>
    <div class="chart-tip" id="chart-tip"${ui.uiMode === 'minimal' ? ' style="display:none"' : ''}>${ui.uiMode === 'minimal' ? '' : esc(tr('chartHoverHint'))}</div>
  `;
}
