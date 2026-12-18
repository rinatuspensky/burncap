import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadBurnCapSettings,
  evaluateSessionReset,
  createOutcomeTracker,
  finalizeOutcome,
  aggregateOutcomeMetrics,
  isVerifyCommand,
  isCommitCommand,
  isCommandOutputFailed,
} from '../../core/index.mjs';
import { detectUserTurnTriggers, extractSkillNameFromPath } from './triggers.mjs';
import { loadPricing, getModelSpec, getBaseModelName, calcStepCost, START_BASELINE_WINDOW } from './pricing.mjs';
import {
  countTextLines,
  shortFileBase,
  classifyToolCall,
  splitOutputTokens,
  allocateInputWeights,
  aggregateSubagentTimelines,
  computeSavingsAndEfficiency,
  buildToolSummary,
  buildTriggerBreakdown,
} from './kpi-and-steps.mjs';
import { parseSubagentToolCall, collectSubagentIdsFromOutput, analyzeChildSubagents } from './subagents.mjs';

export const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function parseEditArrayArg(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('[')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function countLinesInTruncatedEditsJson(raw) {
  if (typeof raw !== 'string' || !raw.trim().startsWith('[')) return { added: 0, deleted: 0 };
  let added = 0;
  let deleted = 0;
  const fieldRe = /"(Replacement|ReplacementContent|Target|TargetContent)"\s*:\s*"((?:\\.|[^"\\])*)/g;
  let m;
  while ((m = fieldRe.exec(raw)) !== null) {
    const key = m[1];
    const body = m[2] || '';
    const lines = body ? (body.match(/\\r?\\n/g) || []).length + 1 : 0;
    if (key === 'Replacement' || key === 'ReplacementContent') added += lines;
    else deleted += lines;
  }
  return { added, deleted };
}

export function resolveTranscript(convId, explicitPath = '') {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  if (!convId || convId === 'unknown') return '';
  const logsDir = path.join(BRAIN_DIR, convId, '.system_generated', 'logs');
  const fullCandidate = path.join(logsDir, 'transcript_full.jsonl');
  if (fs.existsSync(fullCandidate)) {
    try {
      if (fs.statSync(fullCandidate).size < 25 * 1024 * 1024) return fullCandidate;
    } catch { /* fallback to compact */ }
  }
  const candidate = path.join(logsDir, 'transcript.jsonl');
  return fs.existsSync(candidate) ? candidate : '';
}

export function analyzeSingleNoSubagents(convId, tf, pricing) {
  const visited = new Set();
  for (let i = 0; i < 16; i += 1) visited.add(`skip-${i}`);
  return analyzeConversation(convId, tf, pricing, visited);
}

/**
 * Analyzes a conversation transcript (+ discovered child subagent transcripts up to depth 3).
 */
export function analyzeConversation(convId, explicitTranscriptPath = '', pricing = loadPricing(), visited = new Set(), depth = 0) {
  if (visited.has(convId)) return null;
  visited.add(convId);

  const transcriptPath = resolveTranscript(convId, explicitTranscriptPath);
  if (!transcriptPath) return null;

  const raw = fs.readFileSync(transcriptPath, 'utf8');
  const lines = raw.split('\n').filter(Boolean);

  const byModel = new Map();
  const stepTokens = [];
  const timeline = [];
  const editedFiles = new Set();
  const fileEditCounts = new Map();
  const toolCounts = new Map();
  const touchedFiles = [];
  const touchedFileSet = new Set();
  const subagentIds = new Set();
  const subagentMeta = new Map();
  const pendingSubagentCalls = [];
  const unpricedModels = new Set();
  const triggerMap = new Map();
  const outcomeTracker = createOutcomeTracker();
  let currentTurnTriggers = [];

  function ensureTriggerBucket(trItem, incrementHit = false) {
    if (!trItem || !trItem.key) return null;
    if (!triggerMap.has(trItem.key)) {
      triggerMap.set(trItem.key, {
        key: trItem.key, label: trItem.label, kind: trItem.kind, mode: trItem.mode || 'auto',
        hits: 0, directSteps: 0, directCost: 0, subagentCount: 0, subagentSteps: 0, subagentCost: 0, subagents: [],
      });
    }
    const bucket = triggerMap.get(trItem.key);
    if (bucket.mode !== 'manual' && trItem.mode === 'manual') bucket.mode = 'manual';
    if (incrementHit) bucket.hits += 1;
    return bucket;
  }

  let plannerSteps = 0, userTurns = 0, modelSwitches = 0, modelSwitchCacheRebuilds = 0, prevModel = '', grossLinesAdded = 0;
  let totalInp = 0, totalCache = 0, totalOut = 0, currentWindow = 0, startWindow = 0, maxWindow = 0, windowSum = 0;
  let truncatedToolOutputs = 0, largeSpikeSteps = 0, errorSteps = 0, hookBlocks = 0, commandsRun = 0;
  let substantialReplies = 0, subagentCallsPending = 0, firstEditStep = 0, greenChecks = 0, gitCommits = 0, hasPendingTurn = false;
  let prevWin = 0, maxMainStepIndex = -1, runningCumCost = 0, pendingCompaction = false;
  let lastMainTimelinePt = null;
  let ownWebSearchHits = 0, ownWebSearchCost = 0, lastEventTs = '';
  const localBgTimeline = [];
  const hookBlockTimestamps = [];
  let pendingToolKinds = [], pendingCmdKinds = [];
  let pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };

  for (const line of lines) {
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    if (obj.created_at) lastEventTs = obj.created_at;

    if (obj.type === 'CHECKPOINT') {
      if (Number.isFinite(obj.step_index)) maxMainStepIndex = Math.max(maxMainStepIndex, obj.step_index);
      pendingCompaction = true;
      continue;
    }

    if (obj.type === 'USER_INPUT') {
      userTurns += 1;
      hasPendingTurn = true;
      outcomeTracker.recordUserInput();
      const txt = String(obj.content || '');
      if (/<USER_REQUEST>\s*\/compact\s*<\/USER_REQUEST>/i.test(txt)) pendingCompaction = true;
      currentTurnTriggers = detectUserTurnTriggers(txt);
      for (const trItem of currentTurnTriggers) {
        if (trItem.key !== 'cmd:/compact') ensureTriggerBucket(trItem, true);
      }
      const hasImg =
        txt.includes('.user_uploaded') || txt.includes('image/') ||
        /\.(png|jpe?g|webp|gif)\b/i.test(txt) || (Array.isArray(obj.attachments) && obj.attachments.length > 0);
      pendingWeights.user += Math.max(120, txt.length) + (hasImg ? 4000 : 0);
      continue;
    }

    if (obj.type === 'PLANNER_RESPONSE') {
      plannerSteps += 1;
      const modelId = obj.model || 'unknown';
      const switchedHere = Boolean(prevModel && prevModel !== modelId);
      if (switchedHere) modelSwitches += 1;
      prevModel = modelId;

      const inp = Number(obj.input_tokens || 0);
      const cache = Number(obj.cache_read_tokens || 0);
      const rawOut = Number(obj.output_tokens || 0);
      const explicitThink = Number(obj.thinking_tokens || 0);
      const win = inp + cache;
      const { out, outThink, outAnswer, outText, outTools } = splitOutputTokens(obj, rawOut, explicitThink);

      const stepIdx = Number(obj.step_index);
      const isStaleParallelStep = Number.isFinite(stepIdx) && maxMainStepIndex >= 0 && stepIdx <= maxMainStepIndex - 3;

      if (!isStaleParallelStep) {
        if (Number.isFinite(stepIdx)) maxMainStepIndex = Math.max(maxMainStepIndex, stepIdx);
        if (plannerSteps === 1 && win > 0) startWindow = win;
        if (win > 0) {
          currentWindow = win;
          windowSum += win;
          if (win > maxWindow) maxWindow = win;
        }
        if (plannerSteps > 1 && inp >= 14_000) largeSpikeSteps += 1;
      }

      const compactedHere = !isStaleParallelStep && plannerSteps > 1 && pendingCompaction;
      if (!isStaleParallelStep) pendingCompaction = false;

      const { inpCacheRebuild, inpCode, inpDocs, inpTerm, inpUser } = allocateInputWeights({
        plannerSteps, inp, cache, prevWin, compactedHere, pendingWeights,
      });

      if (!isStaleParallelStep && win > 0) prevWin = win;
      pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };
      pendingToolKinds = [];
      pendingCmdKinds = [];

      totalInp += inp;
      totalCache += cache;
      totalOut += out;
      stepTokens.push({ modelId, inp, cache, out, win });

      const spec = getModelSpec(pricing, modelId);
      if (spec.isFallback && modelId && modelId !== 'unknown') unpricedModels.add(modelId);
      const tierThresh = spec.tieredThreshold || pricing.tieredThreshold || 200_000;
      const modelTierMult = Number(spec.tieredMultiplier ?? 1);
      const stepCost = calcStepCost(spec, tierThresh, inp, cache, out);
      const tierMult = win > tierThresh ? modelTierMult : 1.0;
      const overpay2xUsd = tierMult > 1.01 ? stepCost * (1 - 1 / tierMult) : 0;
      const isInpSpike = !isStaleParallelStep && plannerSteps > 1 && inp >= 14_000;
      let cacheRebuildUsd = 0;
      if (!isStaleParallelStep && switchedHere && !compactedHere && win > 60_000 && inp > 14_000) {
        modelSwitchCacheRebuilds += 1;
        const rebuildTokens = Math.min(inp, Math.max(inpCacheRebuild || 0, inp - 4_000));
        if (rebuildTokens > 0) {
          const cachedStepCost = calcStepCost(spec, tierThresh, inp - rebuildTokens, cache + rebuildTokens, out);
          cacheRebuildUsd = Math.max(0, stepCost - cachedStepCost);
        }
      }
      outcomeTracker.recordStep({ stepCost, overpay2xUsd, cacheRebuildUsd });
      const stepQuota = stepCost * (spec.quotaWeight || 1.0);
      const baseModel = getBaseModelName(spec.label);
      runningCumCost += stepCost;

      if (!isStaleParallelStep) {
        const activeTurnTr = currentTurnTriggers.filter((t) => t.key !== 'cmd:/compact');
        if (activeTurnTr.length > 0) {
          const share = stepCost / activeTurnTr.length;
          for (const trItem of activeTurnTr) {
            const bucket = ensureTriggerBucket(trItem);
            if (bucket) { bucket.directSteps += 1; bucket.directCost += share; }
          }
        }
      }

      const stepWebSearch = Array.isArray(obj.tool_calls)
        ? obj.tool_calls.filter((tc) => tc?.name === 'search_web' || tc?.name === 'read_url_content' || tc?.name === 'web_search').length
        : 0;
      if (stepWebSearch > 0) {
        ownWebSearchHits += stepWebSearch;
        ownWebSearchCost += stepCost;
      }

      if (isStaleParallelStep) {
        localBgTimeline.push({ ts: obj.created_at || '', model: spec.label, baseModel, convId, stepCost, stepQuota, inp, cache, out, webSearch: stepWebSearch, source: 'parallel' });
        if (timeline.length > 0) timeline[timeline.length - 1].cumCost = runningCumCost;
      } else {
        const pt = {
          idx: plannerSteps, ts: obj.created_at || '', modelId, model: spec.label, baseModel,
          win, inp, inpCacheRebuild, inpCode, inpDocs, inpTerm, inpUser,
          cache, out, outAnswer, outText, outTools, outThink,
          stepCost, stepQuota, cumCost: runningCumCost, switched: switchedHere, compacted: compactedHere,
          tierMult: modelTierMult,
          ...(modelTierMult > 1 ? { tierThreshold: tierThresh } : {}),
          ...(overpay2xUsd > 0.0001 ? { overpayUsd: overpay2xUsd } : {}),
          ...(cacheRebuildUsd > 0.0001 ? { cacheRebuildUsd } : {}),
          ...(isInpSpike ? { inpSpike: true } : {}),
          ...(stepWebSearch > 0 ? { webSearch: stepWebSearch } : {}),
        };
        timeline.push(pt);
        lastMainTimelinePt = pt;
      }

      const prevAgg = byModel.get(modelId) || {
        modelId, label: spec.label, baseModel, quotaLabel: spec.quotaLabel, quotaWeight: spec.quotaWeight,
        steps: 0, inp: 0, cache: 0, out: 0, cost: 0, quotaUnits: 0,
      };
      prevAgg.steps += 1; prevAgg.inp += inp; prevAgg.cache += cache; prevAgg.out += out;
      prevAgg.cost += stepCost; prevAgg.quotaUnits += stepQuota;
      byModel.set(modelId, prevAgg);

      const hasToolCalls = Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0;
      hasPendingTurn = hasToolCalls;
      if (typeof obj.content === 'string') {
        const trimmedLen = obj.content.trim().length;
        if (trimmedLen >= 220 || (!hasToolCalls && trimmedLen >= 40)) substantialReplies += 1;
      }
      subagentCallsPending = 0;
      pendingSubagentCalls.length = 0;

      if (Array.isArray(obj.tool_calls)) {
        const editedBeforeStep = new Set(editedFiles);
        for (const tc of obj.tool_calls) {
          pendingToolKinds.push(classifyToolCall(tc));
          const name = tc?.name || '';
          const args = tc?.args || {};
          if (name) toolCounts.set(name, (toolCounts.get(name) || 0) + 1);
          const candidatePath = args.Path || args.path || args.FilePath || args.TargetFile || args.Arguments?.relative_path || '';
          if (candidatePath && touchedFiles.length < 6) {
            const base = shortFileBase(candidatePath);
            if (base && !touchedFileSet.has(base)) { touchedFileSet.add(base); touchedFiles.push(base); }
          }
          if (name === 'read_file') {
            const autoSkill = extractSkillNameFromPath(args.Path || args.path || '');
            if (autoSkill) {
              const already = currentTurnTriggers.find(
                (t) => t.key === `skill:${autoSkill}:manual` || t.key === `skill:${autoSkill}:auto` || t.key === `skill:${autoSkill}`,
              );
              if (!already) {
                const autoTr = { key: `skill:${autoSkill}:auto`, label: autoSkill, kind: 'skill', mode: 'auto' };
                currentTurnTriggers.push(autoTr);
                ensureTriggerBucket(autoTr, true);
              }
            }
          }
          if (
            name === 'edit_file' || name === 'write_file' ||
            name === 'replace_file_content' || name === 'multi_replace_file_content' || name === 'write_to_file'
          ) {
            const p = String(args.Path || args.TargetFile || args.FilePath || args.path || '').replace(/^"+|"+$/g, '');
            const isArtifact = Boolean(args.ArtifactMetadata) || p.includes('\\brain\\') || p.includes('/brain/');
            if (p && !p.includes('\\scratch\\inspect-') && !isArtifact) {
              if (!firstEditStep) firstEditStep = plannerSteps;
              if (editedBeforeStep.has(p) && !isStaleParallelStep && lastMainTimelinePt) {
                lastMainTimelinePt.rework = true;
              }
              editedFiles.add(p);
              fileEditCounts.set(p, (fileEditCounts.get(p) || 0) + 1);
              let added = 0;
              let deleted = 0;
              if (name === 'write_file' || name === 'write_to_file') {
                added = countTextLines(args.CodeContent || args.Content || args.content);
              } else if (name === 'multi_replace_file_content') {
                const chunks = parseEditArrayArg(args.ReplacementChunks);
                if (chunks) {
                  for (const ch of chunks) {
                    added += countTextLines(ch?.ReplacementContent);
                    deleted += countTextLines(ch?.TargetContent);
                  }
                } else {
                  const est = countLinesInTruncatedEditsJson(args.ReplacementChunks);
                  added += est.added;
                  deleted += est.deleted;
                }
              } else if (name === 'replace_file_content') {
                added = countTextLines(args.ReplacementContent);
                deleted = countTextLines(args.TargetContent);
              } else if (args.Edits !== undefined) {
                const edits = parseEditArrayArg(args.Edits);
                if (edits) {
                  for (const ed of edits) {
                    added += countTextLines(ed?.Replacement);
                    deleted += countTextLines(ed?.Target);
                  }
                } else {
                  const est = countLinesInTruncatedEditsJson(args.Edits);
                  added += est.added;
                  deleted += est.deleted;
                }
              } else {
                added = countTextLines(args.Replacement);
                deleted = countTextLines(args.Target);
              }
              grossLinesAdded += added;
              outcomeTracker.recordEdit({ filePath: p, linesAdded: added, linesDeleted: deleted });
            }
            pendingCmdKinds.push(null);
          } else if (name === 'call_mcp_tool') {
            const srv = String(args.ServerName || '').toLowerCase();
            const mt = String(args.ToolName || '').toLowerCase();
            if (srv === 'serena' && /^(replace_|insert_|rename_symbol)/i.test(mt)) {
              const rel = String(args.Arguments?.relative_path || '').trim();
              if (rel) {
                if (!firstEditStep) firstEditStep = plannerSteps;
                if (editedBeforeStep.has(rel) && !isStaleParallelStep && lastMainTimelinePt) {
                  lastMainTimelinePt.rework = true;
                }
                editedFiles.add(rel);
                fileEditCounts.set(rel, (fileEditCounts.get(rel) || 0) + 1);
                const added = countTextLines(args.Arguments?.body || args.Arguments?.repl || args.Arguments?.replacement);
                const deleted = countTextLines(args.Arguments?.target || args.Arguments?.old_content);
                grossLinesAdded += added;
                outcomeTracker.recordEdit({ filePath: rel, linesAdded: added, linesDeleted: deleted });
              }
            }
            pendingCmdKinds.push(null);
          } else if (name === 'run_command') {
            commandsRun += 1;
            outcomeTracker.recordCommand();
            const cmdLine = String(args.CommandLine || args.commandLine || '');
            pendingCmdKinds.push(isCommitCommand(cmdLine) ? 'commit' : isVerifyCommand(cmdLine) ? 'verify' : 'other');
          } else if (name === 'invoke_subagent' || name === 'swarm' || name === 'run_workflow') {
            const parsed = parseSubagentToolCall(name, args, spec.label, currentTurnTriggers);
            if (parsed) { subagentCallsPending += 1; pendingSubagentCalls.push(parsed); }
            pendingCmdKinds.push(null);
          } else if (name === 'send_message' && args.Recipient) {
            const rec = String(args.Recipient).replace(/^"+|"+$/g, '');
            if (UUID_RE.test(rec) && rec !== convId) subagentIds.add(rec);
            UUID_RE.lastIndex = 0;
            pendingCmdKinds.push(null);
          } else {
            pendingCmdKinds.push(null);
          }
        }
      }
      continue;
    }

    if (obj.type === 'GENERIC' || obj.type === 'ERROR_MESSAGE') {
      const content = String(obj.content || '');
      const errText = String(obj.error || '');
      const kind = pendingToolKinds.length > 0 ? pendingToolKinds.shift() : 'docs';
      const cmdKind = pendingCmdKinds.length > 0 ? pendingCmdKinds.shift() : null;
      pendingWeights[kind] = (pendingWeights[kind] || 0) + Math.max(80, content.length + errText.length);

      subagentCallsPending = collectSubagentIdsFromOutput({
        content, convId, brainDir: BRAIN_DIR, subagentCallsPending, pendingSubagentCalls, subagentIds, subagentMeta,
      });

      if (obj.status === 'ERROR' || obj.type === 'ERROR_MESSAGE') {
        const isHookBlock = errText.includes('hook') || /anti-bloat-guard|thrashing-watchdog|prod-safety-gate|sql-schema-guard|test-runner-guard|burncap-anti-bloat|burncap-thrashing/.test(content);
        if (isHookBlock) { hookBlocks += 1; hookBlockTimestamps.push(obj.created_at || lastEventTs); } else { errorSteps += 1; if (lastMainTimelinePt) lastMainTimelinePt.error = true; }
        outcomeTracker.recordToolError();
        if (cmdKind === 'verify') outcomeTracker.recordVerifyResult({ passed: false, hadEdits: editedFiles.size > 0 });
        else if (cmdKind === 'commit') outcomeTracker.recordCommitResult({ passed: false });
      } else if (cmdKind === 'verify') {
        const passed = !isCommandOutputFailed(content, obj.status);
        if (passed) greenChecks += 1;
        outcomeTracker.recordVerifyResult({ passed, hadEdits: editedFiles.size > 0 });
      } else if (cmdKind === 'commit') {
        const passed = !isCommandOutputFailed(content, obj.status);
        if (passed) gitCommits += 1;
        outcomeTracker.recordCommitResult({ passed });
      }

      if (content.includes("The tool's output was truncated") || content.includes('Partial read (lines')) {
        truncatedToolOutputs += 1;
      }
    }
  }

  const { subagents, routingMap } = analyzeChildSubagents({
    depth, subagentIds, subagentMeta, visited, pricing,
    analyzeConversationFn: analyzeConversation, ensureTriggerBucket, unpricedModels,
  });

  const subCost = subagents.reduce((s, a) => s + a.grandCost, 0);
  const subInp = subagents.reduce((s, a) => s + a.grandInp, 0);
  const subCache = subagents.reduce((s, a) => s + a.grandCache, 0);
  const subOut = subagents.reduce((s, a) => s + a.grandOut, 0);
  const subSteps = subagents.reduce((s, a) => s + a.grandSteps, 0);
  const subWebSearchHits = subagents.reduce((s, a) => s + (a.webSearch?.hits || 0), 0);
  const subWebSearchCost = subagents.reduce((s, a) => s + (a.webSearch?.cost || 0), 0);
  const { subByModel, bgTimeline } = aggregateSubagentTimelines(subagents, localBgTimeline);

  const ownCost = [...byModel.values()].reduce((s, m) => s + m.cost, 0);
  const grandCost = ownCost + subCost;

  if (timeline.length > 0 && subCost > 0) {
    const rootParallelSet = new Set(localBgTimeline);
    const subStepsTimeline = bgTimeline.filter((b) => !rootParallelSet.has(b));
    let subCursor = 0;
    let runningSubCost = 0;
    const lastIdx = timeline.length - 1;
    for (let i = 0; i < timeline.length; i++) {
      if (i === lastIdx) {
        runningSubCost = subCost;
      } else {
        const ptMs = timeline[i].ts ? Date.parse(timeline[i].ts) : NaN;
        if (Number.isFinite(ptMs)) {
          while (subCursor < subStepsTimeline.length) {
            const bMs = subStepsTimeline[subCursor].ts ? Date.parse(subStepsTimeline[subCursor].ts) : NaN;
            if (!Number.isFinite(bMs) || bMs > ptMs) break;
            runningSubCost += subStepsTimeline[subCursor].stepCost || 0;
            subCursor += 1;
          }
        }
      }
      timeline[i].cumCost = (timeline[i].cumCost || 0) + runningSubCost;
    }
  }
  const grandInp = totalInp + subInp;
  const grandCache = totalCache + subCache;
  const grandOut = totalOut + subOut;
  const grandSteps = plannerSteps + subSteps;
  const grandTotalTokens = grandInp + grandCache + grandOut;

  const kpi = computeSavingsAndEfficiency({
    pricing, byModel, stepTokens, timeline, ownCost, plannerSteps, windowSum,
    truncatedToolOutputs, largeSpikeSteps, errorSteps, hookBlocks, hookBlockTimestamps, fileEditCounts,
    editedFilesSize: editedFiles.size, firstEditStep, substantialReplies, userTurns, greenChecks, gitCommits,
  });

  const lastPt = timeline.length > 0 ? timeline[timeline.length - 1] : null;
  const lastSpec = lastPt ? getModelSpec(pricing, lastPt.modelId || lastPt.model) : null;
  const modelTierThreshold = lastSpec?.tieredThreshold || pricing.tieredThreshold || 200_000;
  const modelTierMult = lastSpec?.tieredMultiplier ?? 2.0;
  const isFlatTier = modelTierMult <= 1.01;
  const currentTierMultiplier = !isFlatTier && currentWindow > modelTierThreshold ? modelTierMult : 1.0;

  const cacheHitRate = grandInp + grandCache > 0 ? Math.round((grandCache / (grandInp + grandCache)) * 100) : 0;
  const stepMultiplier = currentWindow > 0 ? Number((currentWindow / Math.max(15_000, startWindow || START_BASELINE_WINDOW)).toFixed(1)) : 1.0;
  const totalProcessed = totalInp + totalCache + totalOut;
  const sessionReset = evaluateSessionReset({ totalProcessed, compactCount: kpi.compactCount, settings: loadBurnCapSettings() });

  const subagentTriggers = [...subagentMeta.entries()].map(([subId, meta]) => ({
    subId, role: meta.role || meta.typeName || '',
    trigger: meta.trigger || { key: 'model:subagent', label: 'subagent', kind: 'model', mode: 'auto' },
  }));

  const ownOutcome = finalizeOutcome(outcomeTracker, { totalCost: ownCost, userTurns, substantialReplies, commandsRun, isInProgress: hasPendingTurn });
  let outcome = ownOutcome;
  if (subagents.length > 0) {
    const merged = aggregateOutcomeMetrics([
      { outcome: ownOutcome, cost: ownCost },
      ...subagents.filter((a) => a?.outcome).map((a) => ({ outcome: a.outcome, cost: a.grandCost })),
    ]);
    outcome = {
      ...merged,
      checks: {
        ...merged.checks,
        unverified: merged.mode === 'code' && merged.checks.green === 0 && merged.checks.commits === 0,
      },
      interventions: userTurns,
    };
  }

  return {
    convId, plannerSteps, toolSummary: buildToolSummary(toolCounts), touchedFiles: touchedFiles.slice(0, 4),
    grandSteps, userTurns, modelSwitches, modelSwitchCacheRebuilds,
    byModel: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    subByModel, subagents, triggerBreakdown: buildTriggerBreakdown(triggerMap), subagentTriggers,
    webSearch: {
      hits: ownWebSearchHits + subWebSearchHits,
      ownHits: ownWebSearchHits,
      subHits: subWebSearchHits,
      cost: ownWebSearchCost + subWebSearchCost,
    },
    totalInp, totalCache, totalOut, totalProcessed,
    grandInp, grandCache, grandOut, grandTotalTokens, sessionReset,
    ownCost, subCost, grandCost, currentWindow, maxWindow, avgWindow: kpi.avgWindow,
    startWindow: startWindow || START_BASELINE_WINDOW, stepMultiplier, cacheHitRate,
    isCodingMode: kpi.isCodingMode, editedFilesCount: editedFiles.size, grossLinesAdded,
    costPer1kLoc: grossLinesAdded > 0 ? Number(((grandCost / grossLinesAdded) * 1000).toFixed(2)) : null,
    unpricedModels: [...unpricedModels], routingMap, preEditSteps: kpi.preEditSteps,
    greenChecks, gitCommits, commandsRun, substantialReplies,
    truncatedToolOutputs, largeSpikeSteps, errorSteps, hookBlocks, hookBlockTimestamps,
    repeatedFileEdits: kpi.repeatedFileEdits, flagshipRoutineSteps: kpi.flagshipRoutineSteps,
    routingSavingsUsd: kpi.routingSavingsUsd, compactCount: kpi.compactCount, compactSavingsUsd: kpi.compactSavingsUsd,
    totalSavingsUsd: kpi.totalSavingsUsd, currentTierMultiplier, modelTierThreshold, modelTierMult, isFlatTier,
    lastStepCost: lastPt ? lastPt.stepCost || 0 : 0,
    counterfactualMaxCost: kpi.counterfactualMaxCost, maxSpecLabel: kpi.maxSpec?.label || '',
    penalties: kpi.penalties, stepsPerUnit: kpi.stepsPerUnit, score: kpi.score, grade: kpi.grade, timeline, bgTimeline,
    outcome,
  };
}
