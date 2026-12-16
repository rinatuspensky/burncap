import { loadPricing, getModelPricingInfo } from '../../../core/index.mjs';

export function normalizePath(p) {
  return String(p || '').replace(/^"+|"+$/g, '').replace(/\\/g, '/');
}

export function shortBasename(p) {
  const norm = normalizePath(p);
  if (!norm) return '';
  const parts = norm.split('/').filter(Boolean);
  if (parts.length >= 2) return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  return parts[parts.length - 1] || '';
}

export function shortCmd(cmd) {
  const clean = String(cmd || '').replace(/\s+/g, ' ').trim();
  if (!clean) return 'cmd';
  return clean.length > 34 ? `${clean.slice(0, 34)}…` : clean;
}

export function createEmptyWeights() {
  return { code: 0, docs: 0, terminal: 0, user: 0 };
}

export function estimateTokensFromChars(chars) {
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

export function classifyFilePath(filePath) {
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

export function safeJsonParse(str) {
  if (typeof str !== 'string') return str && typeof str === 'object' ? str : {};
  try {
    return JSON.parse(str);
  } catch {
    return {};
  }
}

export function describeCodexTool(name, args = {}) {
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

export function normalizeUsageBlock(usage) {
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

export function parseRateLimits(rateLimits) {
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

export function extractEditedFilesFromToolArgs(rawArgs) {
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

function countLines(str) {
  if (!str || typeof str !== 'string') return 0;
  return str.split(/\r?\n/).length;
}

/**
 * Extracts edited file paths and added/deleted line counts from Codex patch/edit tool arguments.
 * Ignores diff headers (`+++`, `---`, `***`).
 * @param {string|object} rawArgs
 * @param {object} [parsedArgs]
 * @returns {Array<{ filePath: string, linesAdded: number, linesDeleted: number }>}
 */
export function extractPatchEditsFromToolArgs(rawArgs, parsedArgs = {}) {
  const patchText = typeof parsedArgs?.patch === 'string'
    ? parsedArgs.patch
    : typeof parsedArgs?.input === 'string'
      ? parsedArgs.input
      : typeof rawArgs === 'string'
        ? rawArgs
        : '';

  const results = [];
  let current = null;
  const lines = patchText.split(/\r?\n/);

  for (const line of lines) {
    const headerMatch = line.match(/^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/);
    if (headerMatch) {
      const p = normalizePath(headerMatch[1].trim());
      if (p) {
        current = { filePath: p, linesAdded: 0, linesDeleted: 0 };
        results.push(current);
      }
      continue;
    }
    if (!current) continue;
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('***')) continue;
    if (line.startsWith('+')) current.linesAdded += 1;
    else if (line.startsWith('-')) current.linesDeleted += 1;
  }

  if (results.length > 0) return results;

  const fallbackPath = normalizePath(parsedArgs?.file_path || parsedArgs?.path || parsedArgs?.target_file || '');
  if (fallbackPath) {
    const added = countLines(parsedArgs?.content || parsedArgs?.new_string || parsedArgs?.replacement || '');
    const deleted = countLines(parsedArgs?.old_string || parsedArgs?.target || '');
    return [{ filePath: fallbackPath, linesAdded: added, linesDeleted: deleted }];
  }

  return [];
}

/**
 * Computes Codex efficiency score, grade, and penalty breakdown.
 */
export function computeCodexKpi({
  plannerSteps,
  largeSpikeSteps,
  errorSteps,
  repeatedFileEdits,
  currentWindow,
  yellowWindow,
  redWindow,
  editedFilesCount,
  substantialReplies,
  cacheHitRate,
  greenChecks,
  gitCommits,
}) {
  const pBloat = Math.min(20, largeSpikeSteps * 4);
  const pThrash = Math.min(20, errorSteps * 3 + repeatedFileEdits * 2);
  const pWindow = currentWindow >= redWindow ? 15 : currentWindow >= yellowWindow ? 7 : 0;
  const pIdle = editedFilesCount === 0 && substantialReplies === 0 && plannerSteps > 5 ? 10 : 0;
  const routingBonus = cacheHitRate >= 70 ? 8 : cacheHitRate >= 40 ? 4 : 0;
  const qualityBonus = Math.min(10, greenChecks * 3 + gitCommits * 2);

  const rawScore = 88 - pBloat - pThrash - pWindow - pIdle + routingBonus + qualityBonus;
  const score = plannerSteps === 0 ? 0 : Math.max(0, Math.min(100, Math.round(rawScore)));
  const grade = score >= 85 ? 'A' : score >= 70 ? 'B' : score >= 55 ? 'C' : 'D';
  return {
    score,
    grade,
    penalties: { pBloat, pThrash, pWindow, pIdle, routingBonus, qualityBonus },
  };
}
