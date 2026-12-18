/**
 * BurnCap Outcome Metrics — pure functional core (0 I/O, 0 external deps).
 * Tracks code volume, rework, waste (without double-counting), verification, and period aggregates.
 */

const VERIFY_CMD_RE = /\b((?:npm|pnpm|yarn)\s+(?:test|run\s+(?:test|lint|typecheck|check|build|smoke)[\w:-]*)|npx\s+(?:vitest|jest|tsc|eslint|playwright|cypress|prettier\s+--check)|node\s+(?:--test|--check)|vitest|jest|pytest|tsc|ruff|mypy|flake8|playwright|cypress|eslint|prettier\s+--check|go\s+test|cargo\s+(?:test|check|clippy)|dotnet\s+(?:test|build)|mvn\s+test|(?:\.\/)?gradlew?\s+test)\b|smoke-deploy\.ps1/i;
const COMMIT_CMD_RE = /\bgit\s+commit\b/i;
const OUTPUT_FAIL_RE = /exited with code\s+[1-9]\d*\b|exit code:\s*[1-9]\d*\b|\bcommand failed\b/i;

function roundUsd(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n * 1e6) / 1e6;
}

function isArtifactPath(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  const norm = filePath.replace(/\\/g, '/');
  return norm.includes('/brain/') || norm.includes('/scratch/');
}

/**
 * Checks whether a shell command is a verification/test/lint/build command.
 * @param {string} cmd
 * @returns {boolean}
 */
export function isVerifyCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') return false;
  return VERIFY_CMD_RE.test(cmd);
}

/**
 * Checks whether a shell command is a git commit command.
 * @param {string} cmd
 * @returns {boolean}
 */
export function isCommitCommand(cmd) {
  if (!cmd || typeof cmd !== 'string') return false;
  return COMMIT_CMD_RE.test(cmd);
}

/**
 * Checks whether a command output or status indicates a failure.
 * @param {string} [content]
 * @param {string|number|null} [status]
 * @returns {boolean}
 */
export function isCommandOutputFailed(content = '', status = null) {
  if (typeof status === 'number' && Number.isFinite(status) && status !== 0) return true;
  if (typeof status === 'string') {
    const st = status.trim().toUpperCase();
    if (st === 'ERROR' || st === 'ERROR_MESSAGE') return true;
  }
  if (!content || typeof content !== 'string') return false;
  return OUTPUT_FAIL_RE.test(content);
}

/**
 * Creates a mutable session outcome tracker with pure event-recording methods.
 */
export function createOutcomeTracker() {
  const state = {
    editedFiles: new Set(),
    linesAdded: 0,
    linesDeleted: 0,
    totalEditCalls: 0,
    repeatEditCalls: 0,
    errorUsd: 0,
    reworkFixUsd: 0,
    tier2xOverpayUsd: 0,
    cacheRebuildUsd: 0,
    cacheRebuildCount: 0,
    green: 0,
    failed: 0,
    commits: 0,
    verifyBatches: 0,
    firstPassBatches: 0,
    commandsRun: 0,
    inFailedVerifyCycle: false,
    pendingEditBatch: false,
    lastBaseStepCost: 0,
    lastStepCacheRebuildUsd: 0,
    lastStepErrorRecorded: false,
  };

  return {
    state,

    recordStep({ stepCost = 0, overpay2xUsd = 0, cacheRebuildUsd = 0, hasError = false } = {}) {
      const cost = Math.max(0, Number(stepCost) || 0);
      const overpay = Math.min(cost, Math.max(0, Number(overpay2xUsd) || 0));
      const baseStepCost = Math.max(0, cost - overpay);
      const rebuild = Math.min(baseStepCost, Math.max(0, Number(cacheRebuildUsd) || 0));

      state.tier2xOverpayUsd += overpay;
      state.lastBaseStepCost = baseStepCost;
      state.lastStepCacheRebuildUsd = 0;
      state.lastStepErrorRecorded = false;

      if (state.inFailedVerifyCycle) {
        state.reworkFixUsd += baseStepCost;
        state.lastStepErrorRecorded = true;
      } else if (hasError && baseStepCost > 0) {
        state.errorUsd += baseStepCost;
        state.lastStepErrorRecorded = true;
      } else if (rebuild > 0) {
        state.cacheRebuildUsd += rebuild;
        state.cacheRebuildCount += 1;
        state.lastStepCacheRebuildUsd = rebuild;
      }
    },

    recordUserInput() {
      state.inFailedVerifyCycle = false;
    },

    recordEdit({ filePath = '', linesAdded = 0, linesDeleted = 0 } = {}) {
      if (isArtifactPath(filePath)) return;
      const normPath = typeof filePath === 'string' ? filePath.trim() : '';
      if (normPath) {
        if (state.editedFiles.has(normPath)) state.repeatEditCalls += 1;
        else state.editedFiles.add(normPath);
      }
      state.totalEditCalls += 1;
      state.linesAdded += Math.max(0, Math.round(Number(linesAdded) || 0));
      state.linesDeleted += Math.max(0, Math.round(Number(linesDeleted) || 0));
      if (!state.inFailedVerifyCycle) state.pendingEditBatch = true;
    },

    recordToolError() {
      if (state.inFailedVerifyCycle || state.lastStepErrorRecorded) return;
      const remainingBase = Math.max(0, state.lastBaseStepCost - state.lastStepCacheRebuildUsd);
      if (remainingBase > 0) {
        state.errorUsd += remainingBase;
        state.lastStepErrorRecorded = true;
      }
    },

    recordVerifyResult({ passed = false, hadEdits = false } = {}) {
      if (passed) state.green += 1;
      else state.failed += 1;

      const startsNewBatch = !state.inFailedVerifyCycle && (state.pendingEditBatch || Boolean(hadEdits));
      if (startsNewBatch) {
        state.verifyBatches += 1;
        if (passed) state.firstPassBatches += 1;
        state.pendingEditBatch = false;
      }

      state.inFailedVerifyCycle = !passed;
    },

    recordCommitResult({ passed = false } = {}) {
      if (passed) state.commits += 1;
    },

    recordCommand() {
      state.commandsRun += 1;
    },
  };
}

/**
 * Finalizes tracker state into the strict OutcomeMetrics contract.
 * @param {ReturnType<typeof createOutcomeTracker>} tracker
 * @param {{ totalCost?: number, userTurns?: number, substantialReplies?: number, commandsRun?: number, isInProgress?: boolean }} [meta]
 */
export function finalizeOutcome(tracker, { totalCost = 0, userTurns = 0, substantialReplies = 0, commandsRun, isInProgress = false } = {}) {
  const s = tracker?.state || {};
  const cost = Math.max(0, Number(totalCost) || 0);
  const turns = Math.max(0, Math.round(Number(userTurns) || 0));
  const replies = Math.max(0, Math.round(Number(substantialReplies) || 0));
  const cmds = commandsRun !== undefined
    ? Math.max(0, Math.round(Number(commandsRun) || 0))
    : Math.max(0, s.commandsRun || 0);

  const editedFilesCount = s.editedFiles instanceof Set ? s.editedFiles.size : 0;
  const mode = editedFilesCount > 0 ? 'code' : 'chat';
  const linesAdded = Math.max(0, s.linesAdded || 0);
  const linesDeleted = Math.max(0, s.linesDeleted || 0);
  const netLines = linesAdded - linesDeleted;
  const totalEditCalls = Math.max(0, s.totalEditCalls || 0);
  const repeatEditCalls = Math.max(0, s.repeatEditCalls || 0);
  const reworkPct = totalEditCalls > 0
    ? Math.min(100, Math.max(0, Math.round((repeatEditCalls / totalEditCalls) * 100)))
    : 0;

  const errorUsd = roundUsd(s.errorUsd || 0);
  const reworkFixUsd = roundUsd(s.reworkFixUsd || 0);
  const tier2xOverpayUsd = roundUsd(s.tier2xOverpayUsd || 0);
  const cacheRebuildUsd = roundUsd(s.cacheRebuildUsd || 0);
  const cacheRebuildCount = Math.max(0, Math.round(Number(s.cacheRebuildCount) || 0));
  const zeroDiffUsd = (!isInProgress && mode === 'chat' && cmds >= 3 && editedFilesCount === 0 && replies === 0)
    ? roundUsd(Math.max(0, cost - errorUsd - reworkFixUsd - tier2xOverpayUsd - cacheRebuildUsd))
    : 0;
  const totalUsd = Math.min(cost, roundUsd(errorUsd + reworkFixUsd + tier2xOverpayUsd + cacheRebuildUsd + zeroDiffUsd));
  const wastePct = cost > 0 ? Math.min(100, Math.max(0, Math.round((totalUsd / cost) * 100))) : 0;

  const green = Math.max(0, s.green || 0);
  const failed = Math.max(0, s.failed || 0);
  const commits = Math.max(0, s.commits || 0);
  const verifyBatches = Math.max(0, s.verifyBatches || 0);
  const firstPassBatches = Math.max(0, s.firstPassBatches || 0);
  const firstPassPct = verifyBatches > 0
    ? Math.min(100, Math.max(0, Math.round((firstPassBatches / verifyBatches) * 100)))
    : null;
  const unverified = mode === 'code' && green === 0 && commits === 0;

  const verifiedCount = green || commits;
  const costPerVerified = verifiedCount > 0 ? roundUsd(cost / verifiedCount) : null;
  const costPer100NetLines = netLines >= 10 ? roundUsd(cost / (netLines / 100)) : null;

  return {
    mode,
    linesAdded,
    linesDeleted,
    netLines,
    editedFilesCount,
    totalEditCalls,
    repeatEditCalls,
    reworkPct,
    waste: {
      errorUsd,
      reworkFixUsd,
      tier2xOverpayUsd,
      cacheRebuildUsd,
      cacheRebuildCount,
      zeroDiffUsd,
      totalUsd,
      pct: wastePct,
    },
    checks: {
      green,
      failed,
      commits,
      verifyBatches,
      firstPassBatches,
      firstPassPct,
      unverified,
    },
    costPerVerified,
    costPer100NetLines,
    interventions: turns,
  };
}

function inferItemCost(outcome, explicitCost) {
  if (explicitCost !== undefined && explicitCost !== null) {
    const c = Number(explicitCost);
    if (Number.isFinite(c) && c >= 0) return c;
  }
  const verified = outcome.checks?.green || outcome.checks?.commits || 0;
  if (outcome.costPerVerified !== null && outcome.costPerVerified !== undefined && verified > 0) {
    return outcome.costPerVerified * verified;
  }
  if (outcome.costPer100NetLines !== null && outcome.costPer100NetLines !== undefined && outcome.netLines >= 10) {
    return outcome.costPer100NetLines * (outcome.netLines / 100);
  }
  if ((outcome.waste?.pct || 0) > 0 && (outcome.waste?.totalUsd || 0) > 0) {
    return outcome.waste.totalUsd / (outcome.waste.pct / 100);
  }
  return outcome.waste?.totalUsd || 0;
}

/**
 * Aggregates an array of OutcomeMetrics (or `{ outcome, cost }`) using weighted sums.
 * @param {Array<object>} items
 */
export function aggregateOutcomeMetrics(items = []) {
  const list = Array.isArray(items) ? items : [];
  let linesAdded = 0, linesDeleted = 0, editedFilesCount = 0;
  let totalEditCalls = 0, repeatEditCalls = 0;
  let errorUsd = 0, reworkFixUsd = 0, tier2xOverpayUsd = 0, cacheRebuildUsd = 0, cacheRebuildCount = 0, zeroDiffUsd = 0, totalWasteUsd = 0;
  let green = 0, failed = 0, commits = 0, verifyBatches = 0, firstPassBatches = 0;
  let unverifiedCodeChatsCount = 0, codeChatsCount = 0, chatCount = 0, interventions = 0, totalCost = 0;

  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const outcome = raw.outcome && typeof raw.outcome === 'object' ? raw.outcome : raw;
    if (!outcome || typeof outcome !== 'object' || !outcome.checks || !outcome.waste) continue;

    chatCount += 1;
    if (outcome.mode === 'code') {
      codeChatsCount += 1;
      if (outcome.checks.unverified) unverifiedCodeChatsCount += 1;
    }

    linesAdded += Math.max(0, Number(outcome.linesAdded) || 0);
    linesDeleted += Math.max(0, Number(outcome.linesDeleted) || 0);
    editedFilesCount += Math.max(0, Number(outcome.editedFilesCount) || 0);
    totalEditCalls += Math.max(0, Number(outcome.totalEditCalls) || 0);
    repeatEditCalls += Math.max(0, Number(outcome.repeatEditCalls) || 0);
    interventions += Math.max(0, Number(outcome.interventions) || 0);

    errorUsd += Math.max(0, Number(outcome.waste.errorUsd) || 0);
    reworkFixUsd += Math.max(0, Number(outcome.waste.reworkFixUsd) || 0);
    tier2xOverpayUsd += Math.max(0, Number(outcome.waste.tier2xOverpayUsd) || 0);
    cacheRebuildUsd += Math.max(0, Number(outcome.waste.cacheRebuildUsd) || 0);
    cacheRebuildCount += Math.max(0, Number(outcome.waste.cacheRebuildCount) || 0);
    zeroDiffUsd += Math.max(0, Number(outcome.waste.zeroDiffUsd) || 0);
    totalWasteUsd += Math.max(0, Number(outcome.waste.totalUsd) || 0);

    green += Math.max(0, Number(outcome.checks.green) || 0);
    failed += Math.max(0, Number(outcome.checks.failed) || 0);
    commits += Math.max(0, Number(outcome.checks.commits) || 0);
    verifyBatches += Math.max(0, Number(outcome.checks.verifyBatches) || 0);
    firstPassBatches += Math.max(0, Number(outcome.checks.firstPassBatches) || 0);

    const explicitCost = raw.cost ?? raw.totalCost ?? raw.grandCost;
    totalCost += inferItemCost(outcome, explicitCost);
  }

  const netLines = linesAdded - linesDeleted;
  const roundedCost = roundUsd(totalCost);
  const roundedWasteTotal = roundUsd(totalWasteUsd);
  const reworkPct = totalEditCalls > 0
    ? Math.min(100, Math.max(0, Math.round((repeatEditCalls / totalEditCalls) * 100)))
    : 0;
  const wastePct = roundedCost > 0
    ? Math.min(100, Math.max(0, Math.round((roundedWasteTotal / roundedCost) * 100)))
    : 0;
  const firstPassPct = verifyBatches > 0
    ? Math.min(100, Math.max(0, Math.round((firstPassBatches / verifyBatches) * 100)))
    : null;
  const verifiedCount = green || commits;
  const costPerVerified = verifiedCount > 0 ? roundUsd(roundedCost / verifiedCount) : null;
  const costPer100NetLines = netLines >= 10 ? roundUsd(roundedCost / (netLines / 100)) : null;

  return {
    mode: codeChatsCount > 0 ? 'code' : 'chat',
    linesAdded,
    linesDeleted,
    netLines,
    editedFilesCount,
    totalEditCalls,
    repeatEditCalls,
    reworkPct,
    waste: {
      errorUsd: roundUsd(errorUsd),
      reworkFixUsd: roundUsd(reworkFixUsd),
      tier2xOverpayUsd: roundUsd(tier2xOverpayUsd),
      cacheRebuildUsd: roundUsd(cacheRebuildUsd),
      cacheRebuildCount,
      zeroDiffUsd: roundUsd(zeroDiffUsd),
      totalUsd: roundedWasteTotal,
      pct: wastePct,
    },
    checks: {
      green,
      failed,
      commits,
      verifyBatches,
      firstPassBatches,
      firstPassPct,
    },
    costPerVerified,
    costPer100NetLines,
    unverifiedCodeChatsCount,
    codeChatsCount,
    chatCount,
    interventions,
    totalCost: roundedCost,
  };
}
