/**
 * BurnCap Agent Adapter: OpenAI Codex rollout JSONL parser.
 * Combines BurnCap core pricing/efficiency engine with proven token-hud helpers:
 * - Parses ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (exact token_count + char fallback)
 * - Tracks category weights (code/docs/terminal/user), incomingTools, project name
 * - Extracts native Codex rate_limits (5h/7d) and spawn_agent subagent timelines
 * - Builds clean handoff prompts for /api/handoff
 */
import fs from 'node:fs';
import {
  loadPricing,
  evaluateSessionReset,
  createOutcomeTracker,
  finalizeOutcome,
  isVerifyCommand,
  isCommitCommand,
  isCommandOutputFailed,
} from '../../../core/index.mjs';
import {
  createEmptyWeights,
  estimateTokensFromChars,
  sanitizeCodexSessionId,
  inferProjectFromPath,
  classifyFilePath,
  safeJsonParse,
  describeCodexTool,
  resolveCodexModelSpec,
  normalizeUsageBlock,
  parseRateLimits,
  extractEditedFilesFromToolArgs,
  extractPatchEditsFromToolArgs,
  computeCodexKpi,
} from './helpers.mjs';
import { extractCodexSessionTitle, buildCodexHandoffPrompt } from './handoff.mjs';

export {
  sanitizeCodexSessionId,
  inferProjectFromPath,
  resolveCodexModelSpec,
  extractCodexSessionTitle,
  buildCodexHandoffPrompt,
};

const YELLOW_WINDOW = 70_000;
const RED_WINDOW = 110_000;
const START_BASELINE_WINDOW = 22_000;

/**
 * Analyzes a single OpenAI Codex rollout JSONL file into BurnCap stats format.
 * @param {string} sessionId
 * @param {string} rolloutPath
 * @param {object} [pricing]
 */
export function analyzeCodexSession(sessionId, rolloutPath, pricing = loadPricing()) {
  if (!rolloutPath || !fs.existsSync(rolloutPath)) return null;

  const raw = fs.readFileSync(rolloutPath, 'utf8');
  const lines = raw.split(/\r?\n/);

  let currentModel = 'gpt-5.3-codex';
  let modelSwitches = 0;
  let lastSeenModel = '';
  let modelContextWindow = 258_400;
  let latestRateLimits = null;
  let cwd = '';

  let plannerSteps = 0;
  let userTurns = 0;
  let totalInp = 0;
  let totalCache = 0;
  let totalOut = 0;
  let ownCost = 0;
  let currentWindow = 0;
  let maxWindow = 0;
  let startWindow = 0;
  let sumWindows = 0;
  let lastStepCost = 0;
  let currentTierMultiplier = 1;
  let largeSpikeSteps = 0;
  let errorSteps = 0;
  let greenChecks = 0;
  let gitCommits = 0;
  let commandsRun = 0;
  let grossLinesAdded = 0;
  let substantialReplies = 0;
  let compactCount = 0;
  let hasExactTokens = false;

  const editedFiles = new Set();
  const touchedFiles = [];
  const fileEditCounts = new Map();
  const byModel = new Map();
  const timeline = [];
  const unpricedModels = new Set();
  const subagents = [];
  const bgTimeline = [];
  const pendingCmdCalls = new Map();
  const outcomeTracker = createOutcomeTracker();

  let pendingWeights = createEmptyWeights();
  let pendingToolLabels = [];
  let prevCumulative = null;

  function recordStep(stepDelta, ts, estimated = false) {
    plannerSteps += 1;
    const spec = resolveCodexModelSpec(currentModel, pricing);
    if (spec.isFallback) unpricedModels.add(currentModel);

    const stepWindow = stepDelta.freshInput + stepDelta.cached;
    if (!startWindow && stepWindow > 0) startWindow = stepWindow;
    if (currentWindow > 0 && stepWindow - currentWindow > 35_000) largeSpikeSteps += 1;
    currentWindow = stepWindow;
    if (stepWindow > maxWindow) maxWindow = stepWindow;
    sumWindows += stepWindow;

    const tierThreshold = Number(spec.tieredThreshold || pricing?.tieredThreshold || 272_000);
    const tierMult = Number(spec.tieredMultiplier || 1);
    const mult = tierMult > 1 && stepWindow > tierThreshold ? tierMult : 1;
    currentTierMultiplier = mult;

    const stepCost =
      ((stepDelta.freshInput * Number(spec.input || 0) +
        stepDelta.cached * Number(spec.cacheRead || 0) +
        stepDelta.output * Number(spec.output || 0)) /
        1_000_000) *
      mult;

    const stepQuota = Number(spec.quotaWeight || 1.4) * mult;

    totalInp += stepDelta.freshInput;
    totalCache += stepDelta.cached;
    totalOut += stepDelta.output;
    ownCost += stepCost;
    lastStepCost = stepCost;
    const overpay2xUsd = mult > 1.01 ? stepCost * (1 - 1 / mult) : 0;
    outcomeTracker.recordStep({ stepCost, overpay2xUsd });

    const modelKey = spec.rawModelId;
    const prevM = byModel.get(modelKey) || {
      model: modelKey,
      label: spec.label,
      tier: spec.tier || 'pro',
      quotaLabel: spec.quotaLabel || '🟠 Высокий',
      steps: 0,
      inp: 0,
      cache: 0,
      out: 0,
      cost: 0,
      quotaUnits: 0,
    };
    prevM.steps += 1;
    prevM.inp += stepDelta.freshInput;
    prevM.cache += stepDelta.cached;
    prevM.out += stepDelta.output;
    prevM.cost += stepCost;
    prevM.quotaUnits += stepQuota;
    byModel.set(modelKey, prevM);

    timeline.push({
      step: plannerSteps,
      ts,
      model: modelKey,
      baseModel: modelKey,
      label: spec.label,
      window: stepWindow,
      inp: stepDelta.freshInput,
      cache: stepDelta.cached,
      out: stepDelta.output,
      stepCost,
      cumCost: ownCost,
      stepQuota,
      tierMultiplier: mult,
      tierMult,
      ...(tierMult > 1 ? { tierThreshold } : {}),
      ...(overpay2xUsd > 0.0001 ? { overpayUsd: overpay2xUsd } : {}),
      weights: { ...pendingWeights },
      incomingTools: pendingToolLabels.slice(0, 4),
      estimated,
    });

    pendingWeights = createEmptyWeights();
    pendingToolLabels = [];
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }

    const ts = entry?.timestamp || null;
    const type = entry?.type;
    const payload = entry?.payload || {};

    if (type === 'session_meta') {
      if (payload.cwd) cwd = String(payload.cwd);
      if (payload.model) currentModel = String(payload.model);
      continue;
    }

    if (type === 'turn_context') {
      if (payload.model) {
        const nextM = String(payload.model);
        if (lastSeenModel && nextM !== lastSeenModel) modelSwitches += 1;
        lastSeenModel = nextM;
        currentModel = nextM;
      }
      if (payload.cwd) cwd = String(payload.cwd);
      continue;
    }

    if (type === 'event_msg' && payload.type === 'user_message') {
      userTurns += 1;
      outcomeTracker.recordUserInput();
      const msg = String(payload.message || '');
      pendingWeights.user += msg.length;
      const low = msg.trim().toLowerCase();
      if (low === '/compact' || low.startsWith('/compact ')) compactCount += 1;
      continue;
    }

    if (type === 'event_msg' && payload.type === 'agent_message') {
      const msg = String(payload.message || '');
      if (msg.length >= 160) substantialReplies += 1;
      continue;
    }

    if (type === 'response_item') {
      if (payload.type === 'message' && payload.role === 'user') {
        const text = Array.isArray(payload.content)
          ? payload.content.map((c) => c?.text || c?.input_text || '').join(' ').trim()
          : String(payload.content || '').trim();
        if (text && !text.startsWith('<environment_context>')) {
          userTurns += 1;
          outcomeTracker.recordUserInput();
          pendingWeights.user += text.length;
        }
      } else if (payload.type === 'message' && payload.role === 'assistant') {
        const text = Array.isArray(payload.content)
          ? payload.content.map((c) => c?.text || c?.output_text || '').join(' ').trim()
          : String(payload.content || '').trim();
        if (text.length >= 160) substantialReplies += 1;
        if (!hasExactTokens && text.trim()) {
          const estIn = estimateTokensFromChars(
            pendingWeights.user + pendingWeights.code + pendingWeights.docs + pendingWeights.terminal || 1600,
          );
          const estOut = estimateTokensFromChars(text.length);
          recordStep(
            { totalInput: estIn, freshInput: estIn, cached: 0, output: estOut, reasoning: 0, total: estIn + estOut },
            ts,
            true,
          );
        }
      } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
        const toolName = String(payload.name || '');
        const lower = toolName.toLowerCase();
        const rawArgs = payload.arguments ?? payload.input ?? '';
        const parsedArgs = safeJsonParse(rawArgs);
        const argsStr = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs);
        pendingToolLabels.push(describeCodexTool(toolName, parsedArgs));

        if (lower === 'spawn_agent' || lower.endsWith('.spawn_agent') || lower === 'agents.spawn') {
          const subRole = String(parsedArgs.role || parsedArgs.agent_type || parsedArgs.name || 'subagent');
          const subModel = String(parsedArgs.model || currentModel);
          const subTask = String(parsedArgs.message || parsedArgs.prompt || parsedArgs.task || '').replace(/\s+/g, ' ').slice(0, 120);
          const subId = String(payload.call_id || `sub_${subagents.length + 1}`);
          subagents.push({ id: subId, typeName: 'spawn_agent', role: subRole, model: subModel, task: subTask, steps: 1, cost: 0 });
          bgTimeline.push({
            id: subId, ts, typeName: 'spawn_agent', role: subRole, model: subModel, task: subTask, cost: 0,
            trigger: { key: 'model:subagent', label: subRole, kind: 'model', mode: 'auto' },
          });
        }

        if (lower.includes('patch') || lower.includes('edit') || lower.includes('write')) {
          const patchEdits = extractPatchEditsFromToolArgs(rawArgs, parsedArgs);
          if (patchEdits.length > 0) {
            for (const ed of patchEdits) {
              editedFiles.add(ed.filePath);
              fileEditCounts.set(ed.filePath, (fileEditCounts.get(ed.filePath) || 0) + 1);
              if (!touchedFiles.includes(ed.filePath)) touchedFiles.push(ed.filePath);
              pendingWeights[classifyFilePath(ed.filePath)] += Math.min(argsStr.length, 4000);
              grossLinesAdded += ed.linesAdded;
              outcomeTracker.recordEdit(ed);
            }
          } else {
            const files = extractEditedFilesFromToolArgs(argsStr);
            for (const f of files) {
              editedFiles.add(f);
              fileEditCounts.set(f, (fileEditCounts.get(f) || 0) + 1);
              if (!touchedFiles.includes(f)) touchedFiles.push(f);
              pendingWeights[classifyFilePath(f)] += Math.min(argsStr.length, 4000);
              outcomeTracker.recordEdit({ filePath: f, linesAdded: 0, linesDeleted: 0 });
            }
            if (files.length === 0) {
              editedFiles.add(`edit_${editedFiles.size + 1}`);
              pendingWeights.code += Math.min(argsStr.length, 2000);
              outcomeTracker.recordEdit({ filePath: '', linesAdded: 0, linesDeleted: 0 });
            }
          }
        }
        if (lower === 'shell' || lower === 'exec_command' || lower === 'local_shell' || lower === 'bash' || lower.includes('command')) {
          commandsRun += 1;
          outcomeTracker.recordCommand();
          pendingWeights.terminal += 200;
          const cmdText = Array.isArray(parsedArgs.command)
            ? parsedArgs.command.join(' ')
            : String(parsedArgs.command || parsedArgs.cmd || argsStr || '');
          const cmdKind = isCommitCommand(cmdText) ? 'commit' : isVerifyCommand(cmdText) ? 'verify' : 'other';
          const callId = String(payload.call_id || '');
          if (callId) pendingCmdCalls.set(callId, cmdKind);
        }
      } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
        const outText = String(payload.output || '');
        const callId = String(payload.call_id || '');
        const cmdKind = callId && pendingCmdCalls.has(callId) ? pendingCmdCalls.get(callId) : null;
        if (callId) pendingCmdCalls.delete(callId);

        pendingWeights.terminal += Math.min(outText.length, 6000);
        const exitCode = payload.exit_code ?? payload.exitCode ?? payload.status ?? null;
        const failed = isCommandOutputFailed(outText, exitCode);
        if (failed) {
          errorSteps += 1;
          outcomeTracker.recordToolError();
        }
        if (cmdKind === 'verify') {
          if (!failed) greenChecks += 1;
          outcomeTracker.recordVerifyResult({ passed: !failed, hadEdits: editedFiles.size > 0 });
        } else if (cmdKind === 'commit') {
          if (!failed) gitCommits += 1;
          outcomeTracker.recordCommitResult({ passed: !failed });
        }
      }
      continue;
    }

    if (type === 'event_msg' && payload.type === 'token_count') {
      const info = payload.info || {};
      if (Number(info.model_context_window) > 0) modelContextWindow = Number(info.model_context_window);
      const rl = parseRateLimits(payload.rate_limits);
      if (rl) latestRateLimits = rl;

      const lastUsage = normalizeUsageBlock(info.last_token_usage);
      const cumUsage = normalizeUsageBlock(info.total_token_usage);

      let stepDelta = null;
      if (lastUsage && lastUsage.total > 0) {
        stepDelta = lastUsage;
        if (cumUsage) prevCumulative = cumUsage;
      } else if (cumUsage && cumUsage.total > 0) {
        if (!prevCumulative) {
          stepDelta = cumUsage;
        } else {
          const dFresh = Math.max(0, cumUsage.freshInput - prevCumulative.freshInput);
          const dCache = Math.max(0, cumUsage.cached - prevCumulative.cached);
          const dOut = Math.max(0, cumUsage.output - prevCumulative.output);
          const dTotalIn = Math.max(0, cumUsage.totalInput - prevCumulative.totalInput);
          if (dFresh + dCache + dOut > 0) {
            stepDelta = {
              totalInput: dTotalIn || dFresh + dCache,
              freshInput: dFresh,
              cached: dCache,
              output: dOut,
              reasoning: Math.max(0, cumUsage.reasoning - prevCumulative.reasoning),
              total: dFresh + dCache + dOut,
            };
          }
        }
        prevCumulative = cumUsage;
      }

      if (!stepDelta || stepDelta.total === 0) continue;
      hasExactTokens = true;
      recordStep(stepDelta, ts, false);
    }
  }

  const totalProcessed = totalInp + totalCache + totalOut;
  const avgWindow = plannerSteps > 0 ? Math.round(sumWindows / plannerSteps) : 0;
  const baseWin = startWindow || START_BASELINE_WINDOW;
  const stepMultiplier = currentWindow > 0 ? Number(Math.max(1, currentWindow / Math.max(baseWin, 10_000)).toFixed(1)) : 1;
  const cacheHitRate = totalInp + totalCache > 0 ? Math.round((totalCache / (totalInp + totalCache)) * 100) : 0;

  const activeSpec = resolveCodexModelSpec(currentModel, pricing);
  const cacheSavingsUsd = Math.max(
    0,
    (totalCache * Math.max(0, Number(activeSpec.input || 0) - Number(activeSpec.cacheRead || 0))) / 1_000_000,
  );

  const repeatedFileEdits = [...fileEditCounts.values()].reduce((acc, c) => acc + Math.max(0, c - 3), 0);
  const { score, grade, penalties } = computeCodexKpi({
    plannerSteps, largeSpikeSteps, errorSteps, repeatedFileEdits,
    currentWindow, yellowWindow: YELLOW_WINDOW, redWindow: RED_WINDOW,
    editedFilesCount: editedFiles.size, substantialReplies, cacheHitRate, greenChecks, gitCommits,
  });

  const modelTierThreshold = Number(activeSpec.tieredThreshold || pricing?.tieredThreshold || 272_000);
  const modelTierMult = Number(activeSpec.tieredMultiplier || 1);
  const sessionReset = evaluateSessionReset({ totalProcessed, compactCount, settings: {} });

  return {
    agent: 'codex', convId: sessionId, cwd, project: inferProjectFromPath(cwd, 'General'),
    plannerSteps, toolSummary: [], touchedFiles: touchedFiles.slice(0, 4), grandSteps: plannerSteps,
    userTurns, modelSwitches, byModel: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    subByModel: [], subagents, triggerBreakdown: [], subagentTriggers: [],
    totalInp, totalCache, totalOut, totalProcessed,
    grandInp: totalInp, grandCache: totalCache, grandOut: totalOut, grandTotalTokens: totalProcessed,
    sessionReset, ownCost, subCost: 0, grandCost: ownCost,
    currentWindow, maxWindow, avgWindow, modelContextWindow, startWindow: baseWin, stepMultiplier, cacheHitRate,
    isCodingMode: editedFiles.size > 0 || commandsRun > 0,
    editedFilesCount: editedFiles.size, grossLinesAdded,
    costPer1kLoc: grossLinesAdded > 0 ? Number(((ownCost / grossLinesAdded) * 1000).toFixed(2)) : null,
    unpricedModels: [...unpricedModels], routingMap: {}, preEditSteps: 0,
    greenChecks, gitCommits, commandsRun, substantialReplies, truncatedToolOutputs: 0,
    largeSpikeSteps, errorSteps, hookBlocks: 0, repeatedFileEdits, flagshipRoutineSteps: 0,
    routingSavingsUsd: 0, compactCount, compactSavingsUsd: 0, cacheSavingsUsd, totalSavingsUsd: cacheSavingsUsd,
    currentTierMultiplier, modelTierThreshold, modelTierMult, isFlatTier: modelTierMult <= 1,
    lastStepCost, counterfactualMaxCost: ownCost + cacheSavingsUsd, maxSpecLabel: activeSpec.label,
    penalties, score, grade, timeline, bgTimeline, codexRateLimits: latestRateLimits,
    outcome: finalizeOutcome(outcomeTracker, { totalCost: ownCost, userTurns, substantialReplies, commandsRun }),
  };
}
