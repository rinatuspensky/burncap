/**
 * Antigravity transcript adapter.
 * Parses ~/.gemini/antigravity/brain/<convId>/.system_generated/logs/transcript.jsonl
 * into a platform-agnostic NormalizedSession structure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

export function resolveAntigravityTranscript(convId, explicitPath = '', brainDir = DEFAULT_BRAIN_DIR) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  if (!convId || convId === 'unknown') return '';
  const candidate = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
  return fs.existsSync(candidate) ? candidate : '';
}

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

function classifyToolCall(tc) {
  const name = String(tc?.name || '');
  const args = tc?.args || {};
  if (name === 'run_command' || name === 'manage_task') return 'terminal';
  if (name === 'read_file' || name === 'edit_file' || name === 'write_file') {
    const p = normalizePath(args.Path).toLowerCase();
    if (
      p.includes('skill.md') ||
      p.includes('agents.md') ||
      p.includes('readme.md') ||
      p.includes('implementation_plan') ||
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
  return 'docs';
}

function describeToolCall(tc) {
  const name = String(tc?.name || 'tool');
  const args = tc?.args || {};
  if (name === 'read_file' || name === 'edit_file' || name === 'write_file') {
    const target = shortBasename(args.Path);
    return target ? `${name} ${target}` : name;
  }
  if (name === 'run_command') {
    return `run_command \`${shortCmd(args.CommandLine)}\``;
  }
  if (name === 'call_mcp_tool') {
    const srv = String(args.ServerName || '');
    const t = String(args.ToolName || '');
    return srv && t ? `mcp:${srv}/${t}` : 'call_mcp_tool';
  }
  if (name === 'search_web') {
    return `search_web "${shortCmd(args.query)}"`;
  }
  return name;
}

/**
 * Infers a clean workspace/project name from file paths touched in tool calls.
 * Never returns full absolute home paths.
 */
function inferProjectName(touchedPaths) {
  const counts = new Map();
  const skipSegments = new Set([
    'users', 'home', 'documents', 'desktop', 'downloads',
    '.gemini', 'antigravity', 'brain', 'config', 'plugins',
    'src', 'lib', 'app', 'tests', 'test', 'hooks', 'sidecars',
    'phpstormprojects', 'webstormprojects', 'projects', 'repos', 'workspace', 'workspaces', 'worktrees',
  ]);

  for (const raw of touchedPaths) {
    const norm = normalizePath(raw);
    if (!norm || norm.includes('/.gemini/antigravity/brain/')) continue;
    const parts = norm.split('/').filter(Boolean);
    // Drop drive letter like C:
    const clean = parts[0]?.endsWith(':') ? parts.slice(1) : parts;
    // Look for known project container folders first
    let found = '';
    for (let i = 0; i < clean.length - 1; i += 1) {
      const seg = clean[i].toLowerCase();
      if (
        seg === 'phpstormprojects' ||
        seg === 'webstormprojects' ||
        seg === 'projects' ||
        seg === 'repos' ||
        seg === 'workspaces' ||
        seg === 'worktrees' ||
        seg === 'plugins'
      ) {
        found = clean[i + 1];
        break;
      }
    }
    if (!found) {
      for (let i = 0; i < clean.length - 1; i += 1) {
        const seg = clean[i];
        if (!skipSegments.has(seg.toLowerCase()) && !seg.startsWith('.')) {
          found = seg;
          break;
        }
      }
    }
    if (found) counts.set(found, (counts.get(found) || 0) + 1);
  }

  let best = '';
  let bestCount = 0;
  for (const [name, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      best = name;
      bestCount = cnt;
    }
  }
  return best || 'General';
}

export function extractChatTitle(transcriptPath, fallbackId) {
  try {
    const fd = fs.openSync(transcriptPath, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = fs.readSync(fd, buf, 0, 4096, 0);
    fs.closeSync(fd);
    const firstLine = buf.toString('utf8', 0, bytes).split('\n')[0];
    if (!firstLine) return fallbackId.slice(0, 8);
    const obj = JSON.parse(firstLine);
    let txt = String(obj.content || '');
    const m = txt.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
    if (m) txt = m[1];
    txt = txt.replace(/\s+/g, ' ').trim();
    if (!txt) return fallbackId.slice(0, 8);
    return txt.length > 52 ? `${txt.slice(0, 52)}…` : txt;
  } catch {
    return fallbackId.slice(0, 8);
  }
}

/**
 * Parses an Antigravity transcript into a normalized session object.
 */
export function parseAntigravityTranscript(transcriptPath, convId, brainDir = DEFAULT_BRAIN_DIR) {
  const raw = fs.readFileSync(transcriptPath, 'utf8');
  const lines = raw.split('\n').filter(Boolean);

  const steps = [];
  const editedFiles = new Set();
  const fileEditCounts = new Map();
  const touchedPaths = [];
  const subagentIds = new Set();

  let userTurns = 0;
  let truncatedToolOutputs = 0;
  let errorSteps = 0;
  let hookBlocks = 0;
  let commandsRun = 0;
  let substantialReplies = 0;
  let subagentCallsPending = 0;

  let pendingToolKinds = [];
  let pendingToolLabels = [];
  let pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };

  for (const line of lines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    if (obj.type === 'USER_INPUT') {
      userTurns += 1;
      const txt = String(obj.content || '');
      const hasImg =
        txt.includes('.user_uploaded') ||
        txt.includes('image/') ||
        /\.(png|jpe?g|webp|gif)\b/i.test(txt) ||
        (Array.isArray(obj.attachments) && obj.attachments.length > 0);
      pendingWeights.user += Math.max(120, txt.length) + (hasImg ? 4000 : 0);
      continue;
    }

    if (obj.type === 'PLANNER_RESPONSE') {
      const modelId = obj.model || 'unknown';
      const inp = Number(obj.input_tokens || 0);
      const cache = Number(obj.cache_read_tokens || 0);
      const rawOut = Number(obj.output_tokens || 0);
      const explicitThink = Number(obj.thinking_tokens || 0);
      const out = rawOut + explicitThink;

      let outThink = 0;
      let outAnswer = out;
      if (explicitThink > 0) {
        outThink = explicitThink;
        outAnswer = rawOut;
      } else if (out > 0) {
        const thinkChars = typeof obj.thinking === 'string' ? obj.thinking.length : 0;
        const ansChars =
          (typeof obj.content === 'string' ? obj.content.length : 0) +
          (Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0 ? JSON.stringify(obj.tool_calls).length : 0);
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

      // Triggered tools are the ones whose output fed into THIS planner response
      const incomingTools = pendingToolLabels.slice(0, 4);

      steps.push({
        ts: obj.created_at || '',
        modelId,
        inp,
        cache,
        out,
        outAnswer,
        outThink,
        weights: { ...pendingWeights },
        incomingTools,
      });

      pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };
      pendingToolKinds = [];
      pendingToolLabels = [];

      if (typeof obj.content === 'string' && obj.content.trim().length >= 220) {
        substantialReplies += 1;
      }

      if (Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          pendingToolKinds.push(classifyToolCall(tc));
          pendingToolLabels.push(describeToolCall(tc));

          const name = tc?.name || '';
          const args = tc?.args || {};
          if (args.Path) touchedPaths.push(String(args.Path));

          if (name === 'edit_file' || name === 'write_file') {
            const p = normalizePath(args.Path);
            if (p && !p.includes('/scratch/inspect-')) {
              editedFiles.add(p);
              fileEditCounts.set(p, (fileEditCounts.get(p) || 0) + 1);
            }
          } else if (name === 'run_command') {
            commandsRun += 1;
          } else if (name === 'invoke_subagent') {
            subagentCallsPending += 1;
          } else if (name === 'send_message' && args.Recipient) {
            const rec = String(args.Recipient).replace(/^"+|"+$/g, '');
            if (UUID_RE.test(rec) && rec !== convId) subagentIds.add(rec);
            UUID_RE.lastIndex = 0;
          }
        }
      }
      continue;
    }

    if (obj.type === 'GENERIC' || obj.type === 'ERROR_MESSAGE') {
      const content = String(obj.content || '');
      const errText = String(obj.error || '');

      const kind = pendingToolKinds.length > 0 ? pendingToolKinds.shift() : 'docs';
      const weight = Math.max(80, content.length + errText.length);
      pendingWeights[kind] = (pendingWeights[kind] || 0) + weight;

      if (subagentCallsPending > 0) {
        const matches = content.match(UUID_RE) || [];
        for (const m of matches) {
          if (m !== convId && fs.existsSync(path.join(brainDir, m))) {
            subagentIds.add(m);
          }
        }
        subagentCallsPending = Math.max(0, subagentCallsPending - 1);
      }

      if (obj.status === 'ERROR' || obj.type === 'ERROR_MESSAGE') {
        errorSteps += 1;
        if (errText.toLowerCase().includes('hook') || content.toLowerCase().includes('guard')) {
          hookBlocks += 1;
        }
      }

      if (
        content.includes("The tool's output was truncated") ||
        content.includes('Partial read (lines')
      ) {
        truncatedToolOutputs += 1;
      }
    }
  }

  let repeatedFileEdits = 0;
  for (const count of fileEditCounts.values()) {
    if (count > 3) repeatedFileEdits += count - 3;
  }

  return {
    platform: 'antigravity',
    convId,
    projectName: inferProjectName(touchedPaths),
    steps,
    userTurns,
    editedFilesCount: editedFiles.size,
    repeatedFileEdits,
    commandsRun,
    substantialReplies,
    truncatedToolOutputs,
    errorSteps,
    hookBlocks,
    subagentIds: [...subagentIds],
  };
}
