import { pathToFileURL } from 'node:url';
import path from 'node:path';

const __dirname = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const CORE_DIR = path.resolve(__dirname, '..', '..', 'core');

const { aggregateOutcomeMetrics } = await import(
  pathToFileURL(path.join(CORE_DIR, 'index.mjs')).href
);

/**
 * Builds a compact outcome summary for a single chat row in `topChats`.
 * @param {object | null | undefined} outcome
 */
export function buildOutcomeSummary(outcome) {
  if (!outcome || typeof outcome !== 'object') return null;
  const linesAdded = Math.max(0, Number(outcome.linesAdded) || 0);
  const linesDeleted = Math.max(0, Number(outcome.linesDeleted) || 0);
  const netLines = Number.isFinite(Number(outcome.netLines)) ? Number(outcome.netLines) : linesAdded - linesDeleted;
  return {
    mode: outcome.mode === 'code' ? 'code' : 'chat',
    linesAdded,
    linesDeleted,
    netLines,
    reworkPct: Math.max(0, Number(outcome.reworkPct) || 0),
    wasteUsd: Math.max(0, Number(outcome.waste?.totalUsd) || 0),
    wastePct: Math.max(0, Number(outcome.waste?.pct) || 0),
    greenChecks: Math.max(0, Number(outcome.checks?.green) || 0),
    unverified: Boolean(outcome.checks?.unverified),
  };
}

/**
 * Builds a 7-day chat row from analyzed session stats and filtered 7d timeline steps.
 */
export function buildChatRow7d({ id, title, stats, steps7d, outcomeSummary, outcome }) {
  if (!stats || !Array.isArray(steps7d) || steps7d.length === 0) return null;
  const fullTimelineLen = Array.isArray(stats.timeline) ? stats.timeline.length : 0;
  const isFull = fullTimelineLen > 0 && steps7d.length === fullTimelineLen;

  const cost = isFull
    ? Number(stats.ownCost || 0)
    : steps7d.reduce((s, p) => s + Number(p.stepCost || 0), 0);
  const steps = isFull ? Number(stats.plannerSteps || 0) : steps7d.length;
  const tokens = isFull
    ? Number(stats.totalInp || 0) + Number(stats.totalCache || 0) + Number(stats.totalOut || 0)
    : steps7d.reduce((s, p) => s + Number(p.inp || 0) + Number(p.cache || 0) + Number(p.out || 0), 0);

  return {
    id,
    shortId: id.slice(0, 8),
    title,
    steps,
    maxWindow: Number(stats.maxWindow || 0),
    editedFiles: Number(stats.editedFilesCount || 0),
    score: Number(stats.score || 0),
    grade: stats.grade || 'A',
    cost,
    savings: isFull ? Number(stats.totalSavingsUsd ?? stats.routingSavingsUsd ?? 0) : 0,
    routingSavings: isFull ? Number(stats.routingSavingsUsd || 0) : 0,
    compactSavings: isFull ? Number(stats.compactSavingsUsd || 0) : 0,
    compactCount: isFull ? Number(stats.compactCount || 0) : 0,
    hookBlocks: isFull ? Number(stats.hookBlocks || 0) : 0,
    tokens,
    outcomeSummary,
    outcome,
  };
}

/**
 * Strips internal aggregation fields from chat rows for JSON transport.
 * @param {Array<object>} rows
 * @param {number} limit
 */
export function sanitizeTopChats(rows, limit = 8) {
  return rows.slice(0, limit).map(({ triggers, subagentTriggers, outcome, ...rest }) => rest);
}

/**
 * Returns a valid zero-filled 7-day period summary (for empty directories/sessions).
 */
export function buildEmptyPeriod7d() {
  return {
    label: '7d',
    count: 0,
    totalCost: 0,
    totalSteps: 0,
    totalTokens: 0,
    totalSavings: 0,
    totalRoutingSavings: 0,
    totalCompactSavings: 0,
    totalCompactCount: 0,
    totalHookBlocks: 0,
    outcome: aggregateOutcomeMetrics([]),
    topChats: [],
  };
}

/**
 * Aggregates chat rows into a period summary (`period7d`) with weighted `outcome` and top-N chats.
 * @param {Array<object>} rows
 * @param {{ label?: string, topLimit?: number }} [opts]
 */
export function buildPeriodSummary(rows = [], { label = '7d', topLimit = 10 } = {}) {
  const sorted = [...rows].sort((a, b) => (Number(b.cost) || 0) - (Number(a.cost) || 0));
  return {
    label,
    count: sorted.length,
    totalCost: sorted.reduce((s, c) => s + (Number(c.cost) || 0), 0),
    totalSteps: sorted.reduce((s, c) => s + (Number(c.steps) || 0), 0),
    totalTokens: sorted.reduce((s, c) => s + (Number(c.tokens) || 0), 0),
    totalSavings: sorted.reduce((s, c) => s + (Number(c.savings) || 0), 0),
    totalRoutingSavings: sorted.reduce((s, c) => s + (Number(c.routingSavings) || 0), 0),
    totalCompactSavings: sorted.reduce((s, c) => s + (Number(c.compactSavings) || 0), 0),
    totalCompactCount: sorted.reduce((s, c) => s + (Number(c.compactCount) || 0), 0),
    totalHookBlocks: sorted.reduce((s, c) => s + (Number(c.hookBlocks) || 0), 0),
    outcome: aggregateOutcomeMetrics(sorted.map((c) => ({ outcome: c.outcome, cost: c.cost }))),
    topChats: sanitizeTopChats(sorted, topLimit),
  };
}

export { aggregateOutcomeMetrics };
