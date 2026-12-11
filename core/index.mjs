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

export { syncPricingFromOpenRouter } from './sync-pricing.mjs';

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
  const fallback = {
    tieredThreshold: fallbackThreshold,
    tieredMultiplier: Number(pricing?.defaultModel?.tieredMultiplier || 1),
    spec: pricing?.defaultModel || null,
  };
  if (!modelId) return fallback;

  const models = pricing?.models || {};
  const id = String(modelId).toLowerCase();
  const matched =
    models[id] ||
    Object.entries(models).find(([k]) => id.startsWith(k.toLowerCase()) || k.toLowerCase().startsWith(id))?.[1];
  if (!matched) return fallback;

  const mult = Number(matched.tieredMultiplier ?? 1);
  const threshold =
    Number(matched.tieredThreshold) ||
    (mult > 1 ? fallbackThreshold : flatRateThreshold);
  return { tieredThreshold: threshold, tieredMultiplier: mult, spec: matched };
}
