/**
 * BurnCap Agent Adapter: OpenAI Codex rollout JSONL parser.
 * Combines BurnCap core pricing/efficiency engine with proven token-hud helpers:
 * - Parses ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (exact token_count + char fallback)
 * - Tracks category weights (code/docs/terminal/user), incomingTools, project name
 * - Extracts native Codex rate_limits (5h/7d) and spawn_agent subagent timelines
 * - Builds clean handoff prompts for /api/handoff
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  loadPricing,
  getModelPricingInfo,
  evaluateSessionReset,
} from '../../../core/index.mjs';

const YELLOW_WINDOW = 70_000;
const RED_WINDOW = 110_000;
const START_BASELINE_WINDOW = 22_000;

const VERIFY_CMD_RE = /\b(npm\s+(test|run\s+(test|lint|typecheck|check|build|smoke))|npx\s+(vitest|jest|tsc|eslint)|node\s+--test|node\s+--check|vitest|jest|pytest|cargo\s+test|go\s+test|tsc\b)/i;
const COMMIT_CMD_RE = /\bgit\s+commit\b/i;

function normalizePath(p) {
  return String(p || '').replace(/^"+|"+$/g, '').replace(/\\/g, '/');
}

function shortBasename(p) {
  const norm = normalizePath(p);
  if (!norm) return '';
  const parts = norm.split('/').filter(Boolean);
  if (parts.length >= 2) return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  return parts[parts.length - 1] || '';
}

function shortCmd(cmd) {
  const clean = String(cmd || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'cmd';
  return clean.length > 34 ? `${clean.slice(0, 34)}…` : clean;
}

function createEmptyWeights() {
  return { code: 0, docs: 0, terminal: 0, user: 0 };
}

function estimateTokensFromChars(chars) {
  const n = Number(chars || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(1, Math.round(n / 4));
}

/**
 * Sanitizes a session ID so it satisfies server.mjs SAFE_CONV_ID_RE (/^[a-zA-Z0-9_-]{4,128}$/).
 * @param {string} raw
 * @param {string} [fallbackPrefix]
 */
export function sanitizeCodexSessionId(raw, fallbackPrefix = 'codex') {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  if (cleaned.length >= 4) return cleaned;
  return `${fallbackPrefix}_${cleaned || 'session'}`.slice(0, 120);
}

/**
 * Infers a clean workspace/project name from a cwd without leaking full home paths.
 * @param {string} rawPath
 * @param {string} [fallback]
 */
export function inferProjectFromPath(rawPath, fallback = 'General') {
  const norm = normalizePath(rawPath);
  if (!norm) return fallback;
  const parts = norm.split('/').filter(Boolean);
  if (parts.length === 0) return fallback;
  const skip = new Set([
    'users', 'home', 'documents', 'desktop', 'downloads',
    'projects', 'repos', 'workspace', 'workspaces', 'worktrees',
    'phpstormprojects', 'webstormprojects', 'src', 'lib', 'app',
  ]);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const seg = parts[i];
    if (seg.endsWith(':')) continue;
    if (!skip.has(seg.toLowerCase())) return seg;
  }
  return parts[parts.length - 1] || fallback;
}

function classifyFilePath(filePath) {
  const p = normalizePath(filePath).toLowerCase();
  if (
    p.includes('agents.md') ||
    p.includes('claude.md') ||
    p.includes('readme.md') ||
    p.includes('skill.md') ||
    p.includes('/docs/') ||
    p.endsWith('.md')
  ) {
    return 'docs';
  }
  return 'code';
}

function safeJsonParse(str) {
  if (typeof str !== 'string') return str && typeof str === 'object' ? str : {};
  try {
    return JSON.parse(str);
  } catch {
    return {};
  }
}

function describeCodexTool(name, args = {}) {
  const n = String(name || 'tool');
  const lower = n.toLowerCase();
  if (lower === 'shell' || lower === 'exec_command' || lower === 'local_shell' || lower === 'bash') {
    const cmd = Array.isArray(args.command) ? args.command.join(' ') : (args.command || args.cmd || '');
    return `shell \`${shortCmd(cmd)}\``;
  }
  const target = shortBasename(args.file_path || args.path || args.target_file || '');
  return target ? `${n} ${target}` : n;
}

/**
 * Resolves Codex model pricing from core/model-pricing.json with Codex-aware fallback.
 * @param {string} modelId
 * @param {object | null} pricing
 */
export function resolveCodexModelSpec(modelId, pricing = loadPricing()) {
  const raw = String(modelId || '').trim() || 'gpt-5.3-codex';
  const low = raw.toLowerCase();
  const info = getModelPricingInfo(raw);
  const models = pricing?.models || {};

  let spec = models[low];
  if (!spec) {
    for (const [k, v] of Object.entries(models)) {
      const kl = k.toLowerCase();
      if (kl === low || low.startsWith(kl) || kl.startsWith(low)) {
        spec = v;
        break;
      }
    }
  }

  if (!spec) {
    if (low.includes('codex')) {
      spec = models['gpt-5.3-codex'] || models['gpt-5'];
    } else if (low.includes('gpt-5')) {
      spec = models['gpt-5'] || models['gpt-5.3-codex'];
    } else if (low.includes('gpt-4.1') || low.includes('o3') || low.includes('o4')) {
      spec = models['gpt-4.1'] || models['gpt-5'];
    }
  }

  const resolved = spec || info?.spec || pricing?.defaultModel || {
    label: raw,
    tier: 'pro',
    input: 1.75,
    cacheRead: 0.175,
    output: 14,
    tieredThreshold: 272000,
    tieredMultiplier: 2,
    quotaWeight: 1.6,
    quotaLabel: '🟠 Высокий',
  };

  return {
    ...resolved,
    label: spec?.label || raw,
    rawModelId: raw,
    isFallback: !spec,
  };
}

function normalizeUsageBlock(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const totalInput = Math.max(0, Number(usage.input_tokens ?? usage.prompt_tokens ?? 0) || 0);
  const cached = Math.max(0, Number(usage.cached_input_tokens ?? usage.cache_read_input_tokens ?? 0) || 0);
  const freshInput = Math.max(0, totalInput - cached);
  const output = Math.max(0, Number(usage.output_tokens ?? usage.completion_tokens ?? 0) || 0);
  const reasoning = Math.max(0, Number(usage.reasoning_output_tokens ?? 0) || 0);
  const reportedTotal = Math.max(0, Number(usage.total_tokens ?? 0) || 0);

  const effectiveOutput =
    reasoning > 0 && reportedTotal >= totalInput + output + reasoning
      ? output + reasoning
      : output;

  return {
    totalInput,
    freshInput,
    cached,
    output: effectiveOutput,
    reasoning,
    total: reportedTotal || totalInput + effectiveOutput,
  };
}

function parseRateLimits(rateLimits) {
  if (!rateLimits || typeof rateLimits !== 'object') return null;
  const out = {};
  if (rateLimits.primary && typeof rateLimits.primary === 'object') {
    out.window5h = {
      usedPct: Number(rateLimits.primary.used_percent ?? 0) || 0,
      windowMinutes: Number(rateLimits.primary.window_minutes ?? 300) || 300,
      resetsAt: rateLimits.primary.resets_at ? Number(rateLimits.primary.resets_at) * 1000 : null,
    };
  }
  if (rateLimits.secondary && typeof rateLimits.secondary === 'object') {
    out.window7d = {
      usedPct: Number(rateLimits.secondary.used_percent ?? 0) || 0,
      windowMinutes: Number(rateLimits.secondary.window_minutes ?? 10080) || 10080,
      resetsAt: rateLimits.secondary.resets_at ? Number(rateLimits.secondary.resets_at) * 1000 : null,
    };
  }
  if (!out.window5h && typeof rateLimits.used_percent === 'number') {
    out.window5h = {
      usedPct: Number(rateLimits.used_percent) || 0,
      windowMinutes: Number(rateLimits.window_minutes ?? 300) || 300,
      resetsAt: rateLimits.resets_at ? Number(rateLimits.resets_at) * 1000 : null,
    };
  }
  return Object.keys(out).length > 0 ? out : null;
}

function extractEditedFilesFromToolArgs(rawArgs) {
  const files = [];
  const text = typeof rawArgs === 'string' ? rawArgs : JSON.stringify(rawArgs || '');
  const patchRe = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/gm;
  let m;
  while ((m = patchRe.exec(text)) !== null) {
    const p = normalizePath(m[1].trim());
    if (p) files.push(p);
  }
  return files;
}

/**
 * Extracts a short readable title from a Codex rollout JSONL file.
 * @param {string} filePath
 * @param {string} fallbackId
 */
export function extractCodexSessionTitle(filePath, fallbackId = '') {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (let i = 0; i < Math.min(lines.length, 80); i++) {
      const line = lines[i].trim();
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj?.type === 'event_msg' && obj?.payload?.type === 'user_message') {
        const msg = String(obj.payload.message || obj.payload.text || '').trim();
        if (msg) return msg.replace(/\s+/g, ' ').slice(0, 72);
      }
      if (obj?.type === 'response_item' && obj?.payload?.role === 'user') {
        const content = obj.payload.content;
        const text = Array.isArray(content)
          ? content.map((c) => c?.text || c?.input_text || '').join(' ').trim()
          : String(content || '').trim();
        if (text && !text.startsWith('<environment_context>')) {
          return text.replace(/\s+/g, ' ').slice(0, 72);
        }
      }
    }
  } catch {
    // ignore read errors
  }
  return fallbackId ? `Codex ${fallbackId.slice(0, 8)}` : 'Codex session';
}

/**
 * Builds a clean handoff prompt from a Codex rollout JSONL file so the user can continue
 * in a fresh Codex chat without carrying bloated context.
 * @param {string} sessionId
 * @param {string} rolloutPath
 * @param {{ title?: string, lang?: string }} [opts]
 */
export function buildCodexHandoffPrompt(sessionId, rolloutPath, opts = {}) {
  const isEn = String(opts.lang || 'ru').toLowerCase() === 'en';
  const title = opts.title || extractCodexSessionTitle(rolloutPath, sessionId);
  const requests = [];
  const editedFiles = new Set();
  let cwd = '';
  let lastReply = '';

  if (rolloutPath && fs.existsSync(rolloutPath)) {
    const raw = fs.readFileSync(rolloutPath, 'utf8');
    for (const rawLine of raw.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const payload = obj?.payload || {};
      if ((obj.type === 'session_meta' || obj.type === 'turn_context') && payload.cwd) {
        cwd = String(payload.cwd);
      }
      if (obj.type === 'event_msg' && payload.type === 'user_message' && payload.message) {
        const clean = String(payload.message).replace(/\s+/g, ' ').trim();
        if (clean) requests.push(clean.slice(0, 240));
      } else if (obj.type === 'event_msg' && payload.type === 'agent_message' && payload.message) {
        const clean = String(payload.message).trim();
        if (clean) lastReply = clean.slice(0, 600);
      } else if (obj.type === 'response_item') {
        if (payload.type === 'message' && payload.role === 'user') {
          const txt = Array.isArray(payload.content)
            ? payload.content.map((c) => c?.text || c?.input_text || '').join(' ').trim()
            : String(payload.content || '').trim();
          if (txt && !txt.startsWith('<environment_context>')) {
            requests.push(txt.replace(/\s+/g, ' ').slice(0, 240));
          }
        } else if (payload.type === 'message' && payload.role === 'assistant') {
          const txt = Array.isArray(payload.content)
            ? payload.content.map((c) => c?.text || c?.output_text || '').join(' ').trim()
            : String(payload.content || '').trim();
          if (txt) lastReply = txt.slice(0, 600);
        } else if (payload.type === 'function_call' || payload.type === 'custom_tool_call') {
          const files = extractEditedFilesFromToolArgs(payload.arguments ?? payload.input ?? '');
          for (const f of files) editedFiles.add(f);
        }
      }
    }
  }

  const project = inferProjectFromPath(cwd, '');
  const recentReqs = requests.slice(-4);
  const filesList = [...editedFiles].slice(0, 12);

  const lines = isEn
    ? [
        `Continue work from previous Codex session (${sessionId.slice(0, 8)}): "${title}".`,
        project ? `Project: ${project}` : '',
        recentReqs.length ? `\nRecent user goals:\n${recentReqs.map((r) => `- ${r}`).join('\n')}` : '',
        filesList.length ? `\nTouched files:\n${filesList.map((f) => `- ${f}`).join('\n')}` : '',
        lastReply ? `\nLast assistant summary:\n${lastReply}` : '',
        '\nDo not re-read the whole repo. Pick up from the current state and verify changes.',
      ]
    : [
        `Продолжаем задачу из прошлой сессии Codex (${sessionId.slice(0, 8)}): «${title}».`,
        project ? `Проект: ${project}` : '',
        recentReqs.length ? `\nПоследние запросы:\n${recentReqs.map((r) => `- ${r}`).join('\n')}` : '',
        filesList.length ? `\nЗатронутые файлы:\n${filesList.map((f) => `- ${f}`).join('\n')}` : '',
        lastReply ? `\nНа чём остановились:\n${lastReply}` : '',
        '\nНе перечитывай весь репозиторий заново — подхвати с текущего состояния и проверь результат.',
      ];

  return {
    agent: 'codex',
    convId: sessionId,
    title,
    project,
    editedFiles: filesList,
    transcriptPath: normalizePath(rolloutPath),
    prompt: lines.filter(Boolean).join('\n'),
  };
}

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

        // Track Codex multi-agent subagent spawns
        if (lower === 'spawn_agent' || lower.endsWith('.spawn_agent') || lower === 'agents.spawn') {
          const subRole = String(parsedArgs.role || parsedArgs.agent_type || parsedArgs.name || 'subagent');
          const subModel = String(parsedArgs.model || currentModel);
          const subTask = String(parsedArgs.message || parsedArgs.prompt || parsedArgs.task || '').replace(/\s+/g, ' ').slice(0, 120);
          const subId = String(payload.call_id || `sub_${subagents.length + 1}`);
          subagents.push({
            id: subId,
            typeName: 'spawn_agent',
            role: subRole,
            model: subModel,
            task: subTask,
            steps: 1,
            cost: 0,
          });
          bgTimeline.push({
            id: subId,
            ts,
            typeName: 'spawn_agent',
            role: subRole,
            model: subModel,
            task: subTask,
            cost: 0,
            trigger: { key: 'model:subagent', label: subRole, kind: 'model', mode: 'auto' },
          });
        }

        if (lower.includes('patch') || lower.includes('edit') || lower.includes('write')) {
          const files = extractEditedFilesFromToolArgs(argsStr);
          for (const f of files) {
            editedFiles.add(f);
            fileEditCounts.set(f, (fileEditCounts.get(f) || 0) + 1);
            if (!touchedFiles.includes(f)) touchedFiles.push(f);
            const bucket = classifyFilePath(f);
            pendingWeights[bucket] += Math.min(argsStr.length, 4000);
          }
          if (files.length === 0) {
            editedFiles.add(`edit_${editedFiles.size + 1}`);
            pendingWeights.code += Math.min(argsStr.length, 2000);
          }
        }
        if (lower === 'shell' || lower === 'exec_command' || lower === 'local_shell' || lower === 'bash' || lower.includes('command')) {
          commandsRun += 1;
          pendingWeights.terminal += 200;
          if (VERIFY_CMD_RE.test(argsStr)) greenChecks += 1;
          if (COMMIT_CMD_RE.test(argsStr)) gitCommits += 1;
        }
      } else if (payload.type === 'function_call_output' || payload.type === 'custom_tool_call_output') {
        const outText = String(payload.output || '');
        pendingWeights.terminal += Math.min(outText.length, 6000);
        if (/exit code:\s*[1-9]|command failed|error:/i.test(outText)) {
          errorSteps += 1;
        }
      }
      continue;
    }

    if (type === 'event_msg' && payload.type === 'token_count') {
      const info = payload.info || {};
      if (Number(info.model_context_window) > 0) {
        modelContextWindow = Number(info.model_context_window);
      }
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
  const cacheHitRate =
    totalInp + totalCache > 0 ? Math.round((totalCache / (totalInp + totalCache)) * 100) : 0;

  const activeSpec = resolveCodexModelSpec(currentModel, pricing);
  const cacheSavingsUsd = Math.max(
    0,
    (totalCache * Math.max(0, Number(activeSpec.input || 0) - Number(activeSpec.cacheRead || 0))) / 1_000_000,
  );

  const repeatedFileEdits = [...fileEditCounts.values()].reduce((acc, c) => acc + Math.max(0, c - 3), 0);
  const pBloat = Math.min(20, largeSpikeSteps * 4);
  const pThrash = Math.min(20, errorSteps * 3 + repeatedFileEdits * 2);
  const pWindow = currentWindow >= RED_WINDOW ? 15 : currentWindow >= YELLOW_WINDOW ? 7 : 0;
  const pIdle = editedFiles.size === 0 && substantialReplies === 0 && plannerSteps > 5 ? 10 : 0;
  const routingBonus = cacheHitRate >= 70 ? 8 : cacheHitRate >= 40 ? 4 : 0;
  const qualityBonus = Math.min(10, greenChecks * 3 + gitCommits * 2);

  const rawScore = 88 - pBloat - pThrash - pWindow - pIdle + routingBonus + qualityBonus;
  const score = plannerSteps === 0 ? 0 : Math.max(0, Math.min(100, Math.round(rawScore)));
  const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'D';

  const modelTierThreshold = Number(activeSpec.tieredThreshold || pricing?.tieredThreshold || 272_000);
  const modelTierMult = Number(activeSpec.tieredMultiplier || 1);
  const isFlatTier = modelTierMult <= 1;

  const sessionReset = evaluateSessionReset({
    totalProcessed,
    compactCount,
    settings: {},
  });

  const isCodingMode = editedFiles.size > 0 || commandsRun > 0;

  return {
    agent: 'codex',
    convId: sessionId,
    cwd,
    project: inferProjectFromPath(cwd, 'General'),
    plannerSteps,
    toolSummary: [],
    touchedFiles: touchedFiles.slice(0, 4),
    grandSteps: plannerSteps,
    userTurns,
    modelSwitches,
    byModel: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    subByModel: [],
    subagents,
    triggerBreakdown: [],
    subagentTriggers: [],
    totalInp,
    totalCache,
    totalOut,
    totalProcessed,
    grandInp: totalInp,
    grandCache: totalCache,
    grandOut: totalOut,
    grandTotalTokens: totalProcessed,
    sessionReset,
    ownCost,
    subCost: 0,
    grandCost: ownCost,
    currentWindow,
    maxWindow,
    avgWindow,
    modelContextWindow,
    startWindow: baseWin,
    stepMultiplier,
    cacheHitRate,
    isCodingMode,
    editedFilesCount: editedFiles.size,
    grossLinesAdded: 0,
    costPer1kLoc: null,
    unpricedModels: [...unpricedModels],
    routingMap: {},
    preEditSteps: 0,
    greenChecks,
    gitCommits,
    commandsRun,
    substantialReplies,
    truncatedToolOutputs: 0,
    largeSpikeSteps,
    errorSteps,
    hookBlocks: 0,
    repeatedFileEdits,
    flagshipRoutineSteps: 0,
    routingSavingsUsd: 0,
    compactCount,
    compactSavingsUsd: 0,
    cacheSavingsUsd,
    totalSavingsUsd: cacheSavingsUsd,
    currentTierMultiplier,
    modelTierThreshold,
    modelTierMult,
    isFlatTier,
    lastStepCost,
    counterfactualMaxCost: ownCost + cacheSavingsUsd,
    maxSpecLabel: activeSpec.label,
    penalties: { pBloat, pThrash, pWindow, pIdle, routingBonus, qualityBonus },
    score,
    grade,
    timeline,
    bgTimeline,
    codexRateLimits: latestRateLimits,
  };
}
