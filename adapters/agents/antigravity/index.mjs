/**
 * BurnCap Agent Adapter: Antigravity
 * Wraps existing Antigravity brain/transcript.jsonl logic behind the standard AgentAdapter contract.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { getOsAdapter } from '../../os/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HOOKS_DIR = path.resolve(__dirname, '..', '..', '..', 'hooks');

const { analyzeConversation } = await import(
  pathToFileURL(path.join(HOOKS_DIR, 'calc-chat-cost.mjs')).href
);

/**
 * Creates an Antigravity Agent Adapter instance.
 * @param {{ osAdapter?: ReturnType<typeof getOsAdapter>, antigravityHome?: string }} [opts]
 */
export function createAntigravityAdapter(opts = {}) {
  const osAdapter = opts.osAdapter || getOsAdapter();
  const agyHome = opts.antigravityHome
    ? path.resolve(opts.antigravityHome)
    : osAdapter.getAntigravityHome();
  const brainDir = path.join(agyHome, 'brain');
  const annotationsDir = path.join(agyHome, 'annotations');
  const geminiConfigDir = osAdapter.getGeminiConfigDir();

  function listAllSessions() {
    if (!fs.existsSync(brainDir)) return [];
    const found = [];
    for (const d of fs.readdirSync(brainDir, { withFileTypes: true })) {
      if (!d.isDirectory()) continue;
      const tf = path.join(brainDir, d.name, '.system_generated', 'logs', 'transcript.jsonl');
      try {
        const st = fs.statSync(tf);
        found.push({ id: d.name, filePath: tf, mtimeMs: st.mtimeMs, size: st.size });
      } catch {
        // skip dirs without transcript
      }
    }
    found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return found;
  }

  return {
    id: 'antigravity',
    label: 'Antigravity',
    osAdapter,

    getHomeDir() {
      return agyHome;
    },

    getSessionsRoot() {
      return brainDir;
    },

    getAnnotationsDir() {
      return annotationsDir;
    },

    getConfigJsonPath() {
      return path.join(geminiConfigDir, 'config.json');
    },

    getAppStoragePath() {
      return path.join(osAdapter.getConfigDir('Antigravity'), 'app_storage.json');
    },

    getSkillsDir() {
      return path.join(geminiConfigDir, 'skills');
    },

    getRulesPath() {
      return path.join(geminiConfigDir, 'GEMINI.md');
    },

    isInstalled() {
      return fs.existsSync(brainDir);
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
      if (!sessionId) return null;
      const tf = path.join(brainDir, sessionId, '.system_generated', 'logs', 'transcript.jsonl');
      return fs.existsSync(tf) ? tf : null;
    },

    getSessionTitle(sessionId) {
      return sessionId ? sessionId.slice(0, 8) : 'Antigravity';
    },

    analyzeSession(sessionId, pricing, explicitPath = '') {
      const filePath = explicitPath || this.resolveSessionFile(sessionId);
      if (!filePath) return null;
      const stats = analyzeConversation(sessionId, filePath, pricing, new Set(), 3);
      return stats ? { agent: 'antigravity', ...stats } : null;
    },
  };
}
