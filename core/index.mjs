/**
 * BurnCap Core — agent-agnostic pricing, tiered-threshold sync, and settings engine.
 * Safe to import from Antigravity hooks, Claude Code adapters, Cursor/Codex bridges, or CLI tools.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export {
  SETTINGS_FILE,
  DEFAULT_SETTINGS,
  normalizeBurnCapSettings,
  loadBurnCapSettings,
  saveBurnCapSettings,
} from './settings.mjs';

export {
  GUARD_IDS,
  GUARD_MODES,
  DEFAULT_GUARD_MODES,
  DEFAULT_GUARD_EVENTS_FILE,
  normalizeGuardMode,
  normalizeGuardModes,
  resolveGuardMode,
  recordGuardEvent,
  readGuardStats24h,
} from './guard-modes.mjs';

export { syncPricingFromOpenRouter } from './sync-pricing.mjs';
export { MS_5H, MS_7D, getModelPool, resolvePoolWindows } from './quota-windows.mjs';
export {
  SUPPORTED_LANGS,
  DEFAULT_LANG,
  normalizeLang,
  detectLangFromCommand,
  getLocalDateStr,
  DICT,
  getDict,
} from './i18n.mjs';
export {
  AI_IGNORE_PLATFORMS,
  MANAGED_START,
  MANAGED_END,
  validateProjectRoot,
  sanitizeIgnorePattern,
  classifyHeavyFile,
  readPlatformIgnoredPatterns,
  scanProjectHeavyFiles,
  mergeIgnoreFileContent,
  mergeClaudeSettingsContent,
  applyAiIgnore,
  findNearestGitRoot,
  detectProjectRootFromTranscript,
} from './ai-ignore.mjs';
export {
  inferProjectName,
  resolveWorkspaceFromPaths,
  detectWorkspaceFromTranscript,
} from './workspace-info.mjs';

export {
  isVerifyCommand,
  isCommitCommand,
  isCommandOutputFailed,
  createOutcomeTracker,
  finalizeOutcome,
  aggregateOutcomeMetrics,
} from './outcome-metrics.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const PRICING_FILE = path.join(__dirname, 'model-pricing.json');

/**
 * Loads the local BurnCap model pricing table (or null on read/parse error).
 * @param {string} [pricingPath]
 */
export function loadPricing(pricingPath = PRICING_FILE) {
  try {
    return JSON.parse(fs.readFileSync(pricingPath, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

/**
 * Resolves pricing & tiered-multiplier metadata for a given model identifier.
 * @param {string} modelId
 * @param {{ pricingPath?: string, defaultThreshold?: number, flatRateThreshold?: number }} [opts]
 */
export function getModelPricingInfo(modelId, opts = {}) {
  const {
    pricingPath = PRICING_FILE,
    defaultThreshold = 200_000,
    flatRateThreshold = 300_000,
  } = opts;
  const defaults = { tieredThreshold: defaultThreshold, tieredMultiplier: 2, spec: null };
  const pricing = loadPricing(pricingPath);
  if (!pricing) return defaults;

  const fallbackThreshold = Number(pricing?.tieredThreshold || defaultThreshold);
  const fallbackMult = Number(pricing?.defaultModel?.tieredMultiplier || 1);
  const fallback = {
    tieredThreshold: fallbackMult > 1 ? fallbackThreshold : flatRateThreshold,
    tieredMultiplier: fallbackMult,
    spec: pricing?.defaultModel || null,
  };
  if (!modelId) return fallback;

  const models = pricing?.models || {};
  const id = String(modelId).trim().toLowerCase();
  const matched =
    models[id] ||
    Object.entries(models).find(([k, v]) => {
      const kl = k.toLowerCase();
      const lbl = String(v?.label || '').trim().toLowerCase();
      return kl === id || id.startsWith(kl) || kl.startsWith(id) || (lbl && (lbl === id || id.includes(lbl)));
    })?.[1];
  if (!matched) return fallback;

  const mult = Number(matched.tieredMultiplier ?? 1);
  const threshold =
    Number(matched.tieredThreshold) ||
    (mult > 1 ? fallbackThreshold : flatRateThreshold);
  return { tieredThreshold: threshold, tieredMultiplier: mult, spec: matched };
}

export const DEFAULT_NEW_CHAT_THRESHOLD_M = 4;
export const MAX_COMPACTS_BEFORE_NEW_CHAT = 2;

/**
 * Determines whether a session has accumulated enough cumulative tokens (or compactions)
 * that starting a fresh chat is better than running /compact (prevents context rot).
 * @param {{ totalProcessed?: number, compactCount?: number, settings?: { newChatThresholdM?: number } | null }} [input]
 */
export function evaluateSessionReset({ totalProcessed = 0, compactCount = 0, settings = null } = {}) {
  const rawM = Number(settings?.newChatThresholdM);
  const thresholdM = Number.isFinite(rawM) && rawM > 0 ? rawM : DEFAULT_NEW_CHAT_THRESHOLD_M;
  const thresholdTokens = Math.round(thresholdM * 1_000_000);
  const processed = Math.max(0, Number(totalProcessed) || 0);
  const compacts = Math.max(0, Number(compactCount) || 0);
  const byTokens = processed >= thresholdTokens;
  const byCompacts = compacts >= MAX_COMPACTS_BEFORE_NEW_CHAT;
  const shouldStartNewChat = byTokens || byCompacts;
  const reason = byTokens && byCompacts ? 'both' : byTokens ? 'tokens' : byCompacts ? 'compacts' : 'none';
  return {
    shouldStartNewChat,
    action: shouldStartNewChat ? 'new_chat' : 'compact',
    reason,
    totalProcessed: processed,
    compactCount: compacts,
    thresholdTokens,
    thresholdM,
    maxCompacts: MAX_COMPACTS_BEFORE_NEW_CHAT,
    progressPct: thresholdTokens > 0 ? Math.min(100, Math.round((processed / thresholdTokens) * 100)) : 0,
  };
}
