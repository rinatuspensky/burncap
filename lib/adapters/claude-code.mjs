/**
 * Claude Code transcript adapter.
 * Parses ~/.claude/projects/<encoded-project>/<sessionId>.jsonl
 * into the platform-agnostic NormalizedSession structure.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_CLAUDE_DIR = path.join(os.homedir(), '.claude', 'projects');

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

function classifyClaudeTool(name, input = {}) {
  const n = String(name || '').toLowerCase();
  if (n === 'bash' || n === 'bashoutput' || n === 'killshell') return 'terminal';
  if (n === 'read' || n === 'edit' || n === 'write' || n === 'multiedit' || n === 'notebookedit') {
    const p = normalizePath(input.file_path || input.path || '').toLowerCase();
    if (
      p.includes('claude.md') ||
      p.includes('agents.md') ||
      p.includes('readme.md') ||
      p.includes('skill.md') ||
      p.includes('/docs/') ||
      p.endsWith('.md')
    ) {
      return 'docs';
    }
    return 'code';
  }
  if (n === 'grep' || n === 'glob' || n === 'ls') return 'code';
  return 'docs';
}

function describeClaudeTool(name, input = {}) {
  const n = String(name || 'tool');
  const lower = n.toLowerCase();
  if (lower === 'read' || lower === 'edit' || lower === 'write' || lower === 'multiedit') {
    const target = shortBasename(input.file_path || input.path);
    return target ? `${n} ${target}` : n;
  }
  if (lower === 'bash') {
    return `Bash \`${shortCmd(input.command)}\``;
  }
  if (lower === 'grep' || lower === 'glob') {
    return `${n} "${shortCmd(input.pattern)}"`;
  }
  return n;
}

function inferProjectFromDirName(transcriptPath, cwd = '') {
  if (cwd) {
    const parts = normalizePath(cwd).split('/').filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1];
  }
  const parent = path.basename(path.dirname(transcriptPath));
  if (!parent || parent === 'projects') return 'General';
  // Claude encodes /Users/dev/repos/my-app as -Users-dev-repos-my-app
  const clean = parent.replace(/^-+/, '');
  const segs = clean.split('-').filter(Boolean);
  return segs.length > 0 ? segs[segs.length - 1] : parent;
}

export function listClaudeCodeSessions(claudeDir = DEFAULT_CLAUDE_DIR) {
  if (!claudeDir || !fs.existsSync(claudeDir)) return [];
  const items = [];
  let projectDirs = [];
  try {
    projectDirs = fs.readdirSync(claudeDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return [];
  }

  for (const pd of projectDirs) {
    const dirPath = path.join(claudeDir, pd.name);
    let entries = [];
    try {
      entries = fs.readdirSync(dirPath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith('.jsonl')) continue;
      if (ent.name.startsWith('agent-')) continue; // skip subagent side files in top-level list
      const fullPath = path.join(dirPath, ent.name);
      try {
        const st = fs.statSync(fullPath);
        if (st.size < 20) continue;
        const id = ent.name.slice(0, -'.jsonl'.length);
        items.push({
          id,
          platform: 'claude-code',
          mtimeMs: st.mtimeMs,
          size: st.size,
          transcriptPath: fullPath,
        });
      } catch {
        // skip
      }
    }
  }
  return items;
}

export function resolveClaudeCodeTranscript(convId, explicitPath = '', claudeDir = DEFAULT_CLAUDE_DIR) {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  if (!convId || convId === 'unknown' || !claudeDir || !fs.existsSync(claudeDir)) return '';
  const targetFile = convId.endsWith('.jsonl') ? convId : `${convId}.jsonl`;
  try {
    for (const pd of fs.readdirSync(claudeDir, { withFileTypes: true })) {
      if (!pd.isDirectory()) continue;
      const candidate = path.join(claudeDir, pd.name, targetFile);
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {
    // skip
  }
  return '';
}

export function extractClaudeCodeTitle(transcriptPath, fallbackId) {
  try {
    const raw = fs.readFileSync(transcriptPath, 'utf8');
    const lines = raw.split('\n').slice(0, 25);
    for (const line of lines) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj.type !== 'user') continue;
      const content = obj.message?.content;
      let txt = '';
      if (typeof content === 'string') {
        txt = content;
      } else if (Array.isArray(content)) {
        const textBlock = content.find((b) => b?.type === 'text' && typeof b.text === 'string');
        if (textBlock) txt = textBlock.text;
      }
      txt = txt.replace(/\s+/g, ' ').trim();
      if (txt) return txt.length > 52 ? `${txt.slice(0, 52)}…` : txt;
    }
  } catch {
    // fallback
  }
  return fallbackId.slice(0, 8);
}

/**
 * Parses a Claude Code JSONL transcript into a NormalizedSession.
 */
export function parseClaudeCodeTranscript(transcriptPath, convId) {
  const raw = fs.readFileSync(transcriptPath, 'utf8');
  const lines = raw.split('\n').filter(Boolean);

  const steps = [];
  const editedFiles = new Set();
  const fileEditCounts = new Map();
  let detectedCwd = '';

  let userTurns = 0;
  let truncatedToolOutputs = 0;
  let errorSteps = 0;
  const hookBlocks = 0;
  let commandsRun = 0;
  let substantialReplies = 0;

  let pendingToolKinds = new Map();
  let pendingToolLabels = [];
  let pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };

  for (const line of lines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    if (!detectedCwd && typeof obj.cwd === 'string' && obj.cwd.trim()) {
      detectedCwd = obj.cwd.trim();
    }

    if (obj.type === 'user') {
      const content = obj.message?.content;
      if (typeof content === 'string') {
        userTurns += 1;
        pendingWeights.user += Math.max(120, content.length);
      } else if (Array.isArray(content)) {
        let hasUserText = false;
        for (const block of content) {
          if (block?.type === 'text' && typeof block.text === 'string') {
            hasUserText = true;
            pendingWeights.user += Math.max(120, block.text.length);
          } else if (block?.type === 'image') {
            hasUserText = true;
            pendingWeights.user += 4000;
          } else if (block?.type === 'tool_result') {
            const kind = pendingToolKinds.get(block.tool_use_id) || 'docs';
            const textStr = typeof block.content === 'string'
              ? block.content
              : JSON.stringify(block.content || '');
            pendingWeights[kind] = (pendingWeights[kind] || 0) + Math.max(80, textStr.length);
            if (block.is_error) errorSteps += 1;
            if (textStr.includes('truncated') || textStr.length > 40_000) {
              truncatedToolOutputs += 1;
            }
          }
        }
        if (hasUserText) userTurns += 1;
      }
      continue;
    }

    if (obj.type === 'assistant' && obj.message) {
      const msg = obj.message;
      const usage = msg.usage || {};
      const inp = Number(usage.input_tokens || 0) + Number(usage.cache_creation_input_tokens || 0);
      const cache = Number(usage.cache_read_input_tokens || 0);
      const out = Number(usage.output_tokens || 0);
      const modelId = msg.model || 'unknown';

      const blocks = Array.isArray(msg.content) ? msg.content : [];
      let textChars = 0;
      let thinkChars = 0;
      let toolChars = 0;
      const newToolKinds = new Map();
      const newToolLabels = [];

      for (const b of blocks) {
        if (b?.type === 'text' && typeof b.text === 'string') {
          textChars += b.text.length;
        } else if (b?.type === 'thinking' && typeof b.thinking === 'string') {
          thinkChars += b.thinking.length;
        } else if (b?.type === 'tool_use') {
          const tName = b.name || '';
          const tInput = b.input || {};
          toolChars += JSON.stringify(tInput).length;
          newToolKinds.set(b.id, classifyClaudeTool(tName, tInput));
          newToolLabels.push(describeClaudeTool(tName, tInput));

          const lower = tName.toLowerCase();
          if (lower === 'edit' || lower === 'write' || lower === 'multiedit') {
            const fp = normalizePath(tInput.file_path || tInput.path);
            if (fp) {
              editedFiles.add(fp);
              fileEditCounts.set(fp, (fileEditCounts.get(fp) || 0) + 1);
            }
          } else if (lower === 'bash') {
            commandsRun += 1;
          }
        }
      }

      if (textChars >= 220) substantialReplies += 1;

      if (inp > 0 || cache > 0 || out > 0) {
        let outThink = 0;
        let outAnswer = out;
        if (thinkChars > 0 && out > 0) {
          const estThink = Math.round(thinkChars / 3.2);
          const estAns = Math.round((textChars + toolChars) / 3.2);
          if (estAns + estThink > 0) {
            outThink = Math.min(out, Math.round(out * (estThink / (estAns + estThink))));
            outAnswer = Math.max(0, out - outThink);
          }
        }

        steps.push({
          ts: obj.timestamp || '',
          modelId,
          inp,
          cache,
          out,
          outAnswer,
          outThink,
          weights: { ...pendingWeights },
          incomingTools: pendingToolLabels.slice(0, 4),
        });

        pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };
      }

      pendingToolKinds = newToolKinds;
      pendingToolLabels = newToolLabels;
    }
  }

  let repeatedFileEdits = 0;
  for (const count of fileEditCounts.values()) {
    if (count > 3) repeatedFileEdits += count - 3;
  }

  return {
    platform: 'claude-code',
    convId,
    projectName: inferProjectFromDirName(transcriptPath, detectedCwd),
    steps,
    userTurns,
    editedFilesCount: editedFiles.size,
    repeatedFileEdits,
    commandsRun,
    substantialReplies,
    truncatedToolOutputs,
    errorSteps,
    hookBlocks,
    subagentIds: [],
  };
}
