/**
 * Antigravity Chat Cost & Integral Efficiency Analyzer (/цена | /cost)
 *
 * Works in 2 modes:
 *  1. PreInvocation Hook (stdin JSON): intercepts `/цена` / `/cost` / `цена:` with 0 model tokens!
 *  2. CLI (`node calc-chat-cost.mjs [--conv <id>] [--today] [--json]`): standalone report.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadPricing as loadCorePricing,
  getLocalDateStr,
  loadBurnCapSettings,
  evaluateSessionReset,
} from '../core/index.mjs';

const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');

const YELLOW_WINDOW = 70_000;
const RED_WINDOW = 110_000;
const START_BASELINE_WINDOW = 22_000;

const VERIFY_CMD_RE = /\b(npm\s+(test|run\s+(test|lint|typecheck|check|build|smoke))|npx\s+(vitest|jest|tsc|eslint)|node\s+--test|node\s+--check|vitest|jest|pytest|tsc\b)/i;
const COMMIT_CMD_RE = /\bgit\s+commit\b/i;

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const SLASH_CMD_ALIASES = new Map([
  ['boost', { key: 'cmd:/boost', label: '/boost', kind: 'command' }],
  ['сложно', { key: 'cmd:/boost', label: '/boost', kind: 'command' }],
  ['plan', { key: 'cmd:/plan', label: '/plan', kind: 'command' }],
  ['план', { key: 'cmd:/plan', label: '/plan', kind: 'command' }],
  ['teamwork', { key: 'cmd:/teamwork', label: '/teamwork', kind: 'command' }],
  ['goal', { key: 'cmd:/goal', label: '/goal', kind: 'command' }],
  ['цель', { key: 'cmd:/goal', label: '/goal', kind: 'command' }],
  ['grill-me', { key: 'cmd:/grill-me', label: '/grill-me', kind: 'command' }],
  ['интервью', { key: 'cmd:/grill-me', label: '/grill-me', kind: 'command' }],
  ['swarm', { key: 'cmd:/swarm', label: '/swarm', kind: 'command' }],
  ['compact', { key: 'cmd:/compact', label: '/compact', kind: 'command' }],
  ['learn', { key: 'cmd:/learn', label: '/learn', kind: 'command' }],
  ['browser', { key: 'cmd:/browser', label: '/browser', kind: 'command' }],
  ['schedule', { key: 'cmd:/schedule', label: '/schedule', kind: 'command' }],
  ['wave', { key: 'skill:wave', label: 'wave', kind: 'skill' }],
  ['flow', { key: 'skill:flow', label: 'flow', kind: 'skill' }],
  ['поток', { key: 'skill:flow', label: 'flow', kind: 'skill' }],
  ['brain', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['мозг', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['brainux', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['ux', { key: 'skill:ux', label: 'ux', kind: 'skill' }],
  ['diag', { key: 'skill:diag', label: 'diag', kind: 'skill' }],
  ['диаг', { key: 'skill:diag', label: 'diag', kind: 'skill' }],
  ['drift', { key: 'skill:drift-guard', label: 'drift-guard', kind: 'skill' }],
  ['дрейф', { key: 'skill:drift-guard', label: 'drift-guard', kind: 'skill' }],
  ['phoenix', { key: 'skill:phoenix', label: 'phoenix', kind: 'skill' }],
  ['феникс', { key: 'skill:phoenix', label: 'phoenix', kind: 'skill' }],
  ['zvezda', { key: 'skill:zvezda', label: 'zvezda', kind: 'skill' }],
  ['звезда', { key: 'skill:zvezda', label: 'zvezda', kind: 'skill' }],
  ['north-star', { key: 'skill:zvezda', label: 'zvezda', kind: 'skill' }],
  ['plandnya', { key: 'skill:plandnya', label: 'plandnya', kind: 'skill' }],
  ['план-дня', { key: 'skill:plandnya', label: 'plandnya', kind: 'skill' }],
  ['close-day', { key: 'skill:close-day', label: 'close-day', kind: 'skill' }],
  ['закрытие', { key: 'skill:close-day', label: 'close-day', kind: 'skill' }],
  ['rediska', { key: 'skill:rediska', label: 'rediska', kind: 'skill' }],
  ['редиска', { key: 'skill:rediska', label: 'rediska', kind: 'skill' }],
  ['cena', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['цена', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['cost', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['финал', { key: 'skill:verification-loop', label: 'verification-loop', kind: 'skill' }],
  ['article-critic', { key: 'skill:article-idea-critic', label: 'article-idea-critic', kind: 'skill' }],
  ['идея', { key: 'skill:article-idea-critic', label: 'article-idea-critic', kind: 'skill' }],
  ['generate-fresh-ideas', { key: 'skill:generate-fresh-ideas', label: 'generate-fresh-ideas', kind: 'skill' }],
  ['идеи', { key: 'skill:generate-fresh-ideas', label: 'generate-fresh-ideas', kind: 'skill' }],
]);

const COLON_PREFIX_ALIASES = new Map([
  ['план', { key: 'cmd:/plan', label: '/plan', kind: 'command' }],
  ['сложно', { key: 'cmd:/boost', label: '/boost', kind: 'command' }],
  ['цель', { key: 'cmd:/goal', label: '/goal', kind: 'command' }],
  ['интервью', { key: 'cmd:/grill-me', label: '/grill-me', kind: 'command' }],
  ['финал', { key: 'skill:verification-loop', label: 'verification-loop', kind: 'skill' }],
  ['мозг', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['brain', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['ux', { key: 'skill:ux', label: 'ux', kind: 'skill' }],
  ['диаг', { key: 'skill:diag', label: 'diag', kind: 'skill' }],
  ['дрейф', { key: 'skill:drift-guard', label: 'drift-guard', kind: 'skill' }],
  ['drift', { key: 'skill:drift-guard', label: 'drift-guard', kind: 'skill' }],
  ['феникс', { key: 'skill:phoenix', label: 'phoenix', kind: 'skill' }],
  ['phoenix', { key: 'skill:phoenix', label: 'phoenix', kind: 'skill' }],
  ['звезда', { key: 'skill:zvezda', label: 'zvezda', kind: 'skill' }],
  ['редиска', { key: 'skill:rediska', label: 'rediska', kind: 'skill' }],
  ['цена', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['flow', { key: 'skill:flow', label: 'flow', kind: 'skill' }],
  ['поток', { key: 'skill:flow', label: 'flow', kind: 'skill' }],
  ['идеи', { key: 'skill:generate-fresh-ideas', label: 'generate-fresh-ideas', kind: 'skill' }],
]);

function addTriggerUnique(list, item) {
  if (!item || !item.key) return;
  const existing = list.find((x) => x.key === item.key);
  if (existing) {
    if (existing.mode !== 'manual' && item.mode === 'manual') existing.mode = 'manual';
    return;
  }
  list.push({ ...item });
}

export function detectUserTurnTriggers(rawContent) {
  const txt = String(rawContent || '');
  const found = [];
  const reqMatch = txt.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const req = (reqMatch ? reqMatch[1] : txt).trim();
  const isBurnCapNotice = /^🔥/u.test(req);

  // 1. Explicit slash commands in user request text (skip quoted BurnCap notices)
  if (!isBurnCapNotice && req) {
    const slashRe = /(?:^|[\s(])\/([a-zа-яё][a-zа-яё0-9_-]{1,28})(?=$|[\s.,!?;:)])/giu;
    let m;
    while ((m = slashRe.exec(req)) !== null) {
      const token = m[1].toLowerCase();
      const spec = SLASH_CMD_ALIASES.get(token);
      if (spec) {
        const key = spec.kind === 'skill' ? `${spec.key}:manual` : spec.key;
        addTriggerUnique(found, { ...spec, key, mode: 'manual' });
      }
    }
    const colonM = req.match(/^([a-zа-яё-]+)\s*:/iu);
    if (colonM) {
      const spec = COLON_PREFIX_ALIASES.get(colonM[1].toLowerCase());
      if (spec) {
        const key = spec.kind === 'skill' ? `${spec.key}:manual` : spec.key;
        addTriggerUnique(found, { ...spec, key, mode: 'manual' });
      }
    }
  }

  // 2. Built-in Antigravity XML tags attached to USER_INPUT
  if (/<ORCHESTRATOR>/i.test(txt)) {
    const hasExplicitTeamwork = found.some((x) => x.key === 'cmd:/teamwork');
    const hasExplicitBoost = found.some((x) => x.key === 'cmd:/boost');
    if (!hasExplicitTeamwork && !hasExplicitBoost) {
      addTriggerUnique(found, { key: 'cmd:/boost', label: '/boost', kind: 'command', mode: 'auto' });
    }
  }
  if (/<GRILL_ME>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/grill-me', label: '/grill-me', kind: 'command', mode: 'manual' });
  }
  if (/<LEARN>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/learn', label: '/learn', kind: 'command', mode: 'manual' });
  }
  if (/<PLAN>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/plan', label: '/plan', kind: 'command', mode: 'manual' });
  }
  if (/<GOAL>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/goal', label: '/goal', kind: 'command', mode: 'manual' });
  }
  if (/<TEAMWORK>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/teamwork', label: '/teamwork', kind: 'command', mode: 'manual' });
  }

  const skillTagRe = /<SKILL>([\s\S]*?)<\/SKILL>/gi;
  let sm;
  while ((sm = skillTagRe.exec(txt)) !== null) {
    const body = sm[1] || '';
    const nameM =
      body.match(/use the "([^"]+)" skill/i) ||
      body.match(/(?:^|[\\/])skills[\\/]([^\\/]+)[\\/]SKILL\.md/i);
    const skillName = nameM ? nameM[1].trim().toLowerCase() : '';
    if (skillName) {
      addTriggerUnique(found, { key: `skill:${skillName}:manual`, label: skillName, kind: 'skill', mode: 'manual' });
    }
  }

  return found;
}

function extractSkillNameFromPath(rawPath) {
  const clean = String(rawPath || '').replace(/^"+|"+$/g, '').trim();
  const m = clean.match(/(?:^|[\\/])skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i);
  return m ? m[1].trim().toLowerCase() : '';
}

function resolveSubagentTrigger(callToolName, typeName, currentTurnTriggers) {
  const cleanType = String(typeName || '').replace(/^"+|"+$/g, '').trim();
  if (/^DeepInvestigator/i.test(cleanType)) {
    const explicitBoost = currentTurnTriggers.find((t) => t.key === 'cmd:/boost');
    return {
      key: 'cmd:/boost',
      label: '/boost',
      kind: 'command',
      mode: explicitBoost?.mode || 'auto',
    };
  }
  if (callToolName === 'swarm') {
    const explicit = currentTurnTriggers.find((t) => t.key === 'cmd:/swarm' || t.key === 'cmd:/teamwork');
    if (explicit) return { ...explicit };
    return { key: 'cmd:/swarm', label: '/swarm', kind: 'command', mode: 'auto' };
  }
  const active = currentTurnTriggers.filter((t) => t.key !== 'cmd:/compact');
  if (active.length > 0) {
    const rank = (t) =>
      (t.kind === 'command' && t.mode === 'manual' ? 4 :
       t.kind === 'skill' && t.mode === 'manual' ? 3 :
       t.kind === 'skill' && t.mode === 'auto' ? 2 : 1);
    const sorted = [...active].sort((a, b) => rank(b) - rank(a));
    const primary = sorted[0];
    const extra = sorted.slice(1).map((x) => x.label);
    return extra.length > 0 ? { ...primary, secondary: extra } : { ...primary };
  }
  const subKindRaw = cleanType || (callToolName === 'run_workflow' ? 'workflow' : 'subagent');
  const subKindSlug = subKindRaw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'subagent';
  return { key: `model:${subKindSlug}`, label: subKindRaw, kind: 'model', mode: 'auto' };
}

function loadPricing() {
  const loaded = loadCorePricing();
  if (loaded && typeof loaded === 'object') return loaded;
  return {
    tieredThreshold: 200_000,
    defaultModel: {
      label: 'Default Model',
      tier: 'light',
      input: 0.5,
      cacheRead: 0.05,
      output: 3.0,
      tieredMultiplier: 1.5,
      quotaWeight: 0.5,
      quotaLabel: '🟢 Низкий',
    },
    models: {},
  };
}

function getModelSpec(pricing, modelId) {
  if (modelId && pricing.models?.[modelId]) {
    return { ...pricing.models[modelId], isFallback: false, rawModelId: modelId };
  }
  const id = String(modelId || '').toLowerCase();
  const level = id.includes('xhigh')
    ? 'xhigh'
    : id.includes('high')
      ? 'high'
      : id.includes('low')
        ? 'low'
        : 'medium';

  let matched = null;
  if (id.includes('opus')) matched = pricing.models['claude-opus-5-5-low'];
  else if (id.includes('sonnet')) matched = pricing.models['claude-sonnet-5-5-low'];
  else if (id.includes('carbon')) matched = pricing.models[`gemini-4-carbon-${level}`] || pricing.models['gemini-4-carbon-medium'];
  else if (id.includes('argon')) matched = pricing.models[`gemini-4-argon-${level}`] || pricing.models['gemini-4-argon-medium'];
  else if (id.includes('neon')) matched = pricing.models[`gemini-4-neon-${level}`] || pricing.models['gemini-4-neon-medium'];
  else if (id.includes('hydrogen')) {
    matched =
      pricing.models[`gemini-4-hydrogen-${level}`] ||
      pricing.models[`gemini-4-hydrogen-tiered-${level}`] ||
      pricing.models['gemini-4-hydrogen-medium'];
  } else if (id.includes('flash')) {
    matched = pricing.models['gemini-3.8-flash-medium'];
  }

  if (matched) {
    return { ...matched, isFallback: true, fallbackKind: 'heuristic', rawModelId: modelId };
  }
  return {
    ...pricing.defaultModel,
    label: modelId || pricing.defaultModel.label,
    isFallback: true,
    fallbackKind: 'default',
    rawModelId: modelId,
  };
}

export function getBaseModelName(label) {
  return String(label || 'Unknown')
    .replace(/\s*\((?:low|med|medium|high|xhigh|minimal|max)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function calcStepCost(spec, tieredThreshold, inp, cache, out) {
  const win = inp + cache;
  const mult = win > tieredThreshold ? (spec.tieredMultiplier || 2.0) : 1.0;
  const costIn = (inp / 1_000_000) * spec.input * mult;
  const costCache = (cache / 1_000_000) * spec.cacheRead * mult;
  const costOut = (out / 1_000_000) * spec.output * mult;
  return costIn + costCache + costOut;
}

function fmtTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return `${Math.round(n)}`;
}

function fmtUsd(n) {
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 0.1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

function countTextLines(str) {
  if (!str || typeof str !== 'string') return 0;
  return str.split(/\r?\n/).length;
}

function resolveTranscript(convId, explicitPath = '') {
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

function summarizeSubagentTask(raw, maxLen = 140) {
  let s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (m) s = m[1].trim();
  s = s.replace(/<\/?(?:original_task|prior_attempt|user_request|system_message|context)[^>]*>/gi, ' ');
  s = s.replace(/\*{0,2}(?:Task|Additional Context)\*{0,2}\s*:\s*/gi, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  if (s.length > maxLen) return `${s.slice(0, maxLen - 1).trimEnd()}…`;
  return s;
}

function shortFileBase(rawPath) {
  const clean = String(rawPath || '').replace(/^"+|"+$/g, '').trim();
  if (!clean) return '';
  const base = path.basename(clean);
  if (!base || base === '.' || base === '..') return '';
  return base;
}

/**
 * Analyzes a conversation transcript (+ discovered child subagent transcripts up to depth 1).
 */
export function analyzeConversation(convId, explicitTranscriptPath = '', pricing = loadPricing(), visited = new Set(), depth = 0) {
  if (visited.has(convId)) return null;
  visited.add(convId);

  const transcriptPath = resolveTranscript(convId, explicitTranscriptPath);
  if (!transcriptPath) return null;

  const raw = fs.readFileSync(transcriptPath, 'utf8');
  const lines = raw.split('\n').filter(Boolean);

  const byModel = new Map();
  const stepTokens = []; // { modelId, inp, cache, out, win }
  const timeline = []; // time-series for HUD chart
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
  let currentTurnTriggers = [];

  function recordTriggerHit(trItem) {
    if (!trItem || !trItem.key) return null;
    const prev = triggerMap.get(trItem.key) || {
      key: trItem.key,
      label: trItem.label,
      kind: trItem.kind,
      mode: trItem.mode || 'auto',
      hits: 0,
      directSteps: 0,
      directCost: 0,
      subagentCount: 0,
      subagentSteps: 0,
      subagentCost: 0,
    };
    if (prev.mode !== 'manual' && trItem.mode === 'manual') prev.mode = 'manual';
    prev.hits += 1;
    triggerMap.set(trItem.key, prev);
    return prev;
  }

  function ensureTriggerBucket(trItem) {
    if (!trItem || !trItem.key) return null;
    if (!triggerMap.has(trItem.key)) {
      triggerMap.set(trItem.key, {
        key: trItem.key,
        label: trItem.label,
        kind: trItem.kind,
        mode: trItem.mode || 'auto',
        hits: 0,
        directSteps: 0,
        directCost: 0,
        subagentCount: 0,
        subagentSteps: 0,
        subagentCost: 0,
      });
    }
    const bucket = triggerMap.get(trItem.key);
    if (bucket.mode !== 'manual' && trItem.mode === 'manual') bucket.mode = 'manual';
    return bucket;
  }

  let plannerSteps = 0;
  let userTurns = 0;
  let modelSwitches = 0;
  let prevModel = '';
  let grossLinesAdded = 0;

  let totalInp = 0;
  let totalCache = 0;
  let totalOut = 0;
  let currentWindow = 0;
  let startWindow = 0;
  let maxWindow = 0;
  let windowSum = 0;

  let truncatedToolOutputs = 0;
  let largeSpikeSteps = 0;
  let errorSteps = 0;
  let hookBlocks = 0;
  let commandsRun = 0;
  let substantialReplies = 0;
  let subagentCallsPending = 0;
  let firstEditStep = 0;
  let greenChecks = 0;
  let gitCommits = 0;

  let prevWin = 0;
  let maxMainStepIndex = -1;
  let runningCumCost = 0;
  const localBgTimeline = [];
  let pendingCompaction = false;
  let pendingToolKinds = [];
  let pendingCmdKinds = [];
  let pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };

  function classifyToolCall(tc) {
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

  for (const line of lines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    if (obj.type === 'CHECKPOINT') {
      if (Number.isFinite(obj.step_index)) {
        maxMainStepIndex = Math.max(maxMainStepIndex, obj.step_index);
      }
      pendingCompaction = true;
      continue;
    }

    if (obj.type === 'USER_INPUT') {
      userTurns += 1;
      const txt = String(obj.content || '');
      if (/<USER_REQUEST>\s*\/compact\s*<\/USER_REQUEST>/i.test(txt)) {
        pendingCompaction = true;
      }
      currentTurnTriggers = detectUserTurnTriggers(txt);
      for (const trItem of currentTurnTriggers) {
        if (trItem.key !== 'cmd:/compact') recordTriggerHit(trItem);
      }
      const hasImg =
        txt.includes('.user_uploaded') ||
        txt.includes('image/') ||
        /\.(png|jpe?g|webp|gif)\b/i.test(txt) ||
        Array.isArray(obj.attachments) && obj.attachments.length > 0;
      pendingWeights.user += Math.max(120, txt.length) + (hasImg ? 4000 : 0);
      continue;
    }

    if (obj.type === 'PLANNER_RESPONSE') {
      plannerSteps += 1;
      const modelId = obj.model || 'unknown';
      const switchedHere = Boolean(prevModel && prevModel !== modelId);
      if (switchedHere) {
        modelSwitches += 1;
      }
      prevModel = modelId;

      const inp = Number(obj.input_tokens || 0);
      const cache = Number(obj.cache_read_tokens || 0);
      const rawOut = Number(obj.output_tokens || 0);
      const explicitThink = Number(obj.thinking_tokens || 0);
      const out = rawOut + explicitThink;
      const win = inp + cache;

      // Separate visible answer (text vs tool_calls) from reasoning (thinking) tokens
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

      const stepIdx = Number(obj.step_index);
      const isStaleParallelStep =
        Number.isFinite(stepIdx) && maxMainStepIndex >= 0 && stepIdx <= maxMainStepIndex - 3;

      if (!isStaleParallelStep) {
        if (Number.isFinite(stepIdx)) {
          maxMainStepIndex = Math.max(maxMainStepIndex, stepIdx);
        }
        if (plannerSteps === 1 && win > 0) startWindow = win;
        if (win > 0) {
          currentWindow = win;
          windowSum += win;
          if (win > maxWindow) maxWindow = win;
        }
        if (plannerSteps > 1 && inp >= 14_000) {
          largeSpikeSteps += 1;
        }
      }

      const compactedHere = !isStaleParallelStep && plannerSteps > 1 && pendingCompaction;
      if (!isStaleParallelStep) {
        pendingCompaction = false;
      }

      let inpCacheRebuild = 0;
      let inpCode = 0;
      let inpDocs = 0;
      let inpTerm = 0;
      let inpUser = 0;

      if (plannerSteps === 1) {
        // Step 1: baseline system prompt/rules (docs) + first user input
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
          // Compact summary + system prompt goes to docs; user turn if any to user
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

      if (!isStaleParallelStep && win > 0) prevWin = win;
      pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };
      pendingToolKinds = [];
      pendingCmdKinds = [];

      totalInp += inp;
      totalCache += cache;
      totalOut += out;
      stepTokens.push({ modelId, inp, cache, out, win });

      const spec = getModelSpec(pricing, modelId);
      if (spec.isFallback && modelId && modelId !== 'unknown') {
        unpricedModels.add(modelId);
      }
      const stepCost = calcStepCost(spec, pricing.tieredThreshold || 200_000, inp, cache, out);
      const stepQuota = stepCost * (spec.quotaWeight || 1.0);
      const baseModel = getBaseModelName(spec.label);
      runningCumCost += stepCost;
      if (!isStaleParallelStep) {
        const activeTurnTr = currentTurnTriggers.filter((t) => t.key !== 'cmd:/compact');
        if (activeTurnTr.length > 0) {
          const share = stepCost / activeTurnTr.length;
          for (const trItem of activeTurnTr) {
            const bucket = ensureTriggerBucket(trItem);
            if (bucket) {
              bucket.directSteps += 1;
              bucket.directCost += share;
            }
          }
        }
      }
      if (isStaleParallelStep) {
        localBgTimeline.push({
          ts: obj.created_at || '',
          model: spec.label,
          baseModel,
          convId,
          stepCost,
          inp,
          cache,
          out,
          source: 'parallel',
        });
        if (timeline.length > 0) {
          timeline[timeline.length - 1].cumCost = runningCumCost;
        }
      } else {
        timeline.push({
          idx: plannerSteps,
          ts: obj.created_at || '',
          modelId,
          model: spec.label,
          baseModel,
          win,
          inp,
          inpCacheRebuild,
          inpCode,
          inpDocs,
          inpTerm,
          inpUser,
          cache,
          out,
          outAnswer,
          outText,
          outTools,
          outThink,
          stepCost,
          stepQuota,
          cumCost: runningCumCost,
          switched: switchedHere,
          compacted: compactedHere,
        });
      }
      const prevAgg = byModel.get(modelId) || {
        modelId,
        label: spec.label,
        baseModel,
        quotaLabel: spec.quotaLabel,
        quotaWeight: spec.quotaWeight,
        steps: 0,
        inp: 0,
        cache: 0,
        out: 0,
        cost: 0,
        quotaUnits: 0,
      };
      prevAgg.steps += 1;
      prevAgg.inp += inp;
      prevAgg.cache += cache;
      prevAgg.out += out;
      prevAgg.cost += stepCost;
      prevAgg.quotaUnits += stepQuota;
      byModel.set(modelId, prevAgg);

      if (typeof obj.content === 'string' && obj.content.trim().length >= 220) {
        substantialReplies += 1;
      }

      subagentCallsPending = 0;
      pendingSubagentCalls.length = 0;

      if (Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          pendingToolKinds.push(classifyToolCall(tc));
          const name = tc?.name || '';
          const args = tc?.args || {};
          if (name) toolCounts.set(name, (toolCounts.get(name) || 0) + 1);
          const candidatePath = args.Path || args.path || args.FilePath || args.Arguments?.relative_path || '';
          if (candidatePath && touchedFiles.length < 6) {
            const base = shortFileBase(candidatePath);
            if (base && !touchedFileSet.has(base)) {
              touchedFileSet.add(base);
              touchedFiles.push(base);
            }
          }
          if (name === 'read_file') {
            const autoSkill = extractSkillNameFromPath(args.Path || args.path || '');
            if (autoSkill) {
              const manualKey = `skill:${autoSkill}:manual`;
              const autoKey = `skill:${autoSkill}:auto`;
              const alreadyInTurn = currentTurnTriggers.find(
                (t) => t.key === manualKey || t.key === autoKey || t.key === `skill:${autoSkill}`,
              );
              if (!alreadyInTurn) {
                const autoTr = { key: autoKey, label: autoSkill, kind: 'skill', mode: 'auto' };
                currentTurnTriggers.push(autoTr);
                recordTriggerHit(autoTr);
              }
            }
          }
          if (name === 'edit_file' || name === 'write_file') {
            const p = String(args.Path || '').replace(/^"+|"+$/g, '');
            const isArtifact = Boolean(args.ArtifactMetadata) || p.includes('\\brain\\') || p.includes('/brain/');
            if (p && !p.includes('\\scratch\\inspect-') && !isArtifact) {
              if (!firstEditStep) firstEditStep = plannerSteps;
              editedFiles.add(p);
              fileEditCounts.set(p, (fileEditCounts.get(p) || 0) + 1);
              if (name === 'write_file') {
                grossLinesAdded += countTextLines(args.Content || args.content);
              } else if (Array.isArray(args.Edits)) {
                for (const ed of args.Edits) grossLinesAdded += countTextLines(ed?.Replacement);
              } else {
                grossLinesAdded += countTextLines(args.Replacement);
              }
            }
            pendingCmdKinds.push(null);
          } else if (name === 'call_mcp_tool') {
            const srv = String(args.ServerName || '').toLowerCase();
            const mt = String(args.ToolName || '').toLowerCase();
            if (srv === 'serena' && /^(replace_|insert_|rename_symbol)/i.test(mt)) {
              const rel = String(args.Arguments?.relative_path || '').trim();
              if (rel) {
                if (!firstEditStep) firstEditStep = plannerSteps;
                editedFiles.add(rel);
                fileEditCounts.set(rel, (fileEditCounts.get(rel) || 0) + 1);
                grossLinesAdded += countTextLines(args.Arguments?.body || args.Arguments?.repl || args.Arguments?.replacement);
              }
            }
            pendingCmdKinds.push(null);
          } else if (name === 'run_command') {
            commandsRun += 1;
            const cmdLine = String(args.CommandLine || args.commandLine || '');
            if (COMMIT_CMD_RE.test(cmdLine)) {
              pendingCmdKinds.push('commit');
            } else if (VERIFY_CMD_RE.test(cmdLine)) {
              pendingCmdKinds.push('verify');
            } else {
              pendingCmdKinds.push('other');
            }
          } else if (name === 'invoke_subagent' || name === 'swarm' || name === 'run_workflow') {
            const unquote = (v) => String(v || '').replace(/^"+|"+$/g, '').trim();
            const callerModel = spec.label;
            if (name === 'invoke_subagent') {
              subagentCallsPending += 1;
              const typeName = unquote(args.TypeName);
              const trigger = resolveSubagentTrigger(name, typeName, currentTurnTriggers);
              pendingSubagentCalls.push({
                role: unquote(args.Role) || typeName || 'subagent',
                requestedModel: unquote(args.Model) || 'inherit',
                typeName,
                task: summarizeSubagentTask(args.Prompt || ''),
                callerModel,
                trigger,
              });
            } else if (name === 'swarm' && unquote(args.action) === 'add') {
              subagentCallsPending += 1;
              const trigger = resolveSubagentTrigger(name, 'swarm', currentTurnTriggers);
              pendingSubagentCalls.push({
                role: unquote(args.name) || 'swarm-worker',
                requestedModel: unquote(args.model) || 'inherit',
                typeName: 'swarm',
                task: summarizeSubagentTask(args.brief || ''),
                callerModel,
                trigger,
              });
            } else if (name === 'run_workflow') {
              subagentCallsPending += 1;
              const trigger = resolveSubagentTrigger(name, 'run_workflow', currentTurnTriggers);
              pendingSubagentCalls.push({
                role: 'workflow',
                requestedModel: 'inherit',
                typeName: 'run_workflow',
                task: summarizeSubagentTask(args.Description || ''),
                callerModel,
                trigger,
              });
            }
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
      const weight = Math.max(80, content.length + errText.length);
      pendingWeights[kind] = (pendingWeights[kind] || 0) + weight;

      if (subagentCallsPending > 0 || content.includes('Created the following subagent:')) {
        const matches = content.match(UUID_RE) || [];
        const validIds = [];
        for (const m of matches) {
          if (m !== convId && fs.existsSync(path.join(BRAIN_DIR, m))) {
            validIds.push(m);
          }
        }
        if (validIds.length > 0) {
          const meta = pendingSubagentCalls.length > 0 ? pendingSubagentCalls.shift() : null;
          for (const m of validIds) {
            subagentIds.add(m);
            if (meta && !subagentMeta.has(m)) subagentMeta.set(m, meta);
          }
          if (subagentCallsPending > 0) {
            subagentCallsPending = Math.max(0, subagentCallsPending - 1);
          }
        }
      }

      const isError = obj.status === 'ERROR' || obj.type === 'ERROR_MESSAGE';
      if (isError) {
        const isHookBlock =
          errText.includes('hook') ||
          content.includes('anti-bloat-guard') ||
          content.includes('thrashing-watchdog') ||
          content.includes('prod-safety-gate') ||
          content.includes('sql-schema-guard') ||
          content.includes('test-runner-guard');
        if (isHookBlock) {
          hookBlocks += 1;
        } else {
          errorSteps += 1;
        }
      } else if (cmdKind === 'verify') {
        const failedCmd = /exited with code [1-9]\d*\b/i.test(content);
        if (!failedCmd) greenChecks += 1;
      } else if (cmdKind === 'commit') {
        const failedCmd = /exited with code [1-9]\d*\b/i.test(content);
        if (!failedCmd) gitCommits += 1;
      }

      const isRealToolTruncation =
        content.includes("The tool's output was truncated") ||
        content.includes('Partial read (lines');

      if (isRealToolTruncation) {
        truncatedToolOutputs += 1;
      }
    }
  }

  // Analyze child subagents (up to depth 3)
  const subagents = [];
  const routingMap = [];
  if (depth < 3) {
    for (const subId of subagentIds) {
      if (visited.size > 30) break;
      const subStats = analyzeConversation(subId, '', pricing, visited, depth + 1);
      if (subStats && subStats.plannerSteps > 0) {
        const meta = subagentMeta.get(subId);
        if (meta) {
          subStats.requestedModel = meta.requestedModel;
          subStats.role = meta.role;
          subStats.typeName = meta.typeName;
          subStats.task = meta.task || '';
          subStats.callerModel = meta.callerModel || '';
          subStats.trigger = meta.trigger || { key: 'model:subagent', label: 'model', kind: 'model', mode: 'auto' };
        } else {
          subStats.trigger = { key: 'model:subagent', label: 'model', kind: 'model', mode: 'auto' };
        }
        const trBucket = ensureTriggerBucket(subStats.trigger);
        if (trBucket) {
          if (subStats.trigger.kind === 'model') trBucket.hits += 1;
          trBucket.subagentCount += 1;
          trBucket.subagentSteps += subStats.grandSteps || 0;
          trBucket.subagentCost += subStats.grandCost || 0;
        }
        subStats.spawnedBy = depth === 0 ? '__main__' : '';
        for (const u of (subStats.unpricedModels || [])) unpricedModels.add(u);
        for (const bm of (subStats.byModel || [])) {
          routingMap.push({
            convId: subId,
            role: meta?.role || 'subagent',
            requestedModel: meta?.requestedModel || 'unknown',
            actualModelId: bm.modelId,
            actualLabel: bm.label,
          });
        }
        for (const rm of (subStats.routingMap || [])) routingMap.push(rm);
        subagents.push(subStats);
      }
    }
  }

  const subCost = subagents.reduce((s, a) => s + a.grandCost, 0);
  const subInp = subagents.reduce((s, a) => s + a.grandInp, 0);
  const subCache = subagents.reduce((s, a) => s + a.grandCache, 0);
  const subOut = subagents.reduce((s, a) => s + a.grandOut, 0);
  const subSteps = subagents.reduce((s, a) => s + a.grandSteps, 0);

  // Aggregate background models across all subagents (recursively)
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
    for (const m of (a.byModel || [])) mergeSubModel(m);
    for (const m of (a.subByModel || [])) mergeSubModel(m);
    const parentLabel = a.typeName && a.role && a.role !== a.typeName
      ? `${a.typeName} (${a.role})`
      : (a.typeName || a.role || 'subagent');
    for (const p of (a.timeline || [])) {
      bgTimeline.push({
        ts: p.ts || '',
        model: p.model,
        baseModel: p.baseModel,
        convId: a.convId,
        stepCost: p.stepCost || 0,
        inp: p.inp || 0,
        cache: p.cache || 0,
        out: p.out || 0,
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
    for (const p of (a.bgTimeline || [])) {
      const inheritedTrigger =
        p.trigger && p.trigger.key !== 'model:subagent' ? p.trigger : (a.trigger || p.trigger || null);
      bgTimeline.push({
        ...p,
        trigger: inheritedTrigger,
        spawnedBy: p.spawnedBy && p.spawnedBy !== '__main__' ? p.spawnedBy : parentLabel,
      });
    }
  }
  bgTimeline.sort((a, b) => (Date.parse(a.ts) || 0) - (Date.parse(b.ts) || 0));
  const subByModel = [...subByModelMap.values()].sort((a, b) => b.cost - a.cost);

  const ownCost = [...byModel.values()].reduce((s, m) => s + m.cost, 0);
  const grandCost = ownCost + subCost;
  const grandInp = totalInp + subInp;
  const grandCache = totalCache + subCache;
  const grandOut = totalOut + subOut;
  const grandSteps = plannerSteps + subSteps;
  const grandTotalTokens = grandInp + grandCache + grandOut;

  // Counterfactual savings from switching models (compared to running all steps on the pricier model used in chat)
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

  // Counterfactual savings from /compact (avoided window bloat & tier multipliers on subsequent steps)
  let compactCount = 0;
  let compactSavingsUsd = 0;
  let virtualExtraWin = 0;
  for (let i = 0; i < timeline.length; i += 1) {
    const p = timeline[i];
    if (p.compacted) {
      compactCount += 1;
      const prevW = i > 0 ? (timeline[i - 1].win || 0) : 0;
      virtualExtraWin += Math.max(0, prevW - (p.win || 0));
    } else if (virtualExtraWin > 0) {
      const sp = getModelSpec(pricing, p.modelId || p.model);
      const thresh = sp.tieredThreshold || pricing.tieredThreshold || 200_000;
      const noCompactCost = calcStepCost(sp, thresh, p.inp || 0, (p.cache || 0) + virtualExtraWin, p.out || 0);
      compactSavingsUsd += Math.max(0, noCompactCost - (p.stepCost || 0));
    }
  }
  const totalSavingsUsd = routingSavingsUsd + compactSavingsUsd;

  const lastPt = timeline.length > 0 ? timeline[timeline.length - 1] : null;
  const lastSpec = lastPt ? getModelSpec(pricing, lastPt.modelId || lastPt.model) : null;
  const modelTierThreshold = lastSpec?.tieredThreshold || pricing.tieredThreshold || 200_000;
  const modelTierMult = lastSpec?.tieredMultiplier ?? 2.0;
  const isFlatTier = modelTierMult <= 1.01;
  const currentTierMultiplier = (!isFlatTier && currentWindow > modelTierThreshold) ? modelTierMult : 1.0;
  const lastStepCost = lastPt ? (lastPt.stepCost || 0) : 0;

  // Check if flagship model is doing too many routine steps on large window without edits
  let flagshipRoutineSteps = 0;
  for (const st of stepTokens) {
    const sp = getModelSpec(pricing, st.modelId);
    if (sp.tier === 'flagship' && st.win >= YELLOW_WINDOW) {
      flagshipRoutineSteps += 1;
    }
  }

  // Repeated edits on same file (>3 times = thrashing indicator)
  let repeatedFileEdits = 0;
  for (const count of fileEditCounts.values()) {
    if (count > 3) repeatedFileEdits += count - 3;
  }

  // Integral Efficiency Score (0..100)
  // 1. Bloat Penalty (0..35): truncated tool outputs + huge uncached token spikes (>14K fresh tokens in 1 step)
  const pBloat = Math.min(35, truncatedToolOutputs * 4 + largeSpikeSteps * 5);

  // 2. Thrash Penalty (0..25): real tool errors (4 pts), hook blocks separately (1 pt), repeated edits (3 pts)
  const pThrash = Math.min(25, errorSteps * 4 + hookBlocks * 1 + repeatedFileEdits * 3);

  // 3. Window Tax Penalty (0..20): average context window bloat (aligned with 70K/110K thresholds)
  const avgWindow = plannerSteps > 0 ? windowSum / plannerSteps : 0;
  const pWindow = avgWindow <= 35_000
    ? 0
    : Math.min(20, Math.round(((avgWindow - 35_000) / (RED_WINDOW - 35_000)) * 20));

  // 4. Output / Idle Ratio Penalty (0..20)
  // Do not penalize deep research before the first edit in surgical chats (1-2 edited files)
  const isCodingMode = editedFiles.size > 0;
  const preEditSteps = firstEditStep > 1 ? firstEditStep - 1 : 0;
  const surgicalResearchCredit =
    isCodingMode && editedFiles.size <= 2 && preEditSteps > 0 ? Math.min(preEditSteps, 10) : 0;
  const effectiveSteps = Math.max(1, plannerSteps - surgicalResearchCredit);
  const usefulUnits = isCodingMode
    ? editedFiles.size + substantialReplies * 0.4
    : Math.max(1, substantialReplies + userTurns * 0.5);
  const stepsPerUnit = effectiveSteps / Math.max(1, usefulUnits);
  const pIdle = stepsPerUnit <= 4.5
    ? 0
    : Math.min(20, Math.round((stepsPerUnit - 4.5) * 2.5));

  // 5. Quality Counter-Metric (-4..+5): rewards verified coding (green checks / commit), penalizes unverified multi-file edits
  let qualityBonus = 0;
  if (isCodingMode) {
    if (greenChecks > 0 || gitCommits > 0) {
      qualityBonus = Math.min(5, (greenChecks > 0 ? 3 : 0) + (gitCommits > 0 ? 2 : 0));
    } else if (editedFiles.size >= 2 && plannerSteps >= 5) {
      qualityBonus = -4;
    }
  }

  // Bonus (+0..5) for smart model routing savings
  const routingBonus = routingSavingsUsd >= 0.05 ? Math.min(5, Math.round((routingSavingsUsd / Math.max(0.01, counterfactualMaxCost)) * 8)) : 0;

  const score = Math.max(0, Math.min(100, Math.round(100 - pBloat - pThrash - pWindow - pIdle + routingBonus + qualityBonus)));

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

  const totalProcessed = totalInp + totalCache + totalOut;
  const sessionReset = evaluateSessionReset({
    totalProcessed,
    compactCount,
    settings: loadBurnCapSettings(),
  });

  const toolBuckets = { read: 0, edit: 0, cmd: 0, search: 0, mcp: 0, sub: 0 };
  for (const [tName, cnt] of toolCounts.entries()) {
    if (tName === 'read_file' || tName === 'view_file' || tName === 'view_file_outline') toolBuckets.read += cnt;
    else if (tName === 'edit_file' || tName === 'write_file' || tName === 'replace_file_content') toolBuckets.edit += cnt;
    else if (tName === 'run_command' || tName === 'manage_task') toolBuckets.cmd += cnt;
    else if (tName === 'search_web' || tName === 'grep_search' || tName === 'find_by_name') toolBuckets.search += cnt;
    else if (tName === 'call_mcp_tool') toolBuckets.mcp += cnt;
    else if (tName === 'invoke_subagent' || tName === 'swarm' || tName === 'run_workflow') toolBuckets.sub += cnt;
  }
  const toolSummary = Object.entries(toolBuckets)
    .filter(([, cnt]) => cnt > 0)
    .map(([k, cnt]) => `${k}:${cnt}`)
    .join(',');

  const triggerBreakdownRaw = [...triggerMap.values()]
    .map((t) => {
      const totalCost = (t.directCost || 0) + (t.subagentCost || 0);
      const runs = Math.max(1, t.hits || t.subagentCount || 1);
      return {
        ...t,
        totalCost,
        avgCost: totalCost / runs,
      };
    })
    .filter((t) => t.hits > 0 || t.subagentCount > 0 || t.totalCost > 0)
    .sort((a, b) => (b.totalCost - a.totalCost) || (b.subagentCount - a.subagentCount) || (b.hits - a.hits));

  const triggerSumCost = triggerBreakdownRaw.reduce((s, t) => s + t.totalCost, 0);
  const triggerBreakdown = triggerBreakdownRaw.map((t) => ({
    ...t,
    sharePct: triggerSumCost > 0 ? Math.min(100, Math.round((t.totalCost / triggerSumCost) * 100)) : 0,
  }));

  const subagentTriggers = [...subagentMeta.entries()].map(([subId, meta]) => ({
    subId,
    role: meta.role || meta.typeName || '',
    trigger: meta.trigger || { key: 'model:subagent', label: 'subagent', kind: 'model', mode: 'auto' },
  }));

  return {
    convId,
    plannerSteps,
    toolSummary,
    touchedFiles: touchedFiles.slice(0, 4),
    grandSteps,
    userTurns,
    modelSwitches,
    byModel: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    subByModel,
    subagents,
    triggerBreakdown,
    subagentTriggers,
    totalInp,
    totalCache,
    totalOut,
    totalProcessed,
    grandInp,
    grandCache,
    grandOut,
    grandTotalTokens,
    sessionReset,
    ownCost,
    subCost,
    grandCost,
    currentWindow,
    maxWindow,
    avgWindow,
    startWindow: startWindow || START_BASELINE_WINDOW,
    stepMultiplier,
    cacheHitRate,
    isCodingMode,
    editedFilesCount: editedFiles.size,
    grossLinesAdded,
    costPer1kLoc: grossLinesAdded > 0 ? Number(((grandCost / grossLinesAdded) * 1000).toFixed(2)) : null,
    unpricedModels: [...unpricedModels],
    routingMap,
    preEditSteps,
    greenChecks,
    gitCommits,
    commandsRun,
    substantialReplies,
    truncatedToolOutputs,
    largeSpikeSteps,
    errorSteps,
    hookBlocks,
    repeatedFileEdits,
    flagshipRoutineSteps,
    routingSavingsUsd,
    compactCount,
    compactSavingsUsd,
    totalSavingsUsd,
    currentTierMultiplier,
    modelTierThreshold,
    modelTierMult,
    isFlatTier,
    lastStepCost,
    counterfactualMaxCost,
    maxSpecLabel: maxSpec?.label || '',
    penalties: { pBloat, pThrash, pWindow, pIdle, routingBonus, qualityBonus },
    score,
    grade,
    timeline,
    bgTimeline,
  };
}

export function formatChatCard(stats) {
  if (!stats || stats.plannerSteps === 0) {
    return '> 💰 **Чек чата:** `$0.00` • В этом чате ещё нет ответов модели.';
  }

  const winIcon = stats.currentWindow >= RED_WINDOW ? '🔴' : stats.currentWindow >= YELLOW_WINDOW ? '🟡' : '🟢';
  const taxIcon = stats.stepMultiplier >= 7.0 ? '🔴' : stats.stepMultiplier >= 3.6 ? '🟡' : '🟢';
  const winPct = Math.round((stats.currentWindow / RED_WINDOW) * 100);
  const modeLabel = stats.isCodingMode
    ? `Coding (${stats.editedFilesCount} файл.)`
    : `Research / Q&A (${stats.substantialReplies} отв.)`;

  const lines = [];
  const redK = Math.round(RED_WINDOW / 1000);
  const yellowK = Math.round(YELLOW_WINDOW / 1000);
  lines.push(`> ### 💰 Чек чата: \`${fmtUsd(stats.grandCost)}\` (API-экв.) • КПД: **${stats.score} / 100 (${stats.grade})**`);
  lines.push(`> \`${winIcon} Окно: ${fmtTokens(stats.currentWindow)} / ${redK}K (${winPct}%)\` • \`${taxIcon} Рост цены: ${stats.stepMultiplier}x\` • \`Кэш: ${stats.cacheHitRate}%\` • \`Режим: ${modeLabel}\``);
  lines.push('>');
  lines.push('> | Модель / Агент | Шагов LLM | Свежий вход | Чтение кэша | Выход | Стоимость | Вес лимита |');
  lines.push('> | :--- | :---: | :---: | :---: | :---: | :---: | :--- |');

  for (const m of stats.byModel) {
    const sharePct = stats.grandCost > 0 ? Math.round((m.cost / stats.grandCost) * 100) : 0;
    lines.push(
      `> | **${m.label}** | ${m.steps} | \`${fmtTokens(m.inp)}\` | \`${fmtTokens(m.cache)}\` | \`${fmtTokens(m.out)}\` | **\`${fmtUsd(m.cost)}\`** | ${m.quotaLabel} (${sharePct}%) |`,
    );
  }

  if (stats.subByModel && stats.subByModel.length > 0) {
    for (const sm of stats.subByModel) {
      const subShare = stats.grandCost > 0 ? Math.round((sm.cost / stats.grandCost) * 100) : 0;
      const routeEntry = (stats.routingMap || []).find(
        (r) => r.actualModelId === sm.modelId && r.requestedModel && r.requestedModel !== 'unknown' && r.requestedModel !== sm.modelId,
      );
      const routeNote = routeEntry ? ` · *запрос \`${routeEntry.requestedModel}\`*` : '';
      lines.push(
        `> | ↳ Субагент: **${sm.label}** (\`${sm.modelId}\`${routeNote}) | ${sm.steps} | \`${fmtTokens(sm.inp)}\` | \`${fmtTokens(sm.cache)}\` | \`${fmtTokens(sm.out)}\` | **\`${fmtUsd(sm.cost)}\`** | ${sm.quotaLabel || '🟢 Дочерний'} (${subShare}%) |`,
      );
    }
  } else if (stats.subagents.length > 0) {
    const subShare = stats.grandCost > 0 ? Math.round((stats.subCost / stats.grandCost) * 100) : 0;
    const subInp = stats.subagents.reduce((s, a) => s + a.totalInp, 0);
    const subCache = stats.subagents.reduce((s, a) => s + a.totalCache, 0);
    const subOut = stats.subagents.reduce((s, a) => s + a.totalOut, 0);
    const subSteps = stats.subagents.reduce((s, a) => s + a.plannerSteps, 0);
    lines.push(
      `> | **Субагенты (${stats.subagents.length})** | ${subSteps} | \`${fmtTokens(subInp)}\` | \`${fmtTokens(subCache)}\` | \`${fmtTokens(subOut)}\` | **\`${fmtUsd(stats.subCost)}\`** | 🟢 Дочерние (${subShare}%) |`,
    );
  }

  const switchNote = stats.modelSwitches > 0 ? ` (${stats.modelSwitches} перекл.)` : '';
  lines.push(
    `> | **Итого по чату${switchNote}** | **${stats.grandSteps}** | **\`${fmtTokens(stats.grandInp)}\`** | **\`${fmtTokens(stats.grandCache)}\`** | **\`${fmtTokens(stats.grandOut)}\`** | **\`${fmtUsd(stats.grandCost)}\`** | **${fmtTokens(stats.grandTotalTokens)} ток.** |`,
  );

  if (stats.routingSavingsUsd >= 0.01 && stats.byModel.length > 1) {
    const savePct = Math.round((stats.routingSavingsUsd / stats.counterfactualMaxCost) * 100);
    lines.push('>');
    lines.push(
      `> ⚡ **Экономия переключением моделей:** **\`−${fmtUsd(stats.routingSavingsUsd)}\` (\`−${savePct}%\`)** — *на одном ${stats.maxSpecLabel} вышло бы \`${fmtUsd(stats.counterfactualMaxCost)}\` вместо \`${fmtUsd(stats.ownCost)}\`.*`,
    );
  }

  lines.push('>');
  lines.push(`> **📊 КПД чата (${stats.score}/100):**`);

  if (stats.isCodingMode) {
    const perFile = stats.grandCost / Math.max(1, stats.editedFilesCount);
    const locTag =
      stats.grossLinesAdded > 0
        ? `, строк: **+${stats.grossLinesAdded}** (\`${fmtUsd(stats.costPer1kLoc)} / 1K\` строк)`
        : '';
    const qaTag =
      stats.greenChecks > 0 || stats.gitCommits > 0
        ? `, проверок: **${stats.greenChecks}**, коммитов: **${stats.gitCommits}**`
        : '';
    lines.push(
      `> - **Полезная работа:** изменено файлов: **${stats.editedFilesCount}**${locTag}, команд: **${stats.commandsRun}**${qaTag} → **\`${fmtUsd(perFile)}\` за файл**.`,
    );
  } else {
    const perReply = stats.grandCost / Math.max(1, stats.substantialReplies || stats.userTurns || 1);
    lines.push(
      `> - **Полезный выход:** \`${fmtTokens(stats.grandOut)}\` токенов ответа (${stats.substantialReplies} развернутых отв., команд: ${stats.commandsRun}) → **\`${fmtUsd(perReply)}\` за ответ**.`,
    );
  }

  const { pBloat, pThrash, pWindow, pIdle } = stats.penalties;
  lines.push(
    `> - **Сырые логи и дампы (\`−${pBloat} б.\`):** обрезок вывода: **${stats.truncatedToolOutputs}**, резких вбросов >14K свежих токенов: **${stats.largeSpikeSteps}**.`,
  );
  lines.push(
    `> - **Холостые шаги и ошибки (\`−${pThrash + pIdle} б.\`):** ошибок инструментов: **${stats.errorSteps}** (стопов защиты: ${stats.hookBlocks}), повторных правок: **${stats.repeatedFileEdits}**.`,
  );
  lines.push(
    `> - **Рост цены окна (\`−${pWindow} б.\`):** окно \`${fmtTokens(stats.currentWindow)}\` — каждый новый шаг стоит как **${stats.stepMultiplier}x** стартового.`,
  );

  // Actionable tip
  let tip = 'Кэш работает чисто, можно продолжать в этом чате.';
  const sr = stats.sessionReset;
  const processedTok = stats.totalProcessed ?? (stats.totalInp + stats.totalCache + stats.totalOut);
  const compactNote = (stats.compactCount || 0) >= 2 ? `, сжатий: ${stats.compactCount}` : '';
  if (sr?.shouldStartNewChat) {
    if (stats.currentWindow >= RED_WINDOW) {
      tip = `Прошло ${fmtTokens(processedTok)} токенов (окно >${redK}K${compactNote}) — сохрани итог и открой **новый чат** вместо \`/compact\`, иначе модель начнёт терять детали и чаще ошибаться.`;
    } else {
      tip = `Прошло ${fmtTokens(processedTok)} токенов${compactNote ? ` (${compactNote.slice(2)})` : ''} — перед следующей задачей лучше начать **новый чат** вместо \`/compact\`, чтобы сохранить качество.`;
    }
  } else if (stats.currentWindow >= RED_WINDOW) {
    tip = `Красная зона (>${redK}K): сохрани итог и открой **новый чат** или вызови \`/compact\` — каждый шаг в 5–6 раз дороже нормы.`;
  } else if (stats.currentWindow >= YELLOW_WINDOW) {
    tip = `Жёлтая зона (>${yellowK}K): перед следующей подзадачей выгодно сделать \`/compact\`.`;
  } else if (stats.flagshipRoutineSteps >= 4) {
    tip = 'Флагман сделал 4+ шагов на большом окне — для рутинных правок переключись на Hydrogen / Flash.';
  } else if (stats.truncatedToolOutputs >= 2 || stats.largeSpikeSteps >= 1) {
    tip = 'Основная просадка КПД — чтение крупных файлов и логов без фильтра (`>14K` свежих токенов за шаг).';
  } else if (stats.currentWindow >= YELLOW_WINDOW - 15_000) {
    const left = Math.round((YELLOW_WINDOW - stats.currentWindow) / 1000);
    tip = `До жёлтого порога (${yellowK}K) осталось ~${left}K токенов — при смене темы сделай \`/compact\`.`;
  }
  lines.push(`> - **💡 Совет:** ${tip}`);
  if (stats.unpricedModels && stats.unpricedModels.length > 0) {
    lines.push(`> - **⚠️ Нетарифицированные модели (посчитаны по fallback):** \`${stats.unpricedModels.join('`, `')}\``);
  }

  return lines.join('\n');
}

export function formatTodaySummary(pricing = loadPricing()) {
  if (!fs.existsSync(BRAIN_DIR)) {
    return '> 📅 Папка `brain/` не найдена.';
  }
  const todayStr = getLocalDateStr();
  const dirs = fs.readdirSync(BRAIN_DIR, { withFileTypes: true }).filter((d) => d.isDirectory());

  const todayChats = [];
  for (const d of dirs) {
    const tf = path.join(BRAIN_DIR, d.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tf)) continue;
    const stat = fs.statSync(tf);
    if (getLocalDateStr(stat.mtime) !== todayStr) continue;

    // Count each brain dir once without recursing into subagents (they have their own brain folders)
    const single = analyzeSingleNoSubagents(d.name, tf, pricing);
    if (single && single.plannerSteps > 0) {
      todayChats.push(single);
    }
  }

  if (todayChats.length === 0) {
    return `> 📅 **Расход за сегодня (${todayStr}):** пока 0 активных чатов.`;
  }

  todayChats.sort((a, b) => b.ownCost - a.ownCost);
  const totalCost = todayChats.reduce((s, c) => s + c.ownCost, 0);
  const totalSteps = todayChats.reduce((s, c) => s + c.plannerSteps, 0);
  const totalTokens = todayChats.reduce((s, c) => s + c.totalInp + c.totalCache + c.totalOut, 0);
  const totalSavings = todayChats.reduce((s, c) => s + c.routingSavingsUsd, 0);
  const avgScore = Math.round(todayChats.reduce((s, c) => s + c.score, 0) / todayChats.length);

  const lines = [];
  lines.push(
    `> ### 📅 Сводка за сегодня (${todayStr}): \`${fmtUsd(totalCost)}\` • Средний КПД: **${avgScore}/100**`,
  );
  lines.push(
    `> Активных сессий (вкл. сабагентов): **${todayChats.length}** • Шагов LLM: **${totalSteps}** • Токенов прокачано: **\`${fmtTokens(totalTokens)}\`**` +
      (totalSavings >= 0.02 ? ` • ⚡ Сэкономлено переключением моделей: **\`${fmtUsd(totalSavings)}\`**` : ''),
  );
  lines.push('>');
  lines.push('> | Топ чатов дня (ID) | Шагов | Пик окна | Файлов | КПД | Стоимость |');
  lines.push('> | :--- | :---: | :---: | :---: | :---: | :---: |');

  for (const c of todayChats.slice(0, 6)) {
    lines.push(
      `> | \`${c.convId.slice(0, 8)}\` | ${c.plannerSteps} | \`${fmtTokens(c.maxWindow)}\` | ${c.editedFilesCount} | **${c.score} (${c.grade})** | **\`${fmtUsd(c.ownCost)}\`** |`,
    );
  }

  return lines.join('\n');
}

function analyzeSingleNoSubagents(convId, tf, pricing) {
  // Pre-seed visited with a dummy limit of 15 so subagents aren't traversed during full-day scan (they have their own brain folders)
  const visited = new Set();
  for (let i = 0; i < 16; i += 1) visited.add(`skip-${i}`);
  return analyzeConversation(convId, tf, pricing, visited);
}

// Entrypoint detection: CLI vs PreInvocation Hook
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const args = process.argv.slice(2);
  if (args.includes('--sync-pricing')) {
    const { syncPricingFromOpenRouter } = await import('../core/sync-pricing.mjs');
    const keepTiered = args.includes('--keep-tiered');
    const r = await syncPricingFromOpenRouter({ keepTiered });
    console.log(`Synced ${r.updated.length} models from OpenRouter (${r.syncedAt})`);
    if (!args.includes('--conv') && !args.includes('--today')) {
      process.exit(0);
    }
  }
  const isCliFlag = args.includes('--cli') || args.includes('--today') || args.includes('--conv') || args.includes('--json');

  if (isCliFlag) {
    const pricing = loadPricing();
    if (args.includes('--today')) {
      process.stdout.write(`${formatTodaySummary(pricing)}\n`);
      process.exit(0);
    }
    const convIdx = args.indexOf('--conv');
    const convId =
      (convIdx !== -1 && args[convIdx + 1]) ||
      process.env.ANTIGRAVITY_CONVERSATION_ID ||
      '';
    if (!convId) {
      console.error('Укажи --conv <conversationId> или --today');
      process.exit(1);
    }
    const stats = analyzeConversation(convId, '', pricing);
    if (args.includes('--json')) {
      process.stdout.write(`${JSON.stringify(stats, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatChatCard(stats)}\n`);
    }
    process.exit(0);
  }

  // Otherwise: PreInvocation Hook mode (reads JSON from stdin)
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    if (!raw) {
      process.stdout.write('{}');
      process.exit(0);
    }
    const input = JSON.parse(raw);
    const invocationNum = Number(input?.invocationNum || 0);
    if (invocationNum > 1) {
      process.stdout.write('{}');
      process.exit(0);
    }

    // Extract clean user text (strip <USER_REQUEST> wrapper if present)
    let userText = String(input?.lastUserInput || '').trim();
    const matchReq = userText.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
    if (matchReq) userText = matchReq[1].trim();
    const norm = userText.toLowerCase();

    // Match exact zero-token commands: /цена, /cena, /cost, цена, /цена сегодня, /cena сегодня
    const isTodayCmd = /^(\/)?(цена|cena|cost)\s+(сегодня|день|today)\s*[?!.]*$/i.test(norm);
    const isChatCmd = /^(\/)?(цена|cena|cost)\s*:?\s*[?!.]*$/i.test(norm);

    if (!isTodayCmd && !isChatCmd) {
      process.stdout.write('{}');
      process.exit(0);
    }

    const pricing = loadPricing();
    const convId = String(input?.conversationId || 'unknown');
    const card = isTodayCmd
      ? formatTodaySummary(pricing)
      : formatChatCard(analyzeConversation(convId, input?.transcriptPath || '', pricing));

    // Render card via errorMessage (no metadata map — avoids Antigravity ScrubInternalFields panic) and terminate BEFORE calling the LLM (0 tokens spent!)
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            errorMessage: {
              userMessage: `${card}\n\n(⚡ BurnCap — мгновенный расчёт перехватчиком: потрачено 0 токенов модели. Для живого разбора с советами напиши /цена разбери)`,
            },
          },
        ],
        terminationBehavior: 'terminate',
      }),
    );
  } catch {
    process.stdout.write('{}');
  }
}
