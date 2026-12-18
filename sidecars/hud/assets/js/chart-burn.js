/**
 * Pure geometry and burn-marker detection for the BurnCap Context History chart.
 * Zero DOM dependencies so it can be unit-tested directly in Node.
 */

export function getStepTieredInfo(step) {
  if (step && step.tierMult !== undefined) {
    const mult = Number(step.tierMult) || 1;
    const threshold = Number(step.tierThreshold) || 0;
    return mult > 1 && threshold > 0 ? { threshold, mult } : { threshold: 0, mult: 1 };
  }
  const m = String(step?.modelId || step?.model || '').toLowerCase();
  if (/haiku-5[-.]5/.test(m)) return { threshold: 100000, mult: 5 };
  if (/gpt-5|codex/.test(m)) return { threshold: 272000, mult: 2 };
  if (/qwen-plus/.test(m)) return { threshold: 256000, mult: 2 };
  if (/neon|argon|carbon|3\.1-pro|sonnet-4[-.]5|grok/.test(m)) return { threshold: 200000, mult: 2 };
  return { threshold: 0, mult: 1 };
}

export function buildTierThresholdSpans(pts) {
  const spans = [];
  const distinctMap = new Map();
  for (let i = 0; i < pts.length; i++) {
    const info = getStepTieredInfo(pts[i]);
    if (info.mult <= 1 || info.threshold <= 0) continue;
    const key = `${info.threshold}:${info.mult}`;
    if (!distinctMap.has(key)) distinctMap.set(key, info);
    const prev = spans[spans.length - 1];
    if (prev && prev.end === i - 1 && prev.threshold === info.threshold && prev.mult === info.mult) {
      prev.end = i;
    } else {
      spans.push({ start: i, end: i, threshold: info.threshold, mult: info.mult });
    }
  }
  const distinctThresholds = [...distinctMap.values()].sort((a, b) => a.threshold - b.threshold);
  return { spans, distinctThresholds };
}

export function buildOverageSegments(pts, xAt, yLeft, VW) {
  const n = pts.length;
  if (n < 2) return { fillPaths: [], strokePaths: [], hasOverage: false };

  const infos = pts.map(getStepTieredInfo);
  const fillPaths = [];
  const strokePaths = [];
  let run = [];

  const flushRun = () => {
    if (run.length === 0) return;
    if (run.length === 1) {
      const p = run[0];
      const halfW = Math.max(4, VW / Math.max(20, (n - 1) * 2));
      const xL = Math.max(0, p.x - halfW);
      const xR = Math.min(VW, p.x + halfW);
      fillPaths.push(
        `M${xL.toFixed(1)},${p.yThr.toFixed(1)} L${p.x.toFixed(1)},${p.yWin.toFixed(1)} L${xR.toFixed(1)},${p.yThr.toFixed(1)} Z`
      );
      strokePaths.push(
        `M${xL.toFixed(1)},${p.yThr.toFixed(1)} L${p.x.toFixed(1)},${p.yWin.toFixed(1)} L${xR.toFixed(1)},${p.yThr.toFixed(1)}`
      );
      run = [];
      return;
    }
    const first = run[0];
    const last = run[run.length - 1];
    const topStr = run.map((p) => `L${p.x.toFixed(1)},${p.yWin.toFixed(1)}`).join(' ');
    fillPaths.push(
      `M${first.x.toFixed(1)},${first.yThr.toFixed(1)} ${topStr} L${last.x.toFixed(1)},${last.yThr.toFixed(1)} Z`
    );
    strokePaths.push(
      run.map((p, idx) => `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.yWin.toFixed(1)}`).join(' ')
    );
    run = [];
  };

  for (let i = 0; i < n - 1; i++) {
    const a = infos[i];
    const b = infos[i + 1];
    const w0 = Number(pts[i].win || 0);
    const w1 = Number(pts[i + 1].win || 0);
    const x0 = xAt(i);
    const x1 = xAt(i + 1);

    if (a.mult > 1 && b.mult > 1 && a.threshold === b.threshold) {
      const thr = a.threshold;
      const yThr = yLeft(thr);
      const over0 = w0 > thr;
      const over1 = w1 > thr;

      if (over0 && over1) {
        if (run.length === 0) run.push({ x: x0, yWin: yLeft(w0), yThr });
        run.push({ x: x1, yWin: yLeft(w1), yThr });
      } else if (!over0 && over1) {
        flushRun();
        const t = (thr - w0) / Math.max(1e-9, w1 - w0);
        const xCross = x0 + t * (x1 - x0);
        run.push({ x: xCross, yWin: yThr, yThr });
        run.push({ x: x1, yWin: yLeft(w1), yThr });
      } else if (over0 && !over1) {
        if (run.length === 0) run.push({ x: x0, yWin: yLeft(w0), yThr });
        const t = (w0 - thr) / Math.max(1e-9, w0 - w1);
        const xCross = x0 + t * (x1 - x0);
        run.push({ x: xCross, yWin: yThr, yThr });
        flushRun();
      } else {
        flushRun();
      }
    } else {
      if (a.mult > 1 && w0 > a.threshold) {
        if (run.length === 0) run.push({ x: x0, yWin: yLeft(w0), yThr: yLeft(a.threshold) });
      }
      flushRun();
      if (i + 1 === n - 1 && b.mult > 1 && w1 > b.threshold) {
        run.push({ x: x1, yWin: yLeft(w1), yThr: yLeft(b.threshold) });
      }
    }
  }
  flushRun();

  return { fillPaths, strokePaths, hasOverage: fillPaths.length > 0 };
}

export function isCostlyModelSwitch(step) {
  if (!step || !step.switched) return false;
  if (Number(step.cacheRebuildUsd || 0) >= 0.005) return true;
  return !step.compacted && Number(step.inpCacheRebuild || 0) >= 14000;
}

export function detectCostSpikes(pts, maxCount = 3) {
  const n = pts.length;
  if (n < 2) return [];
  const totalCost = Number(pts[n - 1]?.cumCost || 0);
  if (totalCost < 0.15) return [];
  const minStep = Math.max(0.15, totalCost * 0.12);

  const candidates = [];
  for (let i = 0; i < n; i++) {
    const sc = Number(pts[i].stepCost || 0);
    if (sc >= minStep || sc >= 0.35) {
      let reason = 'heavy';
      if (Number(pts[i].overpayUsd || 0) >= 0.005) reason = 'overpay';
      else if (Number(pts[i].cacheRebuildUsd || 0) >= 0.005) reason = 'rebuild';
      else if (pts[i].inpSpike) reason = 'spike';
      candidates.push({ i, stepCost: sc, cumCost: Number(pts[i].cumCost || 0), reason, tierMult: Number(pts[i].tierMult || getStepTieredInfo(pts[i]).mult || 1) });
    }
  }
  candidates.sort((a, b) => b.stepCost - a.stepCost);

  const picked = [];
  const minGapSteps = Math.max(1, (n - 1) * 0.03);
  for (const c of candidates) {
    if (picked.length >= maxCount) break;
    if (picked.some((p) => Math.abs(p.i - c.i) < minGapSteps)) continue;
    picked.push(c);
  }
  picked.sort((a, b) => a.i - b.i);
  return picked;
}

export function detectContextSpikes(pts, maxCount = 4) {
  const n = pts.length;
  if (n < 2) return [];
  const candidates = [];
  for (let i = 1; i < n; i++) {
    const p = pts[i];
    if (p.compacted) continue;
    const inp = Number(p.inp || 0);
    const delta = Math.max(0, Number(p.win || 0) - Number(pts[i - 1]?.win || 0));
    if (p.inpSpike || inp >= 14000) {
      candidates.push({ i, win: Number(p.win || 0), inp, delta: Math.max(inp, delta) });
    }
  }
  candidates.sort((a, b) => b.delta - a.delta);

  const picked = [];
  const minGapSteps = Math.max(1, (n - 1) * 0.03);
  for (const c of candidates) {
    if (picked.length >= maxCount) break;
    if (picked.some((p) => Math.abs(p.i - c.i) < minGapSteps)) continue;
    picked.push(c);
  }
  picked.sort((a, b) => a.i - b.i);
  return picked;
}

export function buildStallSpans(pts) {
  const spans = [];
  for (let i = 0; i < pts.length; i++) {
    const kind = pts[i].error ? 'error' : (pts[i].rework ? 'rework' : null);
    if (!kind) continue;
    const prev = spans[spans.length - 1];
    if (prev && prev.end === i - 1 && prev.kind === kind) {
      prev.end = i;
      prev.count += 1;
    } else {
      spans.push({ start: i, end: i, kind, count: 1 });
    }
  }
  return spans;
}

/**
 * Maps a wall-clock timestamp (ms) onto the chart's step-index X-axis (0..100%)
 * via piecewise-linear interpolation between main timeline steps.
 */
export function msToChartPct(ms, pts) {
  const n = Array.isArray(pts) ? pts.length : 0;
  if (n < 2 || !Number.isFinite(ms)) return 100;
  const timed = [];
  for (let i = 0; i < n; i++) {
    const t = pts[i]?.ts ? Date.parse(pts[i].ts) : NaN;
    if (Number.isFinite(t)) timed.push({ i, t });
  }
  if (timed.length < 2) return 100;
  const lastIdx = n - 1;
  if (ms <= timed[0].t) return (timed[0].i / lastIdx) * 100;
  const lastTimed = timed[timed.length - 1];
  if (ms >= lastTimed.t) return (lastTimed.i / lastIdx) * 100;
  for (let k = 0; k < timed.length - 1; k++) {
    const a = timed[k];
    const b = timed[k + 1];
    if (ms >= a.t && ms <= b.t) {
      const frac = b.t > a.t ? (ms - a.t) / (b.t - a.t) : 0;
      const interpIdx = a.i + frac * (b.i - a.i);
      return Math.max(0, Math.min(100, (interpIdx / lastIdx) * 100));
    }
  }
  return 100;
}

