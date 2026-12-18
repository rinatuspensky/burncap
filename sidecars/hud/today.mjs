import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractChatTitle } from './conversations.mjs';
import {
  aggregateOutcomeMetrics,
  buildOutcomeSummary,
  buildChatRow7d,
  sanitizeTopChats,
  buildEmptyPeriod7d,
  buildPeriodSummary,
} from './period-aggregator.mjs';

const __dirname = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const HOOKS_DIR = path.resolve(__dirname, '..', '..', 'hooks');
const CORE_DIR = path.resolve(__dirname, '..', '..', 'core');

const { analyzeConversation, getBaseModelName, sliceConversationForDate, sliceConversationForSince } = await import(
  pathToFileURL(path.join(HOOKS_DIR, 'calc-chat-cost.mjs')).href
);
const {
  loadBurnCapSettings,
  saveBurnCapSettings,
  loadPricing,
  resolvePoolWindows,
  getLocalDateStr,
  detectWorkspaceFromTranscript,
  resolveWorkspaceFromPaths,
} = await import(
  pathToFileURL(path.join(CORE_DIR, 'index.mjs')).href
);

const todayConvCache = new Map();
let todayResultCache = { at: 0, settingsKey: '', date: '', period: 'today', value: null };

export function invalidateTodayCache() {
  todayResultCache = { at: 0, settingsKey: '', date: '', period: 'today', value: null };
}

function addModelQuota(map, baseModel, step) {
  const prev = map.get(baseModel) || { model: baseModel, quotaUnits: 0, cost: 0, steps: 0, tokens: 0 };
  prev.quotaUnits += Number(step.stepQuota || 0);
  prev.cost += Number(step.stepCost || 0);
  prev.steps += 1;
  prev.tokens += Number(step.inp || 0) + Number(step.cache || 0) + Number(step.out || 0);
  map.set(baseModel, prev);
}

function finalizeWindow(map) {
  const byModel = [...map.values()].sort((a, b) => b.quotaUnits - a.quotaUnits);
  return {
    totalQuota: byModel.reduce((s, m) => s + m.quotaUnits, 0),
    totalCost: byModel.reduce((s, m) => s + m.cost, 0),
    totalSteps: byModel.reduce((s, m) => s + m.steps, 0),
    totalTokens: byModel.reduce((s, m) => s + m.tokens, 0),
    byModel,
  };
}

function aggregateDayTriggers(chats) {
  const chatById = new Map(chats.map((c) => [c.id, c]));
  const dayTriggerMap = new Map();

  function mergeDayTrigger(t) {
    if (!t || !t.key) return null;
    const prev = dayTriggerMap.get(t.key) || {
      key: t.key, label: t.label, kind: t.kind, mode: t.mode || 'auto',
      hits: 0, directSteps: 0, directCost: 0, subagentCount: 0, subagentSteps: 0, subagentCost: 0,
      examplesMap: new Map(),
    };
    if (prev.kind === 'command' && prev.mode !== 'manual' && t.mode === 'manual') prev.mode = 'manual';
    dayTriggerMap.set(t.key, prev);
    return prev;
  }

  function touchExample(bucket, chat) {
    if (!bucket || !chat) return null;
    let ex = bucket.examplesMap.get(chat.id);
    if (!ex) {
      ex = { convId: chat.id, title: chat.title || chat.shortId, cost: 0, subagents: 0, subCost: 0, roles: [] };
      bucket.examplesMap.set(chat.id, ex);
    }
    return ex;
  }

  const attributedSubs = new Set();
  for (const c of chats) {
    for (const t of c.triggers || []) {
      const b = mergeDayTrigger(t);
      if (!b) continue;
      b.hits += t.hits || 0;
      b.directSteps += t.directSteps || 0;
      b.directCost += t.directCost || 0;
      const ex = touchExample(b, c);
      if (ex) ex.cost += t.directCost || 0;
    }
    for (const st of c.subagentTriggers || []) {
      if (!st?.subId || attributedSubs.has(st.subId)) continue;
      const child = chatById.get(st.subId);
      if (!child) continue;
      attributedSubs.add(st.subId);
      const tr = st.trigger || { key: 'model:subagent', label: 'subagent', kind: 'model', mode: 'auto' };
      const b = mergeDayTrigger(tr);
      if (!b) continue;
      if (tr.kind === 'model') b.hits += 1;
      b.subagentCount += 1;
      b.subagentSteps += child.steps || 0;
      b.subagentCost += child.cost || 0;
      const ex = touchExample(b, c);
      if (ex) {
        ex.cost += child.cost || 0;
        ex.subagents += 1;
        ex.subCost += child.cost || 0;
        if (st.role && ex.roles.length < 3 && !ex.roles.includes(st.role)) ex.roles.push(st.role);
      }
    }
  }

  const raw = [...dayTriggerMap.values()]
    .map(({ examplesMap, ...t }) => {
      const totalCost = (t.directCost || 0) + (t.subagentCost || 0);
      const runs = Math.max(1, t.hits || t.subagentCount || 1);
      const sortedExamples = [...examplesMap.values()]
        .filter((x) => x.cost > 0 || x.subagents > 0)
        .sort((a, b) => b.cost - a.cost);
      const examples = sortedExamples.slice(0, 5);
      const hiddenExamples = sortedExamples.slice(5);
      const hiddenExamplesCount = hiddenExamples.length;
      const hiddenExamplesCost = hiddenExamples.reduce((s, x) => s + (x.cost || 0), 0);
      const hiddenSubagentsCount = hiddenExamples.reduce((s, x) => s + (x.subagents || 0), 0);
      return { ...t, totalCost, avgCost: totalCost / runs, examples, hiddenExamplesCount, hiddenExamplesCost, hiddenSubagentsCount };
    })
    .filter((t) => t.hits > 0 || t.subagentCount > 0 || t.totalCost > 0)
    .sort((a, b) => b.totalCost - a.totalCost || b.subagentCount - a.subagentCount || b.hits - a.hits);

  const dayTrigSum = raw.reduce((s, t) => s + t.totalCost, 0);
  return raw.map((t) => ({
    ...t,
    sharePct: dayTrigSum > 0 ? Math.min(100, Math.round((t.totalCost / dayTrigSum) * 100)) : 0,
  }));
}

function buildChatRow(id, title, slice, stats, workspace, extra = {}) {
  if (!slice || slice.steps <= 0) return null;
  const ws = workspace || {};
  return {
    id,
    shortId: id.slice(0, 8),
    title,
    steps: slice.steps,
    maxWindow: slice.maxWindow,
    editedFiles: stats.editedFilesCount,
    score: stats.score,
    grade: stats.grade,
    cost: slice.cost,
    quotaUnits: Number(slice.quotaUnits || 0),
    savings: slice.savings || 0,
    routingSavings: slice.routingSavings || 0,
    compactSavings: slice.compactSavings || 0,
    compactCount: slice.compactCount || 0,
    hookBlocks: slice.hookBlocks || 0,
    tokens: slice.tokens || 0,
    triggers: Array.isArray(slice.triggers) ? slice.triggers : [],
    subagentTriggers: Array.isArray(stats.subagentTriggers) ? stats.subagentTriggers : [],
    projectKey: ws.projectKey || '__none__',
    projectName: ws.projectName || '',
    folderKey: ws.folderKey || '__none__',
    folderName: ws.folderName || '',
    folderPath: ws.folderPath || '',
    outcomeSummary: extra.outcomeSummary ?? null,
    outcome: extra.outcome ?? null,
  };
}

function aggregateByEntity(chats, keyField, nameField, pathField = '') {
  const map = new Map();
  for (const c of chats) {
    const key = c[keyField] || '__none__';
    let b = map.get(key);
    if (!b) {
      b = {
        key,
        name: c[nameField] || '',
        path: pathField ? (c[pathField] || '') : '',
        projectName: c.projectName || '',
        cost: 0,
        quotaUnits: 0,
        tokens: 0,
        steps: 0,
        chatsCount: 0,
        folderKeys: new Set(),
        scoreSum: 0,
      };
      map.set(key, b);
    }
    b.cost += Number(c.cost || 0);
    b.quotaUnits += Number(c.quotaUnits || 0);
    b.tokens += Number(c.tokens || 0);
    b.steps += Number(c.steps || 0);
    b.chatsCount += 1;
    b.scoreSum += Number(c.score || 0);
    if (c.folderKey && c.folderKey !== '__none__') b.folderKeys.add(c.folderKey);
  }
  return [...map.values()]
    .map(({ folderKeys, scoreSum, ...rest }) => ({
      ...rest,
      foldersCount: folderKeys.size,
      avgScore: rest.chatsCount > 0 ? Math.round(scoreSum / rest.chatsCount) : 0,
    }))
    .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens)
    .slice(0, 30);
}

export function getTodayData(brainDir, annotationsDir, settingsPath, opts = {}) {
  const period = opts?.period === '7d' ? '7d' : 'today';
  const now = new Date();
  const nowMs = now.getTime();
  const todayStr = getLocalDateStr(now);
  const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const liveQuota = opts?.liveQuota && opts.liveQuota.source === 'live-rpc' ? opts.liveQuota : null;
  const liveSource = liveQuota ? 'live-rpc' : 'estimated';
  const settingsKey = String(settingsPath || '');
  if (
    todayResultCache.value &&
    todayResultCache.settingsKey === settingsKey &&
    todayResultCache.date === todayStr &&
    todayResultCache.period === period &&
    todayResultCache.liveSource === liveSource &&
    nowMs - todayResultCache.at < 2500
  ) {
    return todayResultCache.value;
  }

  const settings = loadBurnCapSettings(settingsPath);
  const pricing = loadPricing() || undefined;
  const pricingKey = String(pricing?.syncedAt || 'default');
  const quotaLimits = {
    window5h: Number(settings?.quotaLimits?.window5h || pricing?.quotaLimits?.window5h || 150),
    window7d: Number(settings?.quotaLimits?.window7d || pricing?.quotaLimits?.window7d || 1000),
    claudeWindow5h: Number(settings?.quotaLimits?.claudeWindow5h || pricing?.quotaLimits?.claudeWindow5h || 14),
    claudeWindow7d: Number(settings?.quotaLimits?.claudeWindow7d || pricing?.quotaLimits?.claudeWindow7d || 50),
  };
  const projectBudgetUsd = Number(settings?.projectBudgetUsd || 0);

  if (!fs.existsSync(brainDir)) {
    const resolvedEmpty = resolvePoolWindows({ steps: [], poolCalibration: settings.poolCalibration, quotaLimits, nowMs });
    if (resolvedEmpty.calibrationChanged) {
      try { saveBurnCapSettings({ poolCalibration: resolvedEmpty.updatedCalibration }, settingsPath); } catch { /* Non-critical */ }
    }
    return {
      period, date: todayStr, count: 0, projects: [], folders: [], topChats: [],
      totalCost: 0, totalSteps: 0, totalTokens: 0, totalSavings: 0, avgScore: 0,
      outcome: aggregateOutcomeMetrics([]),
      period7d: buildEmptyPeriod7d(),
      projectBudgetUsd, quotaLimits,
      poolCalibration: resolvedEmpty.calibrationChanged ? resolvedEmpty.updatedCalibration : settings.poolCalibration,
      limits: {
        window5h: { totalQuota: 0, totalCost: 0, totalSteps: 0, totalTokens: 0, byModel: [] },
        window7d: { totalQuota: 0, totalCost: 0, totalSteps: 0, totalTokens: 0, byModel: [] },
        pools: resolvedEmpty.pools, computedAt: nowMs,
      },
    };
  }

  const cutoff5h = nowMs - 5 * 3600 * 1000;
  const cutoff7d = nowMs - 7 * 24 * 3600 * 1000;
  const chats = [];
  const chats7d = [];
  const map5h = new Map();
  const map7d = new Map();
  const allSteps7d = [];

  for (const d of fs.readdirSync(brainDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const tf = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
    try {
      const st = fs.statSync(tf);
      const isTodayCandidate = st.mtimeMs >= todayStartMs;
      const isWithin7d = st.mtimeMs >= cutoff7d;
      if (!isTodayCandidate && !isWithin7d) continue;

      let cached = todayConvCache.get(d.name);
      if (
        !cached ||
        cached.mtimeMs !== st.mtimeMs ||
        cached.size !== st.size ||
        cached.pricingKey !== pricingKey ||
        cached.todayStr !== todayStr
      ) {
        const stats = analyzeConversation(d.name, tf, pricing, new Set(), 3);
        if (!stats || stats.plannerSteps === 0) {
          todayConvCache.set(d.name, { mtimeMs: st.mtimeMs, size: st.size, pricingKey, todayStr, chatRowToday: null, chatRow7d: null, row7d: null, steps7d: [] });
          continue;
        }
        const title = extractChatTitle(tf, d.name, annotationsDir);
        const workspace = detectWorkspaceFromTranscript(tf);
        const outcome = stats.outcome || null;
        const outcomeSummary = buildOutcomeSummary(outcome);
        const daySlice = isTodayCandidate ? sliceConversationForDate(stats, todayStr, pricing, st.mtimeMs) : null;
        const weekSlice = isWithin7d ? sliceConversationForSince(stats, cutoff7d, pricing, st.mtimeMs) : null;
        const chatRowToday = buildChatRow(d.name, title, daySlice, stats, workspace, { outcomeSummary, outcome });
        const chatRow7d = buildChatRow(d.name, title, weekSlice, stats, workspace, { outcomeSummary, outcome });
        const steps7d = [];
        const ownParallelSteps = Array.isArray(stats.bgTimeline)
          ? stats.bgTimeline.filter((p) => p && p.convId === d.name && p.source === 'parallel')
          : [];
        for (const p of [...(stats.timeline || []), ...ownParallelSteps]) {
          const stepMs = p.ts ? Date.parse(p.ts) : NaN;
          const effMs = Number.isFinite(stepMs) ? stepMs : st.mtimeMs;
          if (effMs < cutoff7d) continue;
          steps7d.push({
            effMs, baseModel: p.baseModel || getBaseModelName(p.model),
            stepQuota: p.stepQuota || 0, stepCost: p.stepCost || 0, inp: p.inp || 0, cache: p.cache || 0, out: p.out || 0,
          });
        }
        const row7d = isWithin7d
          ? buildChatRow7d({ id: d.name, title, stats, steps7d, outcomeSummary, outcome })
          : null;
        cached = { mtimeMs: st.mtimeMs, size: st.size, pricingKey, todayStr, chatRowToday, chatRow7d, row7d, steps7d };
        if (todayConvCache.size > 600) todayConvCache.clear();
        todayConvCache.set(d.name, cached);
      }

      const activeRow = period === '7d' ? cached.chatRow7d : cached.chatRowToday;
      if (activeRow) chats.push(activeRow);
      if (isWithin7d && cached.row7d) chats7d.push(cached.row7d);

      if (isWithin7d && cached.steps7d.length > 0) {
        for (const p of cached.steps7d) {
          if (p.effMs < cutoff7d) continue;
          allSteps7d.push(p);
          addModelQuota(map7d, p.baseModel, p);
          if (p.effMs >= cutoff5h) addModelQuota(map5h, p.baseModel, p);
        }
      }
    } catch { /* skip */ }
  }

  chats.sort((a, b) => b.cost - a.cost);
  const resolved = resolvePoolWindows({ steps: allSteps7d, poolCalibration: settings.poolCalibration, quotaLimits, nowMs });
  if (!liveQuota && resolved.calibrationChanged) {
    try { saveBurnCapSettings({ poolCalibration: resolved.updatedCalibration }, settingsPath); } catch { /* Non-critical */ }
  }
  const mergedPools = liveQuota?.pools
    ? {
        gemini: {
          '5h': liveQuota.pools.gemini?.['5h'] || resolved.pools.gemini?.['5h'],
          '7d': liveQuota.pools.gemini?.['7d'] || resolved.pools.gemini?.['7d'],
        },
        claude: {
          '5h': liveQuota.pools.claude?.['5h'] || resolved.pools.claude?.['5h'],
          '7d': liveQuota.pools.claude?.['7d'] || resolved.pools.claude?.['7d'],
        },
      }
    : resolved.pools;
  const effectiveCalibration = liveQuota?.pools
    ? settings.poolCalibration
    : (resolved.calibrationChanged ? resolved.updatedCalibration : settings.poolCalibration);

  const result = {
    period,
    date: todayStr,
    count: chats.length,
    totalCost: chats.reduce((s, c) => s + c.cost, 0),
    totalSteps: chats.reduce((s, c) => s + c.steps, 0),
    totalTokens: chats.reduce((s, c) => s + c.tokens, 0),
    totalSavings: chats.reduce((s, c) => s + c.savings, 0),
    totalRoutingSavings: chats.reduce((s, c) => s + (c.routingSavings || 0), 0),
    totalCompactSavings: chats.reduce((s, c) => s + (c.compactSavings || 0), 0),
    totalCompactCount: chats.reduce((s, c) => s + (c.compactCount || 0), 0),
    totalHookBlocks: chats.reduce((s, c) => s + (c.hookBlocks || 0), 0),
    avgScore: chats.length > 0 ? Math.round(chats.reduce((s, c) => s + c.score, 0) / chats.length) : 0,
    outcome: aggregateOutcomeMetrics(chats.map((c) => ({ outcome: c.outcome, cost: c.cost }))),
    period7d: buildPeriodSummary(chats7d, { label: '7d', topLimit: 10 }),
    projectBudgetUsd,
    triggerBreakdown: aggregateDayTriggers(chats),
    projects: aggregateByEntity(chats, 'projectKey', 'projectName'),
    folders: aggregateByEntity(chats, 'folderKey', 'folderName', 'folderPath'),
    topChats: sanitizeTopChats(chats, 20),
    quotaLimits,
    poolCalibration: effectiveCalibration,
    limits: {
      window5h: finalizeWindow(map5h),
      window7d: finalizeWindow(map7d),
      pools: mergedPools,
      extraPools: liveQuota?.extraPools || [],
      source: liveQuota ? 'live-rpc' : 'estimated',
      fetchedAt: liveQuota?.fetchedAt || null,
      computedAt: nowMs,
    },
  };
  todayResultCache = { at: Date.now(), settingsKey, date: todayStr, period, liveSource, value: result };
  return result;
}

export function getTodayDataForCodex(codexAdapter, settingsPath, opts = {}) {
  const period = opts?.period === '7d' ? '7d' : 'today';
  const now = new Date();
  const nowMs = now.getTime();
  const pricing = loadPricing() || undefined;
  const settings = loadBurnCapSettings(settingsPath);
  const quotaLimits = pricing?.quotaLimits || { window5h: 150, window7d: 1000 };
  const projectBudgetUsd = Number(settings?.projectBudgetUsd || 0);
  const cutoff5h = nowMs - 5 * 3600 * 1000;
  const cutoff7d = nowMs - 7 * 24 * 3600 * 1000;
  const todayStr = getLocalDateStr(now);
  const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

  const recent7d = codexAdapter.listRecentSessions({ sinceMs: cutoff7d, limit: 200 });
  const chats = [];
  const chats7d = [];
  const map5h = new Map();
  const map7d = new Map();
  const allSteps7d = [];
  let latestCodexRateLimits = null;

  for (const sess of recent7d) {
    try {
      const stats = codexAdapter.analyzeSession(sess.id, pricing, sess.filePath);
      if (!stats || stats.plannerSteps === 0) continue;
      if (!latestCodexRateLimits && stats.codexRateLimits) latestCodexRateLimits = stats.codexRateLimits;
      const outcome = stats.outcome || null;
      const outcomeSummary = buildOutcomeSummary(outcome);
      const title = codexAdapter.getSessionTitle(sess.id, sess.filePath);
      const inPeriod = period === '7d' ? sess.mtimeMs >= cutoff7d : sess.mtimeMs >= todayStartMs;
      if (inPeriod) {
        const slice = period === '7d'
          ? sliceConversationForSince(stats, cutoff7d, pricing, sess.mtimeMs)
          : sliceConversationForDate(stats, todayStr, pricing, sess.mtimeMs);
        if (slice && slice.steps > 0) {
          const ws = stats.cwd
            ? resolveWorkspaceFromPaths([stats.cwd])
            : {
                projectKey: stats.project ? `proj:${String(stats.project).toLowerCase()}` : '__none__',
                projectName: stats.project || '',
                folderKey: stats.project ? `dir:${String(stats.project).toLowerCase()}` : '__none__',
                folderName: stats.project || '',
                folderPath: '',
              };
          const row = buildChatRow(sess.id, title, slice, stats, ws, { outcomeSummary, outcome });
          if (row) chats.push(row);
        }
      }
      const sessSteps7d = [];
      for (const p of stats.timeline || []) {
        const stepMs = p.ts ? Date.parse(p.ts) : NaN;
        const effMs = Number.isFinite(stepMs) ? stepMs : sess.mtimeMs;
        if (effMs < cutoff7d) continue;
        const row = {
          effMs, baseModel: p.baseModel || p.model || 'gpt-5.3-codex',
          stepQuota: p.stepQuota || 0, stepCost: p.stepCost || 0, inp: p.inp || 0, cache: p.cache || 0, out: p.out || 0,
        };
        sessSteps7d.push(row);
        allSteps7d.push(row);
        addModelQuota(map7d, row.baseModel, row);
        if (effMs >= cutoff5h) addModelQuota(map5h, row.baseModel, row);
      }
      const row7d = buildChatRow7d({ id: sess.id, title, stats, steps7d: sessSteps7d, outcomeSummary, outcome });
      if (row7d) chats7d.push(row7d);
    } catch { /* skip corrupted rollout */ }
  }

  const resolvedPools = resolvePoolWindows({ steps: allSteps7d, poolCalibration: settings.poolCalibration || {}, quotaLimits, nowMs });
  if (latestCodexRateLimits?.window5h) {
    resolvedPools.pools.claude['5h'] = {
      ...(resolvedPools.pools.claude['5h'] || {}),
      usedPct: latestCodexRateLimits.window5h.usedPct,
      resetAt: latestCodexRateLimits.window5h.resetsAt || resolvedPools.pools.claude['5h']?.resetAt || 0,
      calibrated: true,
    };
  }
  if (latestCodexRateLimits?.window7d) {
    resolvedPools.pools.claude['7d'] = {
      ...(resolvedPools.pools.claude['7d'] || {}),
      usedPct: latestCodexRateLimits.window7d.usedPct,
      resetAt: latestCodexRateLimits.window7d.resetsAt || resolvedPools.pools.claude['7d']?.resetAt || 0,
      calibrated: true,
    };
  }

  chats.sort((a, b) => b.cost - a.cost);
  return {
    agent: 'codex', period, date: todayStr, count: chats.length,
    projects: aggregateByEntity(chats, 'projectKey', 'projectName'),
    folders: aggregateByEntity(chats, 'folderKey', 'folderName', 'folderPath'),
    topChats: sanitizeTopChats(chats, 20),
    totalCost: chats.reduce((s, c) => s + c.cost, 0),
    totalSteps: chats.reduce((s, c) => s + c.steps, 0),
    totalTokens: chats.reduce((s, c) => s + c.tokens, 0),
    totalSavings: chats.reduce((s, c) => s + (c.savings || 0), 0),
    avgScore: chats.length > 0 ? Math.round(chats.reduce((s, c) => s + c.score, 0) / chats.length) : 0,
    outcome: aggregateOutcomeMetrics(chats.map((c) => ({ outcome: c.outcome, cost: c.cost }))),
    period7d: buildPeriodSummary(chats7d, { label: '7d', topLimit: 10 }),
    projectBudgetUsd, quotaLimits, poolCalibration: settings.poolCalibration || {}, codexRateLimits: latestCodexRateLimits,
    limits: { window5h: finalizeWindow(map5h), window7d: finalizeWindow(map7d), pools: resolvedPools.pools, computedAt: nowMs },
  };
}
