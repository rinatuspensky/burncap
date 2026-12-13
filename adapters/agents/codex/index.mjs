/**
 * BurnCap Agent Adapter: OpenAI Codex (Desktop App & CLI)
 * Discovers sessions in ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl and exposes
 * the standard BurnCap AgentAdapter contract.
 */
import fs from 'node:fs';
import path from 'node:path';
import { getOsAdapter } from '../../os/index.mjs';
import {
  analyzeCodexSession,
  extractCodexSessionTitle,
  buildCodexHandoffPrompt,
} from './parser.mjs';

const ROLLOUT_FILE_RE = /^rollout-.*\.jsonl$/i;

/**
 * Recursively collects rollout JSONL files under sessionsRoot (depth <= 4: YYYY/MM/DD/file.jsonl).
 * @param {string} dir
 * @param {number} depth
 * @param {Array<{ id: string, filePath: string, mtimeMs: number, size: number }>} out
 */
function walkRolloutFiles(dir, depth, out) {
  if (depth > 4) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkRolloutFiles(full, depth + 1, out);
    } else if (entry.isFile() && ROLLOUT_FILE_RE.test(entry.name)) {
      try {
        const st = fs.statSync(full);
        const id = entry.name.replace(/\.jsonl$/i, '');
        out.push({ id, filePath: full, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // skip vanished files
      }
    }
  }
}

/**
 * Creates a Codex Agent Adapter instance.
 * @param {{ osAdapter?: ReturnType<typeof getOsAdapter>, codexHome?: string }} [opts]
 */
export function createCodexAdapter(opts = {}) {
  const osAdapter = opts.osAdapter || getOsAdapter();
  const codexHome = opts.codexHome ? path.resolve(opts.codexHome) : osAdapter.getCodexHome();
  const sessionsRoot = path.join(codexHome, 'sessions');

  function listAllSessions() {
    if (!fs.existsSync(sessionsRoot)) return [];
    const found = [];
    walkRolloutFiles(sessionsRoot, 0, found);
    found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return found;
  }

  function findSessionFile(sessionId) {
    if (!sessionId) return null;
    const all = listAllSessions();
    return (
      all.find((s) => s.id === sessionId) ||
      all.find((s) => s.id.endsWith(sessionId) || s.id.includes(sessionId)) ||
      null
    );
  }

  return {
    id: 'codex',
    label: 'OpenAI Codex',
    osAdapter,

    getHomeDir() {
      return codexHome;
    },

    getSessionsRoot() {
      return sessionsRoot;
    },

    getSkillsDir() {
      return path.join(codexHome, 'skills');
    },

    getRulesPath() {
      return path.join(codexHome, 'AGENTS.md');
    },

    isInstalled() {
      return fs.existsSync(codexHome) || fs.existsSync(sessionsRoot);
    },

    listRecentSessions({ sinceMs = 0, limit = 200 } = {}) {
      const all = listAllSessions();
      const filtered = sinceMs > 0 ? all.filter((s) => s.mtimeMs >= sinceMs) : all;
      return limit > 0 ? filtered.slice(0, limit) : filtered;
    },

    getLatestSessionId() {
      const all = listAllSessions();
      return all.length > 0 ? all[0].id : null;
    },

    resolveSessionFile(sessionId) {
      return findSessionFile(sessionId)?.filePath || null;
    },

    getSessionTitle(sessionId, explicitPath = '') {
      const filePath = explicitPath || this.resolveSessionFile(sessionId);
      if (!filePath) return sessionId ? `Codex ${sessionId.slice(0, 8)}` : 'Codex';
      return extractCodexSessionTitle(filePath, sessionId);
    },

    analyzeSession(sessionId, pricing, explicitPath = '') {
      const filePath = explicitPath || this.resolveSessionFile(sessionId);
      if (!filePath) return null;
      return analyzeCodexSession(sessionId, filePath, pricing);
    },

    buildHandoff(sessionId, opts = {}) {
      const filePath = opts.explicitPath || this.resolveSessionFile(sessionId);
      if (!filePath) return null;
      return buildCodexHandoffPrompt(sessionId, filePath, opts);
    },
  };
}
