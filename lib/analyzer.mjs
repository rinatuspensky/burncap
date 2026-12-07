/**
 * Platform-agnostic core analyzer & Markdown report generator for Token HUD.
 * Works on NormalizedSession objects produced by any platform adapter.
 */
import {
  listAllSessions,
  parseSession,
} from './adapters/index.mjs';
import { getDict, getLocalDateStr, normalizeLang } from './i18n.mjs';
import { calcStepCost, loadPricing, resolveModelSpec } from './pricing.mjs';
import { DEFAULT_SETTINGS, loadSettings } from './settings.mjs';

const START_BASELINE_WINDOW = 22_000;

export function fmtTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return `${Math.round(n)}`;
}

export function fmtUsd(n) {
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 0.1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

/**
 * Analyzes a NormalizedSession + optional child sessions.
 */
export function analyzeNormalizedSession(session, pricing = loadPricing(), subagents = [], settings = DEFAULT_SETTINGS) {
  const byModel = new Map();
  const unknownModels = new Set();
  const stepTokens = [];
  const timeline = [];

  let plannerSteps = 0;
  let modelSwitches = 0;
  let prevModel = '';

  let totalInp = 0;
  let totalCache = 0;
  let totalOut = 0;
  let currentWindow = 0;
  let startWindow = 0;
  let maxWindow = 0;
  let windowSum = 0;
  let largeSpikeSteps = 0;
  let quotaUnits = 0;
  let prevWin = 0;
  let baselineTaxUsd = 0;

  const tieredThreshold = pricing.tieredThreshold || 200_000;

  for (const st of session.steps) {
    plannerSteps += 1;
    const modelId = st.modelId || 'unknown';
    const switchedHere = Boolean(prevModel && prevModel !== modelId);
    if (switchedHere) modelSwitches += 1;
    prevModel = modelId;

    const inp = st.inp || 0;
    const cache = st.cache || 0;
    const out = st.out || 0;
    const win = inp + cache;

    if (plannerSteps === 1 && win > 0) startWindow = win;
    if (win > 0) {
      currentWindow = win;
      windowSum += win;
      if (win > maxWindow) maxWindow = win;
    }
    if (plannerSteps > 1 && inp >= 14_000) {
      largeSpikeSteps += 1;
    }

    const compactedHere = plannerSteps > 1 && prevWin >= 40_000 && win > 0 && win < prevWin * 0.55;

    let inpCacheRebuild = 0;
    let inpCode = 0;
    let inpDocs = 0;
    let inpTerm = 0;
    let inpUser = 0;
    const w = st.weights || { code: 0, docs: 0, terminal: 0, user: 0 };

    if (plannerSteps === 1) {
      const uEst = Math.min(Math.round(inp * 0.4), Math.round((w.user || 0) / 3.5));
      inpUser = uEst;
      inpDocs = Math.max(0, inp - uEst);
    } else {
      if (!compactedHere && prevWin > 0 && cache < prevWin * 0.75 && inp > 5_000) {
        const dropped = Math.max(0, prevWin - cache);
        inpCacheRebuild = Math.min(inp, dropped);
      }
      const netFresh = Math.max(0, inp - inpCacheRebuild);
      if (compactedHere) {
        const wSum = (w.user || 0) + 12000;
        inpUser = Math.round(netFresh * ((w.user || 0) / wSum));
        inpDocs = Math.max(0, netFresh - inpUser);
      } else {
        const wTotal = (w.code || 0) + (w.docs || 0) + (w.terminal || 0) + (w.user || 0);
        if (wTotal > 0) {
          inpCode = Math.round(netFresh * ((w.code || 0) / wTotal));
          inpDocs = Math.round(netFresh * ((w.docs || 0) / wTotal));
          inpTerm = Math.round(netFresh * ((w.terminal || 0) / wTotal));
          inpUser = Math.max(0, netFresh - inpCode - inpDocs - inpTerm);
        } else {
          inpDocs = netFresh;
        }
      }
    }

    if (win > 0) prevWin = win;

    totalInp += inp;
    totalCache += cache;
    totalOut += out;
    stepTokens.push({ modelId, inp, cache, out, win });

    const { spec, isUnknown } = resolveModelSpec(pricing, modelId);
    if (isUnknown) unknownModels.add(modelId);

    const stepCost = calcStepCost(spec, tieredThreshold, inp, cache, out);
    const stepQuota = Number(spec.quotaWeight || 0.5) * (win > tieredThreshold ? 1.5 : 1.0);
    quotaUnits += stepQuota;

    // Baseline / MCP Tax: recurring cost of static step-1 prompt + tool definitions
    const staticBase = startWindow || START_BASELINE_WINDOW;
    if (win > 0 && staticBase > 0) {
      const baseTok = Math.min(staticBase, win);
      if (plannerSteps === 1) {
        const baseInp = Math.min(baseTok, inp);
        const baseCache = Math.max(0, baseTok - baseInp);
        baselineTaxUsd += calcStepCost(spec, tieredThreshold, baseInp, baseCache, 0);
      } else {
        const baseCache = Math.min(baseTok, cache);
        const baseInp = Math.max(0, baseTok - baseCache);
        baselineTaxUsd += calcStepCost(spec, tieredThreshold, baseInp, baseCache, 0);
      }
    }

    const prevCumCost = timeline.length > 0 ? timeline[timeline.length - 1].cumCost : 0;
    const toolsSummary = Array.isArray(st.incomingTools) && st.incomingTools.length > 0
      ? st.incomingTools.join(', ')
      : '';

    timeline.push({
      idx: plannerSteps,
      ts: st.ts || '',
      model: spec.label,
      win,
      inp,
      inpCacheRebuild,
      inpCode,
      inpDocs,
      inpTerm,
      inpUser,
      cache,
      out,
      outAnswer: st.outAnswer ?? out,
      outThink: st.outThink ?? 0,
      stepCost,
      cumCost: prevCumCost + stepCost,
      switched: switchedHere,
      compacted: compactedHere,
      toolsSummary,
    });

    const prevAgg = byModel.get(modelId) || {
      modelId,
      label: spec.label,
      quotaTier: spec.quotaTier || 'low',
      quotaWeight: spec.quotaWeight || 0.5,
      isUnknown,
      steps: 0,
      inp: 0,
      cache: 0,
      out: 0,
      cost: 0,
    };
    prevAgg.steps += 1;
    prevAgg.inp += inp;
    prevAgg.cache += cache;
    prevAgg.out += out;
    prevAgg.cost += stepCost;
    byModel.set(modelId, prevAgg);
  }

  // Top-3 Token Spikes (excluding step #1 baseline prompt)
  const topSpikes = timeline
    .filter((p) => p.idx > 1 && (p.inp >= 2_500 || p.stepCost >= 0.015))
    .map((p) => ({
      idx: p.idx,
      freshTokens: p.inp,
      netFreshTokens: Math.max(0, p.inp - p.inpCacheRebuild),
      cacheRebuild: p.inpCacheRebuild,
      stepCost: p.stepCost,
      model: p.model,
      tools: p.toolsSummary || (p.inpCacheRebuild > p.inp * 0.5 ? 'cache rebuild' : 'context / prompt'),
    }))
    .sort((a, b) => b.freshTokens - a.freshTokens)
    .slice(0, 3);

  const subCost = subagents.reduce((s, a) => s + a.ownCost, 0);
  const subInp = subagents.reduce((s, a) => s + a.totalInp, 0);
  const subCache = subagents.reduce((s, a) => s + a.totalCache, 0);
  const subOut = subagents.reduce((s, a) => s + a.totalOut, 0);
  const subSteps = subagents.reduce((s, a) => s + a.plannerSteps, 0);
  const subQuota = subagents.reduce((s, a) => s + (a.quotaUnits || 0), 0);

  const ownCost = [...byModel.values()].reduce((s, m) => s + m.cost, 0);
  const grandCost = ownCost + subCost;
  const grandInp = totalInp + subInp;
  const grandCache = totalCache + subCache;
  const grandOut = totalOut + subOut;
  const grandSteps = plannerSteps + subSteps;
  const grandTotalTokens = grandInp + grandCache + grandOut;
  const grandQuotaUnits = Number((quotaUnits + subQuota).toFixed(1));

  // Counterfactual savings from switching models
  let maxSpec = null;
  for (const mId of byModel.keys()) {
    const { spec } = resolveModelSpec(pricing, mId);
    if (!maxSpec || spec.output > maxSpec.output) maxSpec = spec;
  }
  let counterfactualMaxCost = ownCost;
  if (maxSpec && byModel.size > 1) {
    counterfactualMaxCost = stepTokens.reduce(
      (sum, st) => sum + calcStepCost(maxSpec, tieredThreshold, st.inp, st.cache, st.out),
      0,
    );
  }
  const routingSavingsUsd = Math.max(0, counterfactualMaxCost - ownCost);

  const yellowWindow = settings.yellowWindow || DEFAULT_SETTINGS.yellowWindow;
  let flagshipRoutineSteps = 0;
  for (const st of stepTokens) {
    const { spec } = resolveModelSpec(pricing, st.modelId);
    if (spec.tier === 'flagship' && st.win >= yellowWindow) {
      flagshipRoutineSteps += 1;
    }
  }

  // Integral Efficiency Score (0..100)
  const pBloat = Math.min(35, session.truncatedToolOutputs * 4 + largeSpikeSteps * 5);
  const pThrash = Math.min(25, session.errorSteps * 4 + session.repeatedFileEdits * 3);
  const avgWindow = plannerSteps > 0 ? windowSum / plannerSteps : 0;
  const pWindow = avgWindow <= 35_000
    ? 0
    : Math.min(20, Math.round(((avgWindow - 35_000) / 105_000) * 20));

  const isCodingMode = session.editedFilesCount > 0;
  const usefulUnits = isCodingMode
    ? session.editedFilesCount + session.substantialReplies * 0.4
    : Math.max(1, session.substantialReplies + session.userTurns * 0.5);
  const stepsPerUnit = plannerSteps / Math.max(1, usefulUnits);
  const pIdle = stepsPerUnit <= 4.5
    ? 0
    : Math.min(20, Math.round((stepsPerUnit - 4.5) * 2.5));

  const routingBonus = routingSavingsUsd >= 0.05
    ? Math.min(5, Math.round((routingSavingsUsd / Math.max(0.01, counterfactualMaxCost)) * 8))
    : 0;

  const score = Math.max(0, Math.min(100, Math.round(100 - pBloat - pThrash - pWindow - pIdle + routingBonus)));
  const grade =
    score >= 92 ? 'S' :
    score >= 85 ? 'A' :
    score >= 78 ? 'B+' :
    score >= 70 ? 'B' :
    score >= 58 ? 'C' : 'D';

  const cacheHitRate = (grandInp + grandCache) > 0
    ? Math.round((grandCache / (grandInp + grandCache)) * 100)
    : 0;

  const stepMultiplier = currentWindow > 0
    ? Number((currentWindow / Math.max(15_000, startWindow || START_BASELINE_WINDOW)).toFixed(1))
    : 1.0;

  // Invariant #1: Zero-Diff Waste (spend without useful code edits)
  const zeroDiffWasteUsd =
    session.editedFilesCount === 0 && plannerSteps >= 4 && ownCost >= 0.5
      ? Number(ownCost.toFixed(4))
      : 0;

  // Invariant #3: Baseline / MCP Tax share of session cost
  const baselineTaxPct = ownCost > 0
    ? Math.min(100, Math.round((baselineTaxUsd / ownCost) * 100))
    : 0;

  // Invariant #3: Context Stock — estimated steps remaining until tieredThreshold (200K 2x tier)
  let stepsTo200k = null;
  let avgStepGrowth = 0;
  if (currentWindow >= tieredThreshold) {
    stepsTo200k = 0;
  } else if (timeline.length >= 2) {
    const recentDeltas = [];
    const startIdx = Math.max(1, timeline.length - 5);
    for (let i = startIdx; i < timeline.length; i += 1) {
      if (timeline[i].compacted) continue;
      const d = timeline[i].win - timeline[i - 1].win;
      if (d > 0) recentDeltas.push(d);
    }
    if (recentDeltas.length > 0) {
      avgStepGrowth = Math.round(recentDeltas.reduce((a, b) => a + b, 0) / recentDeltas.length);
    } else if (currentWindow > (startWindow || 0) && plannerSteps > 1) {
      avgStepGrowth = Math.round((currentWindow - (startWindow || 0)) / (plannerSteps - 1));
    }
    if (avgStepGrowth > 0) {
      stepsTo200k = Math.max(1, Math.ceil((tieredThreshold - currentWindow) / avgStepGrowth));
    }
  }

  return {
    platform: session.platform || 'antigravity',
    convId: session.convId,
    projectName: session.projectName || 'General',
    plannerSteps,
    grandSteps,
    userTurns: session.userTurns,
    modelSwitches,
    byModel: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    unknownModels: [...unknownModels],
    subagents,
    totalInp,
    totalCache,
    totalOut,
    grandInp,
    grandCache,
    grandOut,
    grandTotalTokens,
    ownCost,
    subCost,
    grandCost,
    quotaUnits: grandQuotaUnits,
    currentWindow,
    maxWindow,
    avgWindow,
    startWindow: startWindow || START_BASELINE_WINDOW,
    stepMultiplier,
    cacheHitRate,
    zeroDiffWasteUsd,
    baselineTaxUsd: Number(baselineTaxUsd.toFixed(4)),
    baselineTaxPct,
    stepsTo200k,
    avgStepGrowth,
    tieredThreshold,
    isCodingMode,
    editedFilesCount: session.editedFilesCount,
    commandsRun: session.commandsRun,
    substantialReplies: session.substantialReplies,
    truncatedToolOutputs: session.truncatedToolOutputs,
    largeSpikeSteps,
    errorSteps: session.errorSteps,
    hookBlocks: session.hookBlocks,
    repeatedFileEdits: session.repeatedFileEdits,
    flagshipRoutineSteps,
    routingSavingsUsd,
    counterfactualMaxCost,
    maxSpecLabel: maxSpec?.label || '',
    penalties: { pBloat, pThrash, pWindow, pIdle, routingBonus },
    score,
    grade,
    topSpikes,
    timeline,
  };
}

/**
 * Analyzes a conversation from any supported platform (+ child subagents up to depth 1).
 */
export function analyzeConversation(
  convId,
  explicitTranscriptPath = '',
  pricing = loadPricing(),
  visited = new Set(),
  options = {},
) {
  if (visited.has(convId)) return null;
  visited.add(convId);

  const settings = options.settings || loadSettings();
  const parsed = parseSession(convId, explicitTranscriptPath, options);
  if (!parsed) return null;

  const subagents = [];
  for (const subId of parsed.subagentIds) {
    if (visited.size > 15) break;
    const subStats = analyzeConversation(subId, '', pricing, visited, options);
    if (subStats && subStats.plannerSteps > 0) {
      subagents.push(subStats);
    }
  }

  return analyzeNormalizedSession(parsed, pricing, subagents, settings);
}

export function analyzeSingleNoSubagents(convId, tf, pricing = loadPricing(), options = {}) {
  const visited = new Set();
  for (let i = 0; i < 16; i += 1) visited.add(`skip-${i}`);
  return analyzeConversation(convId, tf, pricing, visited, options);
}

export function formatChatCard(stats, options = {}) {
  const lang = normalizeLang(options.lang, 'en');
  const t = getDict(lang);
  const settings = options.settings || DEFAULT_SETTINGS;
  const yellowWin = settings.yellowWindow || DEFAULT_SETTINGS.yellowWindow;
  const redWin = settings.redWindow || DEFAULT_SETTINGS.redWindow;
  const yellowK = Math.round(yellowWin / 1000);
  const redK = Math.round(redWin / 1000);

  if (!stats || stats.plannerSteps === 0) {
    return t.emptyChat;
  }

  const winIcon = stats.currentWindow >= redWin ? '🔴' : stats.currentWindow >= yellowWin ? '🟡' : '🟢';
  const taxIcon = stats.stepMultiplier >= 7.0 ? '🔴' : stats.stepMultiplier >= 3.6 ? '🟡' : '🟢';
  const winPct = Math.round((stats.currentWindow / redWin) * 100);
  const modeLabel = stats.isCodingMode
    ? t.modeCoding(stats.editedFilesCount)
    : t.modeResearch(stats.substantialReplies);

  const lines = [];
  lines.push(`> ### 💰 ${t.chatTitle}: \`${fmtUsd(stats.grandCost)}\` (${t.apiEquiv}) • ${t.efficiency}: **${stats.score} / 100 (${stats.grade})**`);
  const stockTag = stats.stepsTo200k === 0
    ? ` • \`🔴 ${t.stockExceeded}\``
    : (stats.stepsTo200k !== null && stats.stepsTo200k <= 25
      ? ` • \`⏳ ${t.stockSteps(stats.stepsTo200k)}\``
      : '');
  lines.push(
    `> \`${winIcon} ${t.window}: ${fmtTokens(stats.currentWindow)} / ${redK}K (${winPct}%)\` • \`${taxIcon} ${t.contextTax}: ${stats.stepMultiplier}x\` • \`${t.cache}: ${stats.cacheHitRate}%\` • \`${t.quotaUnits}: ${stats.quotaUnits}\` • \`${t.mode}: ${modeLabel}\`${stockTag}`,
  );
  if (stats.zeroDiffWasteUsd > 0) {
    lines.push(`> ⚠️ **${t.zeroDiffBadge}:** \`${fmtUsd(stats.zeroDiffWasteUsd)}\` (${t.zeroDiffDesc})`);
  }
  if (stats.baselineTaxUsd >= 0.01) {
    lines.push(`> 🧱 **${t.baselineTaxLabel}:** \`${fmtUsd(stats.baselineTaxUsd)}\` (${stats.baselineTaxPct}% ${t.baselineTaxDesc})`);
  }
  lines.push('>');
  lines.push(`> | ${t.tblModel} | ${t.tblSteps} | ${t.tblFresh} | ${t.tblCache} | ${t.tblOut} | ${t.tblCost} | ${t.tblQuota} |`);
  lines.push('> | :--- | :---: | :---: | :---: | :---: | :---: | :--- |');

  for (const m of stats.byModel) {
    const sharePct = stats.grandCost > 0 ? Math.round((m.cost / stats.grandCost) * 100) : 0;
    const qLabel = t.quotaTiers[m.quotaTier] || t.quotaTiers.low;
    lines.push(
      `> | **${m.label}** | ${m.steps} | \`${fmtTokens(m.inp)}\` | \`${fmtTokens(m.cache)}\` | \`${fmtTokens(m.out)}\` | **\`${fmtUsd(m.cost)}\`** | ${qLabel} (${sharePct}%) |`,
    );
  }

  if (stats.subagents.length > 0) {
    const subShare = stats.grandCost > 0 ? Math.round((stats.subCost / stats.grandCost) * 100) : 0;
    const subInp = stats.subagents.reduce((s, a) => s + a.totalInp, 0);
    const subCache = stats.subagents.reduce((s, a) => s + a.totalCache, 0);
    const subOut = stats.subagents.reduce((s, a) => s + a.totalOut, 0);
    const subSteps = stats.subagents.reduce((s, a) => s + a.plannerSteps, 0);
    lines.push(
      `> | **${t.subagents(stats.subagents.length)}** | ${subSteps} | \`${fmtTokens(subInp)}\` | \`${fmtTokens(subCache)}\` | \`${fmtTokens(subOut)}\` | **\`${fmtUsd(stats.subCost)}\`** | ${t.childQuota} (${subShare}%) |`,
    );
  }

  const switchNote = stats.modelSwitches > 0 ? t.switches(stats.modelSwitches) : '';
  lines.push(
    `> | **${t.totalRow}${switchNote}** | **${stats.grandSteps}** | **\`${fmtTokens(stats.grandInp)}\`** | **\`${fmtTokens(stats.grandCache)}\`** | **\`${fmtTokens(stats.grandOut)}\`** | **\`${fmtUsd(stats.grandCost)}\`** | **${fmtTokens(stats.grandTotalTokens)} ${t.tokShort}** |`,
  );

  if (stats.routingSavingsUsd >= 0.01 && stats.byModel.length > 1) {
    const savePct = Math.round((stats.routingSavingsUsd / stats.counterfactualMaxCost) * 100);
    lines.push('>');
    lines.push(`> ${t.routingSavings(fmtUsd(stats.routingSavingsUsd), savePct, stats.maxSpecLabel, fmtUsd(stats.counterfactualMaxCost), fmtUsd(stats.ownCost))}`);
  }

  if (Array.isArray(stats.unknownModels) && stats.unknownModels.length > 0) {
    lines.push('>');
    lines.push(`> ${t.unknownWarning(stats.unknownModels.join(', '))}`);
  }

  lines.push('>');
  lines.push(`> ${t.effHeader(stats.score)}`);

  if (stats.isCodingMode) {
    const perFile = stats.grandCost / Math.max(1, stats.editedFilesCount);
    lines.push(`> - ${t.usefulCoding(stats.editedFilesCount, stats.commandsRun, fmtUsd(perFile))}`);
  } else {
    const perReply = stats.grandCost / Math.max(1, stats.substantialReplies || stats.userTurns || 1);
    lines.push(`> - ${t.usefulResearch(fmtTokens(stats.grandOut), stats.substantialReplies, stats.commandsRun, fmtUsd(perReply))}`);
  }

  const { pBloat, pThrash, pWindow, pIdle } = stats.penalties;
  lines.push(`> - ${t.penBloat(pBloat, stats.truncatedToolOutputs, stats.largeSpikeSteps)}`);
  lines.push(`> - ${t.penThrash(pThrash + pIdle, stats.errorSteps, stats.hookBlocks, stats.repeatedFileEdits)}`);
  lines.push(`> - ${t.penWindow(pWindow, fmtTokens(stats.currentWindow), stats.stepMultiplier)}`);

  if (Array.isArray(stats.topSpikes) && stats.topSpikes.length > 0) {
    lines.push('>');
    lines.push(`> ${t.topSpikesTitle}`);
    for (const sp of stats.topSpikes) {
      lines.push(`> - ${t.spikeLine(sp.idx, sp.tools, fmtTokens(sp.freshTokens), fmtUsd(sp.stepCost))}`);
    }
  }

  let tip = t.tips.good;
  if (stats.currentWindow >= redWin) {
    tip = t.tips.red(redK);
  } else if (stats.currentWindow >= yellowWin) {
    tip = t.tips.yellow(yellowK);
  } else if (stats.flagshipRoutineSteps >= 4) {
    tip = t.tips.flagship;
  } else if (stats.truncatedToolOutputs >= 2 || stats.largeSpikeSteps >= 1) {
    tip = t.tips.bloat;
  } else if (stats.currentWindow >= Math.round(yellowWin * 0.8)) {
    const leftK = Math.max(1, Math.round((yellowWin - stats.currentWindow) / 1000));
    tip = t.tips.approaching(yellowK, leftK);
  }
  lines.push(`> - **${t.tipLabel}** ${tip}`);

  if (options.includeShareFooter) {
    lines.push('>');
    lines.push(`> ${t.shareFooter}`);
  }

  return lines.join('\n');
}

export function formatTodaySummary(pricing = loadPricing(), options = {}) {
  const lang = normalizeLang(options.lang, 'en');
  const t = getDict(lang);
  const todayStr = getLocalDateStr();
  const sessions = listAllSessions(options);

  const todayChats = [];
  for (const s of sessions) {
    if (getLocalDateStr(new Date(s.mtimeMs)) !== todayStr) continue;

    const single = analyzeSingleNoSubagents(s.id, s.transcriptPath, pricing, {
      ...options,
      platform: s.platform,
    });
    if (single && single.plannerSteps > 0) {
      todayChats.push(single);
    }
  }

  if (todayChats.length === 0) {
    return t.todayEmpty(todayStr);
  }

  todayChats.sort((a, b) => b.ownCost - a.ownCost);
  const totalCost = todayChats.reduce((s, c) => s + c.ownCost, 0);
  const totalSteps = todayChats.reduce((s, c) => s + c.plannerSteps, 0);
  const totalTokens = todayChats.reduce((s, c) => s + c.totalInp + c.totalCache + c.totalOut, 0);
  const totalSavings = todayChats.reduce((s, c) => s + c.routingSavingsUsd, 0);
  const avgScore = Math.round(todayChats.reduce((s, c) => s + c.score, 0) / todayChats.length);

  const lines = [];
  lines.push(t.todayHeader(todayStr, fmtUsd(totalCost), avgScore));
  lines.push(t.todayMeta(todayChats.length, totalSteps, fmtTokens(totalTokens), totalSavings >= 0.02 ? fmtUsd(totalSavings) : ''));
  lines.push('>');
  lines.push(t.todayTbl);
  lines.push('> | :--- | :---: | :---: | :---: | :---: | :---: |');

  for (const c of todayChats.slice(0, 6)) {
    lines.push(
      `> | \`${c.convId.slice(0, 8)}\` (${c.projectName}) | ${c.plannerSteps} | \`${fmtTokens(c.maxWindow)}\` | ${c.editedFilesCount} | **${c.score} (${c.grade})** | **\`${fmtUsd(c.ownCost)}\`** |`,
    );
  }

  return lines.join('\n');
}
