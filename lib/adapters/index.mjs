/**
 * Unified adapter registry for Token HUD (Invariant #4: One thick core, thin adapters).
 * Auto-detects sessions across Antigravity and Claude Code.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_BRAIN_DIR,
  extractChatTitle as extractAntigravityTitle,
  parseAntigravityTranscript,
  resolveAntigravityTranscript,
} from './antigravity.mjs';
import {
  DEFAULT_CLAUDE_DIR,
  extractClaudeCodeTitle,
  listClaudeCodeSessions,
  parseClaudeCodeTranscript,
  resolveClaudeCodeTranscript,
} from './claude-code.mjs';

export { DEFAULT_BRAIN_DIR, DEFAULT_CLAUDE_DIR };

function listAntigravitySessions(brainDir = DEFAULT_BRAIN_DIR) {
  if (!brainDir || !fs.existsSync(brainDir)) return [];
  const items = [];
  for (const d of fs.readdirSync(brainDir, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const tf = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tf)) continue;
    try {
      const st = fs.statSync(tf);
      if (st.size < 20) continue;
      items.push({
        id: d.name,
        platform: 'antigravity',
        mtimeMs: st.mtimeMs,
        size: st.size,
        transcriptPath: tf,
      });
    } catch {
      // skip
    }
  }
  return items;
}

/**
 * Lists sessions across all detected platforms, sorted newest-first.
 */
export function listAllSessions(options = {}) {
  const brainDir = options.brainDir ?? DEFAULT_BRAIN_DIR;
  const claudeDir = options.claudeDir !== undefined ? options.claudeDir : (options.brainDir ? '' : DEFAULT_CLAUDE_DIR);

  const items = [
    ...listAntigravitySessions(brainDir),
    ...listClaudeCodeSessions(claudeDir),
  ];
  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items;
}

export function extractSessionTitle(sessionMeta) {
  if (sessionMeta.platform === 'claude-code') {
    return extractClaudeCodeTitle(sessionMeta.transcriptPath, sessionMeta.id);
  }
  return extractAntigravityTitle(sessionMeta.transcriptPath, sessionMeta.id);
}

/**
 * Resolves a conversation ID to its platform and transcript path.
 */
export function resolveSession(convId, explicitPath = '', options = {}) {
  const brainDir = options.brainDir ?? DEFAULT_BRAIN_DIR;
  const claudeDir = options.claudeDir !== undefined ? options.claudeDir : (options.brainDir ? '' : DEFAULT_CLAUDE_DIR);

  if (explicitPath && fs.existsSync(explicitPath)) {
    const isClaude = explicitPath.replace(/\\/g, '/').includes('/.claude/') || options.platform === 'claude-code';
    return {
      platform: isClaude ? 'claude-code' : 'antigravity',
      convId,
      transcriptPath: explicitPath,
    };
  }

  const agPath = resolveAntigravityTranscript(convId, '', brainDir);
  if (agPath) {
    return { platform: 'antigravity', convId, transcriptPath: agPath };
  }

  const ccPath = resolveClaudeCodeTranscript(convId, '', claudeDir);
  if (ccPath) {
    return { platform: 'claude-code', convId, transcriptPath: ccPath };
  }

  return null;
}

/**
 * Parses a session from any supported platform into NormalizedSession.
 */
export function parseSession(convId, explicitPath = '', options = {}) {
  const resolved = resolveSession(convId, explicitPath, options);
  if (!resolved) return null;

  if (resolved.platform === 'claude-code') {
    return parseClaudeCodeTranscript(resolved.transcriptPath, resolved.convId);
  }
  const brainDir = options.brainDir ?? DEFAULT_BRAIN_DIR;
  return parseAntigravityTranscript(resolved.transcriptPath, resolved.convId, brainDir);
}
