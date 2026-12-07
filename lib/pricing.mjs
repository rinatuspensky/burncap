/**
 * Model pricing catalog loader & resolver with unknown-model detection.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PRICING_FILE = path.resolve(__dirname, '..', 'hooks', 'model-pricing.json');

export function loadPricing(pricingFile = DEFAULT_PRICING_FILE) {
  try {
    return JSON.parse(fs.readFileSync(pricingFile, 'utf8'));
  } catch {
    return {
      tieredThreshold: 200_000,
      defaultModel: {
        label: 'Default Model (Est.)',
        tier: 'light',
        input: 0.5,
        cacheRead: 0.05,
        output: 3.0,
        tieredMultiplier: 1.5,
        quotaWeight: 0.5,
        quotaTier: 'low',
      },
      models: {},
    };
  }
}

/**
 * Resolves a model ID to a pricing spec and indicates whether it fell back to defaultModel.
 */
export function resolveModelSpec(pricing, modelId) {
  const models = pricing?.models || {};
  if (modelId && models[modelId]) {
    return { spec: models[modelId], isUnknown: false };
  }

  const id = String(modelId || '').toLowerCase();
  const match = (key) => (models[key] ? { spec: models[key], isUnknown: false } : null);

  if (id.includes('opus-5') || (id.includes('opus') && id.includes('5'))) return match('claude-opus-5-5-low') || fallbackSpec(pricing, modelId);
  if (id.includes('opus')) return match('claude-opus-4') || match('claude-opus-5-5-low') || fallbackSpec(pricing, modelId);
  if (id.includes('sonnet-5') || (id.includes('sonnet') && id.includes('5'))) return match('claude-sonnet-5-5-low') || fallbackSpec(pricing, modelId);
  if (id.includes('sonnet')) return match('claude-sonnet-4') || match('claude-3-7-sonnet') || fallbackSpec(pricing, modelId);
  if (id.includes('haiku')) return match('claude-3-5-haiku') || fallbackSpec(pricing, modelId);

  if (id.includes('gpt-5-mini')) return match('gpt-5-mini') || fallbackSpec(pricing, modelId);
  if (id.includes('gpt-5')) return match('gpt-5') || fallbackSpec(pricing, modelId);
  if (id.includes('gpt-4o-mini')) return match('gpt-4o-mini') || fallbackSpec(pricing, modelId);
  if (id.includes('gpt-4o')) return match('gpt-4o') || fallbackSpec(pricing, modelId);
  if (id === 'o3' || id.startsWith('o3-')) return match('o3') || fallbackSpec(pricing, modelId);

  if (id.includes('xhigh')) return match('gemini-4-hydrogen-tiered-xhigh') || fallbackSpec(pricing, modelId);
  if (id.includes('hydrogen') && id.includes('high')) return match('gemini-4-hydrogen-tiered-high') || fallbackSpec(pricing, modelId);
  if (id.includes('hydrogen')) return match('gemini-4-hydrogen-medium') || fallbackSpec(pricing, modelId);
  if (id.includes('neon')) return match('gemini-4-neon-medium') || fallbackSpec(pricing, modelId);
  if (id.includes('carbon')) return match('gemini-4-carbon-low') || fallbackSpec(pricing, modelId);
  if (id.includes('2.5') && id.includes('pro')) return match('gemini-2.5-pro') || fallbackSpec(pricing, modelId);
  if (id.includes('2.5') && id.includes('lite')) return match('gemini-2.5-flash-lite') || fallbackSpec(pricing, modelId);
  if (id.includes('2.5') && id.includes('flash')) return match('gemini-2.5-flash') || fallbackSpec(pricing, modelId);
  if (id.includes('3') && id.includes('pro')) return match('gemini-3-pro') || fallbackSpec(pricing, modelId);
  if (id.includes('flash')) return match('gemini-3.8-flash-medium') || fallbackSpec(pricing, modelId);

  return fallbackSpec(pricing, modelId);
}

function fallbackSpec(pricing, modelId) {
  const def = pricing?.defaultModel || {
    label: 'Default Model (Est.)',
    tier: 'light',
    input: 0.5,
    cacheRead: 0.05,
    output: 3.0,
    tieredMultiplier: 1.5,
    quotaWeight: 0.5,
    quotaTier: 'low',
  };
  return {
    spec: {
      ...def,
      label: modelId ? `${modelId} (est.)` : def.label,
    },
    isUnknown: Boolean(modelId && modelId !== 'unknown'),
  };
}

export function calcStepCost(spec, tieredThreshold, inp, cache, out) {
  const win = inp + cache;
  const mult = win > tieredThreshold ? (spec.tieredMultiplier || 2.0) : 1.0;
  const costIn = (inp / 1_000_000) * spec.input * mult;
  const costCache = (cache / 1_000_000) * spec.cacheRead * mult;
  const costOut = (out / 1_000_000) * spec.output * mult;
  return costIn + costCache + costOut;
}
