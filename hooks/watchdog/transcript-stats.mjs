import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Resolves the compact transcript.jsonl path from hook input or conversationId.
 * @param {object} input
 * @param {string} convId
 * @returns {string}
 */
export function resolveTranscriptPath(input, convId) {
  if (typeof input?.transcriptPath === 'string' && fs.existsSync(input.transcriptPath)) {
    return input.transcriptPath;
  }
  if (convId && convId !== 'unknown') {
    const fallback = path.join(
      os.homedir(),
      '.gemini',
      'antigravity',
      'brain',
      convId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    if (fs.existsSync(fallback)) return fallback;
  }
  return '';
}

/**
 * Parses compact transcript.jsonl to extract current window, total tokens,
 * compact count, step counters, and last model/turn metadata.
 * @param {string} transcriptPath
 * @returns {object}
 */
export function readTranscriptStats(transcriptPath) {
  const empty = {
    currentWindow: 0,
    totalProcessed: 0,
    compactCount: 0,
    plannerCallsSinceCompact: 0,
    stepsSinceCompact: 0,
    lastCheckpointStep: -1,
    lastUserStep: -1,
    endedWithBurnCapError: false,
    isFreshUserTurn: false,
    predictedTurnDelta: 0,
    lastModel: '',
    modelSwitchCacheRebuildsSinceCompact: 0,
  };
  if (!transcriptPath) return empty;
  try {
    const raw = fs.readFileSync(transcriptPath, 'utf8');
    const lines = raw.split('\n');
    let currentWindow = 0;
    let totalProcessed = 0;
    let compactCount = 0;
    let plannerCallsSinceCompact = 0;
    let lastCheckpointStep = -1;
    let lastUserStep = -1;
    let firstStepIndex = -1;
    let lastStepIndex = 0;
    let lastModel = '';
    let prevModelSinceCompact = '';
    let modelSwitchCacheRebuildsSinceCompact = 0;
    let lastType = '';
    let lastError = '';
    let turnStartWin = null;
    const turnDeltas = [];

    for (const line of lines) {
      if (!line) continue;
      try {
        const obj = JSON.parse(line);
        if (!obj || typeof obj !== 'object') continue;
        const idx = Number(obj.step_index);
        if (Number.isFinite(idx)) {
          if (firstStepIndex < 0) firstStepIndex = idx;
          lastStepIndex = idx;
        }
        lastType = String(obj.type || '');
        lastError = String(obj.error || obj.message || obj.text || obj.system_message || '');

        if (obj.type === 'USER_INPUT' && Number.isFinite(idx)) {
          if (turnStartWin !== null && turnStartWin > 0 && currentWindow > turnStartWin) {
            turnDeltas.push(currentWindow - turnStartWin);
          }
          turnStartWin = currentWindow;
          lastUserStep = idx;
        } else if (obj.type === 'CHECKPOINT') {
          if (Number.isFinite(idx)) lastCheckpointStep = idx;
          compactCount += 1;
          // /compact resets the active context window and step counter
          currentWindow = 0;
          plannerCallsSinceCompact = 0;
          prevModelSinceCompact = '';
          modelSwitchCacheRebuildsSinceCompact = 0;
          turnStartWin = null;
          turnDeltas.length = 0;
        } else if (obj.type === 'PLANNER_RESPONSE') {
          const inp = Number(obj.input_tokens || 0);
          const cache = Number(obj.cache_read_tokens || 0);
          const out = Number(obj.output_tokens || 0);
          const think = Number(obj.thinking_tokens || 0);
          const win = inp + cache;
          if (win > 0) currentWindow = win;
          const stepModel = obj.model ? String(obj.model) : '';
          if (stepModel) {
            if (prevModelSinceCompact && stepModel !== prevModelSinceCompact && win > 60_000 && inp > 14_000) {
              modelSwitchCacheRebuildsSinceCompact += 1;
            }
            prevModelSinceCompact = stepModel;
            lastModel = stepModel;
          }
          totalProcessed += win + out + think;
          plannerCallsSinceCompact += 1;
        }
      } catch {
        // Ignore malformed line
      }
    }

    const stepsSinceCompact =
      lastCheckpointStep >= 0
        ? Math.max(0, lastStepIndex - lastCheckpointStep)
        : firstStepIndex >= 0
          ? Math.max(0, lastStepIndex - firstStepIndex)
          : 0;
    const endedWithBurnCapError =
      (lastType === 'ERROR_MESSAGE' || lastType === 'SYSTEM_MESSAGE') && lastError.includes('BurnCap');
    // True only when the conversation's latest step is a fresh USER_INPUT (not a background task / subagent wakeup)
    const isFreshUserTurn = lastType === 'USER_INPUT';
    const recentDeltas = turnDeltas.slice(-3).sort((a, b) => a - b);
    const predictedTurnDelta = recentDeltas.length > 0 ? recentDeltas[Math.floor(recentDeltas.length / 2)] : 0;

    return {
      currentWindow,
      totalProcessed,
      compactCount,
      plannerCallsSinceCompact,
      stepsSinceCompact,
      lastCheckpointStep,
      lastUserStep,
      endedWithBurnCapError,
      isFreshUserTurn,
      predictedTurnDelta,
      lastModel,
      modelSwitchCacheRebuildsSinceCompact,
    };
  } catch {
    return empty;
  }
}
