import { loadPricing as loadCorePricing } from '../../core/index.mjs';

export const YELLOW_WINDOW = 70_000;
export const RED_WINDOW = 110_000;
export const START_BASELINE_WINDOW = 22_000;

export function loadPricing() {
  const loaded = loadCorePricing();
  if (loaded && typeof loaded === 'object') return loaded;
  return {
    tieredThreshold: 200_000,
    defaultModel: {
      label: 'Default Model',
      tier: 'light',
      input: 0.5,
      cacheRead: 0.05,
      output: 3.0,
      tieredMultiplier: 1.5,
      quotaWeight: 0.5,
      quotaLabel: '🟢 Низкий',
    },
    models: {},
  };
}

export function getModelSpec(pricing, modelId) {
  if (modelId && pricing.models?.[modelId]) {
    return { ...pricing.models[modelId], isFallback: false, rawModelId: modelId };
  }
  const id = String(modelId || '').toLowerCase();
  const level = id.includes('xhigh')
    ? 'xhigh'
    : id.includes('high')
      ? 'high'
      : id.includes('minimal')
        ? 'minimal'
        : id.includes('low')
          ? 'low'
          : 'medium';
  const claudeLevel = id.includes('max') || id.includes('xhigh')
    ? 'max'
    : level === 'minimal'
      ? 'low'
      : level;

  let matched = null;
  if (id.includes('opus')) {
    matched = pricing.models[`claude-opus-5-5-${claudeLevel}`] || pricing.models['claude-opus-5-5-medium'] || pricing.models['claude-opus-5-5-low'];
  } else if (id.includes('sonnet')) {
    matched = pricing.models[`claude-sonnet-5-5-${claudeLevel}`] || pricing.models['claude-sonnet-5-5-medium'] || pricing.models['claude-sonnet-5-5-low'];
  } else if (id.includes('carbon')) {
    matched = pricing.models[`gemini-4-carbon-${level}`] || pricing.models['gemini-4-carbon-medium'];
  } else if (id.includes('argon')) {
    matched = pricing.models[`gemini-4-argon-${level}`] || pricing.models['gemini-4-argon-medium'];
  } else if (id.includes('neon') || id.includes('orchestrator')) {
    matched = pricing.models[`gemini-4-neon-${level}`] || pricing.models['gemini-4-neon-medium'];
  } else if (id.includes('helium')) {
    matched = pricing.models[`gemini-helium-${level}`] || pricing.models['gemini-helium-medium'];
  } else if (id.includes('hydrogen')) {
    matched =
      pricing.models[`gemini-4-hydrogen-${level}`] ||
      pricing.models[`gemini-4-hydrogen-tiered-${level}`] ||
      pricing.models['gemini-4-hydrogen-medium'];
  } else if (id.includes('flash')) {
    matched = pricing.models['gemini-3.8-flash-medium'];
  }

  if (matched) {
    return { ...matched, isFallback: true, fallbackKind: 'heuristic', rawModelId: modelId };
  }
  return {
    ...pricing.defaultModel,
    label: modelId || pricing.defaultModel.label,
    isFallback: true,
    fallbackKind: 'default',
    rawModelId: modelId,
  };
}

export function getBaseModelName(label) {
  return String(label || 'Unknown')
    .replace(/\s*\((?:low|med|medium|high|xhigh|minimal|max)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function calcStepCost(spec, tieredThreshold, inp, cache, out) {
  const win = inp + cache;
  const mult = win > tieredThreshold ? (spec.tieredMultiplier || 2.0) : 1.0;
  const costIn = (inp / 1_000_000) * spec.input * mult;
  const costCache = (cache / 1_000_000) * spec.cacheRead * mult;
  const costOut = (out / 1_000_000) * spec.output * mult;
  return costIn + costCache + costOut;
}
