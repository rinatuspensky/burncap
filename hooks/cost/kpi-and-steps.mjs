import path from 'node:path';
import { getLocalDateStr } from '../../core/index.mjs';
import { getModelSpec, getBaseModelName, calcStepCost, YELLOW_WINDOW, RED_WINDOW } from './pricing.mjs';

export function countTextLines(str) {
  if (!str || typeof str !== 'string') return 0;
  let text = str;
  // Antigravity transcript.jsonl often stores tool string args as JSON-encoded strings ("\"a\\nb\"").
  if (text.length >= 2 && text.startsWith('"')) {
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed === 'string') text = parsed;
    } catch {
      // Truncated JSON string: count both real newlines and escaped \n sequences.
      const unquoted = text.slice(1).replace(/"$/, '');
      const realNl = (unquoted.match(/\r?\n/g) || []).length;
      const escNl = (unquoted.match(/\\r?\\n/g) || []).length;
      return Math.max(1, realNl + escNl + 1);
    }
  }
  if (!text) return 0;
  return text.split(/\r?\n/).length;
}

export function summarizeSubagentTask(raw, maxLen = 140) {
  let s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (m) s = m[1].trim();
  s = s.replace(/The following is a\s*<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, ' ');
  s = s.replace(/The following is a\s*<SYSTEM_MESSAGE>[\s\S]*/gi, ' ');
  s = s.replace(/<\/?(?:original_task|prior_attempt|user_request|system_message|context)[^>]*>/gi, ' ');
  s = s.replace(/\*{0,2}(?:Task|Additional Context)\*{0,2}\s*:\s*/gi, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > maxLen) return `${s.slice(0, maxLen - 1).trimEnd()}…`;
  return s;
}

export function shortFileBase(rawPath) {
  const clean = String(rawPath || '').replace(/^"+|"+$/g, '').trim();
  if (!clean) return '';
  const base = path.basename(clean);
  if (!base || base === '.' || base === '..') return '';
  return base;
}

export function classifyToolCall(tc) {
  const name = String(tc?.name || '');
  const args = tc?.args || {};
  if (name === 'run_command' || name === 'manage_task') return 'terminal';
  if (name === 'read_file' || name === 'edit_file' || name === 'write_file') {
    const p = String(args.Path || '').toLowerCase().replace(/\\/g, '/');
    if (
      p.includes('skill.md') ||
      p.includes('agents.md') ||
      p.includes('readme.md') ||
      p.includes('implementation_plan') ||
      p.includes('north_star') ||
      p.includes('walkthrough.md') ||
      p.includes('instructions.md') ||
      p.includes('/skills/') ||
      p.includes('/rules/') ||
      p.includes('/builtin/') ||
      p.includes('/brain/') ||
      p.includes('/mcp/') ||
      (p.includes('/.gemini/') && p.endsWith('.md'))
    ) {
      return 'docs';
    }
    return 'code';
  }
  if (name === 'call_mcp_tool') {
    const srv = String(args.ServerName || '').toLowerCase();
    if (srv === 'context7' || srv === 'memory') return 'docs';
    return 'code';
  }
  if (name === 'search_web' || name === 'read_resource' || name === 'list_resources') return 'docs';
  return 'docs';
}

export function splitOutputTokens(obj, rawOut, explicitThink) {
  const out = rawOut + explicitThink;
  let outThink = 0;
  let outAnswer = out;
  const textChars = typeof obj.content === 'string' ? obj.content.length : 0;
  const toolsChars =
    Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0 ? JSON.stringify(obj.tool_calls).length : 0;

  if (explicitThink > 0) {
    outThink = explicitThink;
    outAnswer = rawOut;
  } else if (out > 0) {
    const thinkChars = typeof obj.thinking === 'string' ? obj.thinking.length : 0;
    const ansChars = textChars + toolsChars;
    const estAns = Math.round(ansChars / 3.2);
    const estThink = Math.round(thinkChars / 3.2);
    const residual = Math.max(0, out - estAns);
    if (thinkChars > 0) {
      if (estAns + estThink > out && estAns + estThink > 0) {
        outThink = Math.round(out * (estThink / (estAns + estThink)));
      } else {
        outThink = Math.min(out, Math.max(residual, estThink));
      }
    } else if (residual > 0 && out > estAns * 1.15) {
      outThink = Math.min(out, residual);
    }
    outAnswer = Math.max(0, out - outThink);
  }

  let outText = outAnswer;
  let outTools = 0;
  if (outAnswer > 0 && textChars + toolsChars > 0) {
    outTools = Math.round(outAnswer * (toolsChars / (textChars + toolsChars)));
    outText = Math.max(0, outAnswer - outTools);
  }
  return { out, outThink, outAnswer, outText, outTools };
}

export function allocateInputWeights({ plannerSteps, inp, cache, prevWin, compactedHere, pendingWeights }) {
  let inpCacheRebuild = 0;
  let inpCode = 0;
  let inpDocs = 0;
  let inpTerm = 0;
  let inpUser = 0;

  if (plannerSteps === 1) {
    const uEst = Math.min(Math.round(inp * 0.4), Math.round(pendingWeights.user / 3.5));
    inpUser = uEst;
    inpDocs = Math.max(0, inp - uEst);
  } else {
    if (!compactedHere && prevWin > 0 && cache < prevWin * 0.75 && inp > 5_000) {
      const dropped = Math.max(0, prevWin - cache);
      inpCacheRebuild = Math.min(inp, dropped);
    }
    const netFresh = Math.max(0, inp - inpCacheRebuild);
    if (compactedHere) {
      const wSum = pendingWeights.user + 12000;
      inpUser = Math.round(netFresh * (pendingWeights.user / wSum));
      inpDocs = Math.max(0, netFresh - inpUser);
    } else {
      const wTotal = pendingWeights.code + pendingWeights.docs + pendingWeights.terminal + pendingWeights.user;
      if (wTotal > 0) {
        inpCode = Math.round(netFresh * (pendingWeights.code / wTotal));
        inpDocs = Math.round(netFresh * (pendingWeights.docs / wTotal));
        inpTerm = Math.round(netFresh * (pendingWeights.terminal / wTotal));
        inpUser = Math.max(0, netFresh - inpCode - inpDocs - inpTerm);
      } else {
        inpDocs = netFresh;
      }
    }
  }
  return { inpCacheRebuild, inpCode, inpDocs, inpTerm, inpUser };
}

export function aggregateSubagentTimelines(subagents, localBgTimeline) {
  const subByModelMap = new Map();
  const bgTimeline = [...localBgTimeline];

  function mergeSubModel(m) {
    const key = m.modelId || m.label;
    const prev = subByModelMap.get(key) || {
      modelId: m.modelId,
      label: m.label,
      baseModel: m.baseModel || getBaseModelName(m.label),
      quotaLabel: m.quotaLabel,
      quotaWeight: m.quotaWeight,
      steps: 0,
      inp: 0,
      cache: 0,
      out: 0,
      cost: 0,
      quotaUnits: 0,
    };
    prev.steps += m.steps || 0;
    prev.inp += m.inp || 0;
    prev.cache += m.cache || 0;
    prev.out += m.out || 0;
    prev.cost += m.cost || 0;
    prev.quotaUnits += m.quotaUnits || 0;
    subByModelMap.set(key, prev);
  }

  for (const a of subagents) {
    for (const m of a.byModel || []) mergeSubModel(m);
    for (const m of a.subByModel || []) mergeSubModel(m);
    const parentLabel =
      a.typeName && a.role && a.role !== a.typeName ? `${a.typeName} (${a.role})` : a.typeName || a.role || 'subagent';
    for (const p of a.timeline || []) {
      bgTimeline.push({
        ts: p.ts || '',
        model: p.model,
        baseModel: p.baseModel,
        convId: a.convId,
        stepCost: p.stepCost || 0,
        inp: p.inp || 0,
        cache: p.cache || 0,
        out: p.out || 0,
        webSearch: p.webSearch || 0,
        source: 'subagent',
        role: a.role || '',
        typeName: a.typeName || '',
        requestedModel: a.requestedModel || '',
        task: a.task || '',
        spawnedBy: a.spawnedBy || '__main__',
        callerModel: a.callerModel || '',
        toolSummary: a.toolSummary || '',
        touchedFiles: a.touchedFiles || [],
        trigger: a.trigger || null,
      });
    }
    for (const p of a.bgTimeline || []) {
      const inheritedTrigger =
        p.trigger && p.trigger.key !== 'model:subagent' ? p.trigger : a.trigger || p.trigger || null;
      bgTimeline.push({
        ...p,
        trigger: inheritedTrigger,
        spawnedBy: p.spawnedBy && p.spawnedBy !== '__main__' ? p.spawnedBy : parentLabel,
      });
    }
  }
  bgTimeline.sort((a, b) => (Date.parse(a.ts) || 0) - (Date.parse(b.ts) || 0));
  return {
    subByModel: [...subByModelMap.values()].sort((a, b) => b.cost - a.cost),
    bgTimeline,
  };
}

export function computeSavingsAndEfficiency({
  pricing,
  byModel,
  stepTokens,
  timeline,
  ownCost,
  plannerSteps,
  windowSum,
  truncatedToolOutputs,
  largeSpikeSteps,
  errorSteps,
  hookBlocks,
  fileEditCounts,
  editedFilesSize,
  firstEditStep,
  substantialReplies,
  userTurns,
  greenChecks,
  gitCommits,
}) {
  let maxSpec = null;
  for (const mId of byModel.keys()) {
    const sp = getModelSpec(pricing, mId);
    if (!maxSpec || sp.output > maxSpec.output) maxSpec = sp;
  }
  let counterfactualMaxCost = ownCost;
  if (maxSpec && byModel.size > 1) {
    counterfactualMaxCost = stepTokens.reduce(
      (sum, st) => sum + calcStepCost(maxSpec, pricing.tieredThreshold || 200_000, st.inp, st.cache, st.out),
      0,
    );
  }
  const routingSavingsUsd = Math.max(0, counterfactualMaxCost - ownCost);

  let compactCount = 0;
  let compactSavingsUsd = 0;
  let virtualExtraWin = 0;
  for (let i = 0; i < timeline.length; i += 1) {
    const p = timeline[i];
    if (p.compacted) {
      compactCount += 1;
      const prevW = i > 0 ? timeline[i - 1].win || 0 : 0;
      virtualExtraWin += Math.max(0, prevW - (p.win || 0));
    } else if (virtualExtraWin > 0) {
      const sp = getModelSpec(pricing, p.modelId || p.model);
      const thresh = sp.tieredThreshold || pricing.tieredThreshold || 200_000;
      const noCompactCost = calcStepCost(sp, thresh, p.inp || 0, (p.cache || 0) + virtualExtraWin, p.out || 0);
      compactSavingsUsd += Math.max(0, noCompactCost - (p.stepCost || 0));
    }
  }

  let flagshipRoutineSteps = 0;
  for (const st of stepTokens) {
    const sp = getModelSpec(pricing, st.modelId);
    if (sp.tier === 'flagship' && st.win >= YELLOW_WINDOW) flagshipRoutineSteps += 1;
  }

  let repeatedFileEdits = 0;
  for (const count of fileEditCounts.values()) {
    if (count > 3) repeatedFileEdits += count - 3;
  }

  const pBloat = Math.min(35, truncatedToolOutputs * 4 + largeSpikeSteps * 5);
  const pThrash = Math.min(25, errorSteps * 4 + hookBlocks * 1 + repeatedFileEdits * 3);
  const avgWindow = plannerSteps > 0 ? windowSum / plannerSteps : 0;
  const pWindow =
    avgWindow <= 35_000 ? 0 : Math.min(20, Math.round(((avgWindow - 35_000) / (RED_WINDOW - 35_000)) * 20));

  const isCodingMode = editedFilesSize > 0;
  const preEditSteps = firstEditStep > 1 ? firstEditStep - 1 : 0;
  const surgicalResearchCredit =
    isCodingMode && editedFilesSize <= 2 && preEditSteps > 0 ? Math.min(preEditSteps, 10) : 0;
  const effectiveSteps = Math.max(1, plannerSteps - surgicalResearchCredit);
  const usefulUnits = isCodingMode
    ? editedFilesSize + substantialReplies * 0.4
    : Math.max(1, substantialReplies + userTurns * 0.5);
  const stepsPerUnit = effectiveSteps / Math.max(1, usefulUnits);
  const pIdle = stepsPerUnit <= 4.5 ? 0 : Math.min(20, Math.round((stepsPerUnit - 4.5) * 2.5));

  let qualityBonus = 0;
  if (isCodingMode) {
    if (greenChecks > 0 || gitCommits > 0) {
      qualityBonus = Math.min(5, (greenChecks > 0 ? 3 : 0) + (gitCommits > 0 ? 2 : 0));
    } else if (editedFilesSize >= 2 && plannerSteps >= 5) {
      qualityBonus = -4;
    }
  }
  const routingBonus =
    routingSavingsUsd >= 0.05
      ? Math.min(5, Math.round((routingSavingsUsd / Math.max(0.01, counterfactualMaxCost)) * 8))
      : 0;

  const score = Math.max(
    0,
    Math.min(100, Math.round(100 - pBloat - pThrash - pWindow - pIdle + routingBonus + qualityBonus)),
  );
  const grade =
    score >= 92 ? 'S' : score >= 85 ? 'A' : score >= 78 ? 'B+' : score >= 70 ? 'B' : score >= 58 ? 'C' : 'D';

  return {
    counterfactualMaxCost,
    maxSpec,
    routingSavingsUsd,
    compactCount,
    compactSavingsUsd,
    totalSavingsUsd: routingSavingsUsd + compactSavingsUsd,
    flagshipRoutineSteps,
    repeatedFileEdits,
    avgWindow,
    isCodingMode,
    preEditSteps,
    penalties: { pBloat, pThrash, pWindow, pIdle, routingBonus, qualityBonus },
    stepsPerUnit: Math.round(stepsPerUnit * 10) / 10,
    score,
    grade,
  };
}

export function buildToolSummary(toolCounts) {
  const toolBuckets = { read: 0, edit: 0, cmd: 0, search: 0, mcp: 0, sub: 0 };
  for (const [tName, cnt] of toolCounts.entries()) {
    if (tName === 'read_file' || tName === 'view_file' || tName === 'view_file_outline') toolBuckets.read += cnt;
    else if (tName === 'edit_file' || tName === 'write_file' || tName === 'replace_file_content') toolBuckets.edit += cnt;
    else if (tName === 'run_command' || tName === 'manage_task') toolBuckets.cmd += cnt;
    else if (tName === 'search_web' || tName === 'grep_search' || tName === 'find_by_name') toolBuckets.search += cnt;
    else if (tName === 'call_mcp_tool') toolBuckets.mcp += cnt;
    else if (tName === 'invoke_subagent' || tName === 'swarm' || tName === 'run_workflow') toolBuckets.sub += cnt;
  }
  return Object.entries(toolBuckets)
    .filter(([, cnt]) => cnt > 0)
    .map(([k, cnt]) => `${k}:${cnt}`)
    .join(',');
}

export function buildTriggerBreakdown(triggerMap) {
  const raw = [...triggerMap.values()]
    .map((t) => {
      const totalCost = (t.directCost || 0) + (t.subagentCost || 0);
      const runs = Math.max(1, t.hits || t.subagentCount || 1);
      return { ...t, totalCost, avgCost: totalCost / runs };
    })
    .filter((t) => t.hits > 0 || t.subagentCount > 0 || t.totalCost > 0)
    .sort((a, b) => b.totalCost - a.totalCost || b.subagentCount - a.subagentCount || b.hits - a.hits);

  const sumCost = raw.reduce((s, t) => s + t.totalCost, 0);
  return raw.map((t) => ({
    ...t,
    sharePct: sumCost > 0 ? Math.min(100, Math.round((t.totalCost / sumCost) * 100)) : 0,
  }));
}

function sliceConversationByPredicate(stats, isInRange, pricing) {
  if (!stats || !stats.plannerSteps) return null;

  const mainTimeline = Array.isArray(stats.timeline) ? stats.timeline : [];
  const ownParallel = Array.isArray(stats.bgTimeline)
    ? stats.bgTimeline.filter((b) => b && b.source === 'parallel' && (!b.convId || b.convId === stats.convId))
    : [];

  const todayMain = [];
  const todayMainFlags = [];
  for (const p of mainTimeline) {
    const hit = isInRange(p.ts);
    todayMainFlags.push(hit);
    if (hit) todayMain.push(p);
  }
  const todayParallel = ownParallel.filter((b) => isInRange(b.ts));

  const totalOwnTimelineSteps = mainTimeline.length + ownParallel.length;
  const todaySteps = todayMain.length + todayParallel.length;
  if (todaySteps === 0) return null;

  const isFullConversation = totalOwnTimelineSteps > 0 && todaySteps === totalOwnTimelineSteps;
  if (isFullConversation) {
    const quotaUnits = [...mainTimeline, ...ownParallel].reduce((s, p) => s + Number(p.stepQuota || 0), 0);
    return {
      isPartialDay: false,
      steps: stats.plannerSteps,
      cost: stats.ownCost,
      quotaUnits,
      tokens: (stats.totalInp || 0) + (stats.totalCache || 0) + (stats.totalOut || 0),
      maxWindow: stats.maxWindow || 0,
      routingSavings: stats.routingSavingsUsd || 0,
      compactSavings: stats.compactSavingsUsd || 0,
      compactCount: stats.compactCount || 0,
      savings: stats.totalSavingsUsd ?? stats.routingSavingsUsd ?? 0,
      hookBlocks: stats.hookBlocks || 0,
      triggers: Array.isArray(stats.triggerBreakdown) ? stats.triggerBreakdown : [],
    };
  }

  const todayAll = [...todayMain, ...todayParallel];
  let cost = 0;
  let quotaUnits = 0;
  let tokens = 0;
  let maxWindow = 0;
  const modelsUsed = new Map();

  for (const p of todayAll) {
    const inp = Number(p.inp || 0);
    const cache = Number(p.cache || 0);
    const out = Number(p.out || 0);
    const win = Number(p.win || inp + cache);
    cost += Number(p.stepCost || 0);
    quotaUnits += Number(p.stepQuota || 0);
    tokens += inp + cache + out;
    if (win > maxWindow) maxWindow = win;
    const mKey = p.modelId || p.model || 'unknown';
    if (pricing && !modelsUsed.has(mKey)) modelsUsed.set(mKey, getModelSpec(pricing, mKey));
  }

  let routingSavings = 0;
  if (modelsUsed.size > 1 && pricing) {
    let maxSpec = null;
    for (const sp of modelsUsed.values()) {
      if (!maxSpec || sp.output > maxSpec.output) maxSpec = sp;
    }
    if (maxSpec) {
      const thresh = pricing.tieredThreshold || 200_000;
      const cfCost = todayAll.reduce(
        (sum, p) => sum + calcStepCost(maxSpec, thresh, Number(p.inp || 0), Number(p.cache || 0), Number(p.out || 0)),
        0,
      );
      routingSavings = Math.max(0, cfCost - cost);
    }
  }

  let compactCount = 0;
  let compactSavings = 0;
  let virtualExtraWin = 0;
  for (let i = 0; i < mainTimeline.length; i += 1) {
    const p = mainTimeline[i];
    const hit = todayMainFlags[i];
    if (p.compacted) {
      const prevW = i > 0 ? mainTimeline[i - 1].win || 0 : 0;
      virtualExtraWin += Math.max(0, prevW - (p.win || 0));
      if (hit) compactCount += 1;
    } else if (virtualExtraWin > 0 && hit && pricing) {
      const sp = getModelSpec(pricing, p.modelId || p.model);
      const thresh = sp.tieredThreshold || pricing.tieredThreshold || 200_000;
      const noCompactCost = calcStepCost(
        sp,
        thresh,
        Number(p.inp || 0),
        Number(p.cache || 0) + virtualExtraWin,
        Number(p.out || 0),
      );
      compactSavings += Math.max(0, noCompactCost - Number(p.stepCost || 0));
    }
  }

  const hookBlockTimestamps = Array.isArray(stats.hookBlockTimestamps) ? stats.hookBlockTimestamps : null;
  const hookBlocks = hookBlockTimestamps ? hookBlockTimestamps.filter((ts) => isInRange(ts)).length : 0;

  return {
    isPartialDay: true,
    steps: todaySteps,
    cost,
    quotaUnits,
    tokens,
    maxWindow,
    routingSavings,
    compactSavings,
    compactCount,
    savings: routingSavings + compactSavings,
    hookBlocks,
    triggers: [],
  };
}

/**
 * Extracts per-day metrics for a conversation on `targetDateStr` (YYYY-MM-DD in local time).
 * Prevents multi-day conversations from attributing historical steps/costs/compacts to today.
 * Returns null if the conversation has 0 own steps on `targetDateStr`.
 */
export function sliceConversationForDate(stats, targetDateStr, pricing, fallbackMtimeMs = 0) {
  return sliceConversationByPredicate(
    stats,
    (ts) => {
      const ms = ts ? Date.parse(ts) : NaN;
      const effMs = Number.isFinite(ms) ? ms : fallbackMtimeMs;
      if (!Number.isFinite(effMs) || effMs <= 0) return false;
      return getLocalDateStr(new Date(effMs)) === targetDateStr;
    },
    pricing,
  );
}

/**
 * Extracts rolling-period metrics for a conversation since `sinceMs` (inclusive).
 * Returns null if the conversation has 0 own steps since `sinceMs`.
 */
export function sliceConversationForSince(stats, sinceMs, pricing, fallbackMtimeMs = 0) {
  return sliceConversationByPredicate(
    stats,
    (ts) => {
      const ms = ts ? Date.parse(ts) : NaN;
      const effMs = Number.isFinite(ms) ? ms : fallbackMtimeMs;
      if (!Number.isFinite(effMs) || effMs <= 0) return false;
      return effMs >= sinceMs;
    },
    pricing,
  );
}
