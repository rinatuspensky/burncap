/**
 * BurnCap Agent Adapter Registry.
 * Provides unified lookup and auto-detection across supported AI coding agents (Antigravity, Codex).
 */
import { getOsAdapter } from '../os/index.mjs';
import { createAntigravityAdapter } from './antigravity/index.mjs';
import { createCodexAdapter } from './codex/index.mjs';

export { createAntigravityAdapter, createCodexAdapter };

export const SUPPORTED_AGENTS = ['antigravity', 'codex'];

/**
 * Normalizes agent identifier.
 * @param {string} [name]
 * @returns {'antigravity' | 'codex' | 'auto'}
 */
export function normalizeAgentId(name) {
  const s = String(name || 'auto').trim().toLowerCase();
  if (s === 'codex' || s === 'openai-codex' || s === 'openai') return 'codex';
  if (s === 'antigravity' || s === 'agy' || s === 'gemini') return 'antigravity';
  return 'auto';
}

/**
 * Instantiates a specific agent adapter.
 * @param {'antigravity' | 'codex'} agentId
 * @param {{ osAdapter?: ReturnType<typeof getOsAdapter>, codexHome?: string, antigravityHome?: string }} [opts]
 */
export function createAgentAdapter(agentId, opts = {}) {
  const osAdapter = opts.osAdapter || getOsAdapter();
  const normalized = normalizeAgentId(agentId);
  if (normalized === 'codex') {
    return createCodexAdapter({ osAdapter, codexHome: opts.codexHome });
  }
  return createAntigravityAdapter({ osAdapter, antigravityHome: opts.antigravityHome });
}

/**
 * Returns all installed agent adapters detected on the current machine.
 * @param {{ osAdapter?: ReturnType<typeof getOsAdapter>, codexHome?: string, antigravityHome?: string }} [opts]
 */
export function detectAvailableAgents(opts = {}) {
  const osAdapter = opts.osAdapter || getOsAdapter();
  const candidates = [
    createCodexAdapter({ osAdapter, codexHome: opts.codexHome }),
    createAntigravityAdapter({ osAdapter, antigravityHome: opts.antigravityHome }),
  ];
  return candidates.filter((a) => a.isInstalled());
}

/**
 * Resolves the requested agent ('antigravity' | 'codex' | 'auto').
 * In 'auto' mode prefers whichever agent has the most recently active session, falling back to fallbackAgent.
 * @param {string} [requested]
 * @param {{ osAdapter?: ReturnType<typeof getOsAdapter>, fallbackAgent?: 'antigravity' | 'codex', codexHome?: string, antigravityHome?: string }} [opts]
 */
export function resolveAgentAdapter(requested = 'auto', opts = {}) {
  const osAdapter = opts.osAdapter || getOsAdapter();
  const norm = normalizeAgentId(requested);
  if (norm !== 'auto') {
    return createAgentAdapter(norm, opts);
  }

  const available = detectAvailableAgents(opts);
  if (available.length === 1) return available[0];
  if (available.length > 1) {
    let best = available[0];
    let bestMtime = -1;
    for (const adapter of available) {
      const recent = adapter.listRecentSessions({ limit: 1 });
      const mtime = recent[0]?.mtimeMs ?? -1;
      if (mtime > bestMtime) {
        bestMtime = mtime;
        best = adapter;
      }
    }
    return best;
  }

  return createAgentAdapter(opts.fallbackAgent || 'antigravity', { ...opts, osAdapter });
}
