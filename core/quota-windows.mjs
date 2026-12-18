/**
 * BurnCap quota window resolution & automatic rollover engine.
 * Keeps calibrated 5h (activity-triggered) and 7d (fixed-cadence) windows
 * accurate across window boundaries without requiring manual re-calibration.
 */

export const MS_5H = 5 * 3600 * 1000;
export const MS_7D = 7 * 24 * 3600 * 1000;

const POOLS = ['gemini', 'claude'];
const WINDOWS = ['5h', '7d'];

const THIRD_PARTY_VENDOR_RE =
  /\b(claude|anthropic|opus|sonnet|haiku|openai|gpt|codex|o1|o3|o4|grok|x-ai|deepseek|qwen|mistral|llama)\b/i;

/**
 * Maps a model name (and optional pricing spec) to its subscription quota pool ('gemini' or 'claude')
 * by vendor rather than a brittle list of model codenames.
 * @param {string} modelName
 * @param {{ openrouterId?: string, pool?: string } | null} [spec]
 * @returns {'gemini' | 'claude'}
 */
export function getModelPool(modelName, spec = null) {
  if (spec?.pool === 'gemini' || spec?.pool === 'claude') return spec.pool;
  const vendorId = String(spec?.openrouterId || '').toLowerCase();
  if (vendorId.startsWith('google/')) return 'gemini';
  if (vendorId && vendorId.includes('/')) return 'claude';

  const s = String(modelName || '').toLowerCase();
  if (THIRD_PARTY_VENDOR_RE.test(s)) return 'claude';
  return 'gemini';
}

/**
 * Infers real pool capacity when the user re-calibrates within the same active window.
 * Returns null if delta is too small (<3%) or window changed.
 */
export function inferCalibratedPoolLimit({ prevCal, newUsedPct, deltaQuota, nowMs }) {
  if (!prevCal || !prevCal.resetAt || nowMs >= prevCal.resetAt) return null;
  if (!prevCal.calibratedAt || nowMs <= prevCal.calibratedAt) return null;
  const deltaPct = Number(newUsedPct) - Number(prevCal.usedPct || 0);
  if (!Number.isFinite(deltaPct) || deltaPct < 3) return null;
  const q = Number(deltaQuota);
  if (!Number.isFinite(q) || q <= 0) return null;
  const inferred = Math.round((q / (deltaPct / 100)) * 10) / 10;
  return inferred >= 5 && inferred <= 50000 ? inferred : null;
}

export const PLAN_TIERS = Object.freeze({
  pro: { id: 'pro', label: 'Pro', window5h: 150, window7d: 1000, claudeWindow5h: 14, claudeWindow7d: 50 },
  ultra5: { id: 'ultra5', label: 'Ultra 5x', window5h: 750, window7d: 5000, claudeWindow5h: 70, claudeWindow7d: 250 },
  ultra20: { id: 'ultra20', label: 'Ultra 20x', window5h: 3000, window7d: 20000, claudeWindow5h: 280, claudeWindow7d: 1000 },
});

/**
 * Matches current quotaLimits against known Antigravity subscription tiers.
 */
export function detectPlanFromQuotaLimits(quotaLimits) {
  const w7 = Number(quotaLimits?.window7d || 1000);
  const w5 = Number(quotaLimits?.window5h || 150);
  const tiers = [PLAN_TIERS.pro, PLAN_TIERS.ultra5, PLAN_TIERS.ultra20];
  for (const t of tiers) {
    if (Math.abs(w7 - t.window7d) / t.window7d <= 0.25 && Math.abs(w5 - t.window5h) / t.window5h <= 0.35) {
      return { id: t.id, label: t.label };
    }
  }
  return { id: 'custom', label: 'Custom' };
}

function clampPct(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

function sumStepsInRange(sortedSteps, fromMs, toMs) {
  let sum = 0;
  for (const s of sortedSteps) {
    if (s.effMs < fromMs) continue;
    if (s.effMs > toMs) break;
    sum += s.stepQuota;
  }
  return sum;
}

function sameCalEntry(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    (Number(a.usedPct) || 0) === (Number(b.usedPct) || 0) &&
    (Number(a.base) || 0) === (Number(b.base) || 0) &&
    (Number(a.resetAt) || 0) === (Number(b.resetAt) || 0) &&
    (Number(a.calibratedAt) || 0) === (Number(b.calibratedAt) || 0)
  );
}

/**
 * Resolves current usage %, active resetAt, and auto-rolled calibration state
 * for each quota pool ('gemini', 'claude') and window ('5h', '7d').
 *
 * - 7d window: rolls forward on a fixed 7-day cadence from the calibrated resetAt.
 * - 5h window: after resetAt expires, stays idle (0%) until the first activity
 *   in that pool, then automatically starts a new 5h window [firstStep, firstStep + 5h).
 * - Active calibrated window: adds only steps with effMs >= calibratedAt (immune to
 *   rolling-window drop-off).
 *
 * @param {{
 *   steps?: Array<{ effMs: number, baseModel?: string, pool?: string, stepQuota?: number }>,
 *   poolCalibration?: Record<string, Record<string, { usedPct?: number, base?: number, resetAt?: number, calibratedAt?: number }>>,
 *   quotaLimits?: { window5h?: number, window7d?: number },
 *   nowMs?: number,
 * }} [input]
 */
export function resolvePoolWindows({
  steps = [],
  poolCalibration = {},
  quotaLimits = { window5h: 150, window7d: 1000, claudeWindow5h: 14, claudeWindow7d: 50 },
  nowMs = Date.now(),
} = {}) {
  const lim5 = Number(quotaLimits?.window5h) > 0 ? Number(quotaLimits.window5h) : 150;
  const lim7 = Number(quotaLimits?.window7d) > 0 ? Number(quotaLimits.window7d) : 1000;
  const claudeLim5 = Number(quotaLimits?.claudeWindow5h) > 0 ? Number(quotaLimits.claudeWindow5h) : 14;
  const claudeLim7 = Number(quotaLimits?.claudeWindow7d) > 0 ? Number(quotaLimits.claudeWindow7d) : 50;

  const byPool = { gemini: [], claude: [] };
  for (const raw of steps || []) {
    const effMs = Number(raw?.effMs);
    const stepQuota = Number(raw?.stepQuota || 0);
    if (!Number.isFinite(effMs) || effMs <= 0 || !Number.isFinite(stepQuota) || stepQuota < 0) continue;
    const pool = raw?.pool === 'gemini' || raw?.pool === 'claude' ? raw.pool : getModelPool(raw?.baseModel);
    byPool[pool].push({ effMs, stepQuota });
  }
  for (const pool of POOLS) {
    byPool[pool].sort((a, b) => a.effMs - b.effMs);
  }

  const pools = { gemini: {}, claude: {} };
  const updatedCalibration = {};
  let calibrationChanged = false;

  for (const pool of POOLS) {
    const poolSteps = byPool[pool];
    const nextPoolCal = {};

    for (const winKey of WINDOWS) {
      const winMs = winKey === '5h' ? MS_5H : MS_7D;
      const limit = pool === 'claude'
        ? (winKey === '5h' ? claudeLim5 : claudeLim7)
        : (winKey === '5h' ? lim5 : lim7);
      const cal = poolCalibration?.[pool]?.[winKey] || null;
      const rollingQuota = sumStepsInRange(poolSteps, nowMs - winMs, nowMs);

      const calResetAt = Number(cal?.resetAt) > 0 ? Math.round(Number(cal.resetAt)) : 0;
      const calUsedPct = typeof cal?.usedPct === 'number' && Number.isFinite(cal.usedPct) ? cal.usedPct : null;
      const calBase = Number(cal?.base) > 0 ? Number(cal.base) : 0;
      const calAt = Number(cal?.calibratedAt) > 0 ? Math.round(Number(cal.calibratedAt)) : 0;

      let resolved;
      let nextCal = cal ? { usedPct: calUsedPct ?? 0, base: calBase, resetAt: calResetAt, calibratedAt: calAt } : null;

      if (cal && calResetAt > 0 && nowMs < calResetAt) {
        // Active calibrated window
        const windowStart = calResetAt - winMs;
        const windowQuota = sumStepsInRange(poolSteps, windowStart, nowMs);
        let deltaQuota = 0;
        if (calAt > 0) {
          deltaQuota = sumStepsInRange(poolSteps, calAt, nowMs);
        } else {
          deltaQuota = Math.max(0, rollingQuota - calBase);
        }
        const deltaPct = limit > 0 ? (deltaQuota / limit) * 100 : 0;
        const usedPct = clampPct((calUsedPct ?? 0) + deltaPct);
        resolved = {
          usedPct,
          usedQuota: windowQuota,
          resetAt: calResetAt,
          windowStart,
          rolledOver: false,
          idle: false,
        };
      } else if (cal && calResetAt > 0 && nowMs >= calResetAt) {
        // Calibrated window has rolled over
        if (winKey === '7d') {
          const periods = Math.floor((nowMs - calResetAt) / winMs) + 1;
          const windowStart = calResetAt + (periods - 1) * winMs;
          const nextResetAt = calResetAt + periods * winMs;
          const windowQuota = sumStepsInRange(poolSteps, windowStart, nowMs);
          const usedPct = clampPct(limit > 0 ? (windowQuota / limit) * 100 : 0);
          resolved = {
            usedPct,
            usedQuota: windowQuota,
            resetAt: nextResetAt,
            windowStart,
            rolledOver: true,
            idle: false,
          };
          nextCal = {
            usedPct: 0,
            base: 0,
            resetAt: nextResetAt,
            calibratedAt: windowStart,
          };
        } else {
          // 5h window: starts on the first activity in this pool at/after calResetAt
          let winStart = 0;
          let winEnd = 0;
          for (const s of poolSteps) {
            if (s.effMs < calResetAt) continue;
            if (s.effMs > nowMs) break;
            if (winEnd === 0 || s.effMs >= winEnd) {
              winStart = s.effMs;
              winEnd = s.effMs + winMs;
            }
          }

          if (winEnd > nowMs) {
            const windowQuota = sumStepsInRange(poolSteps, winStart, nowMs);
            const usedPct = clampPct(limit > 0 ? (windowQuota / limit) * 100 : 0);
            resolved = {
              usedPct,
              usedQuota: windowQuota,
              resetAt: winEnd,
              windowStart: winStart,
              rolledOver: true,
              idle: false,
            };
            nextCal = {
              usedPct: 0,
              base: 0,
              resetAt: winEnd,
              calibratedAt: winStart,
            };
          } else {
            // Window expired and no active 5h session right now — keep expired anchor so next step auto-starts
            const anchorResetAt = winEnd > calResetAt ? winEnd : calResetAt;
            resolved = {
              usedPct: 0,
              usedQuota: 0,
              resetAt: 0,
              windowStart: 0,
              rolledOver: true,
              idle: true,
            };
            nextCal = {
              usedPct: 0,
              base: 0,
              resetAt: anchorResetAt,
              calibratedAt: 0,
            };
          }
        }
      } else {
        // Uncalibrated (or no resetAt set)
        let usedPct;
        if (cal && calUsedPct !== null && calUsedPct > 0) {
          const deltaQuota = calAt > 0 ? sumStepsInRange(poolSteps, calAt, nowMs) : Math.max(0, rollingQuota - calBase);
          usedPct = clampPct(calUsedPct + (limit > 0 ? (deltaQuota / limit) * 100 : 0));
        } else {
          usedPct = clampPct(limit > 0 ? (rollingQuota / limit) * 100 : 0);
        }
        resolved = {
          usedPct,
          usedQuota: rollingQuota,
          resetAt: 0,
          windowStart: nowMs - winMs,
          rolledOver: false,
          idle: rollingQuota === 0 && usedPct === 0,
        };
      }

      pools[pool][winKey] = resolved;
      if (nextCal) {
        nextPoolCal[winKey] = nextCal;
        if (!sameCalEntry(cal, nextCal)) {
          calibrationChanged = true;
        }
      }
    }

    if (Object.keys(nextPoolCal).length > 0) {
      updatedCalibration[pool] = nextPoolCal;
    }
  }

  return { pools, updatedCalibration, calibrationChanged };
}
