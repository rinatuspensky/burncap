/**
 * Syncs local model-pricing.json rates from live OpenRouter API (/api/v1/models).
 * Preserves local quotaWeight, quotaLabel, tier, and label fields.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRICING_FILE = path.join(__dirname, 'model-pricing.json');
const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
const LITELLM_PRICING_URL =
  'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

const OPENROUTER_MAP = [
  { prefix: 'gemini-3.8-flash-', orId: 'google/gemini-3.8-flash', litellmIds: ['gemini/gemini-3.8-flash', 'gemini-3.8-flash'] },
  { prefix: 'gemini-4-hydrogen-', orId: 'google/gemini-4-hydrogen', litellmIds: ['gemini/gemini-4-hydrogen', 'gemini-4-hydrogen'] },
  { prefix: 'gemini-4-neon-', orId: 'google/gemini-4-neon', litellmIds: ['gemini/gemini-4-neon', 'gemini-4-neon'] },
  { prefix: 'gemini-4-argon-', orId: 'google/gemini-4-argon', litellmIds: ['gemini/gemini-4-argon', 'gemini-4-argon'] },
  { prefix: 'gemini-4-carbon-', orId: 'google/gemini-4-carbon', litellmIds: ['gemini/gemini-4-carbon', 'gemini-4-carbon'] },
  { prefix: 'claude-sonnet-5-5-', orId: 'anthropic/claude-sonnet-5.5', litellmIds: ['claude-sonnet-5-5', 'anthropic/claude-sonnet-5-5'] },
  { prefix: 'claude-opus-5-5-', orId: 'anthropic/claude-opus-5.5', litellmIds: ['claude-opus-5-5', 'anthropic/claude-opus-5-5'] },
];

function toPerMillion(val, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Number((n * 1_000_000).toFixed(4));
}

function detectTieredFromLiteLLM(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const baseIn = Number(entry.input_cost_per_token || 0);
  const above200 = Number(entry.input_cost_per_token_above_200k_tokens || 0);
  if (baseIn > 0 && above200 > baseIn) {
    return {
      tieredThreshold: 200_000,
      tieredMultiplier: Number((above200 / baseIn).toFixed(2)),
    };
  }
  const above128 = Number(entry.input_cost_per_token_above_128k_tokens || 0);
  if (baseIn > 0 && above128 > baseIn) {
    return {
      tieredThreshold: 128_000,
      tieredMultiplier: Number((above128 / baseIn).toFixed(2)),
    };
  }
  return null;
}

async function fetchLiteLLMSafe() {
  try {
    const res = await fetch(LITELLM_PRICING_URL, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Fetches live OpenRouter model prices (+ LiteLLM tiered-threshold enrichment) and updates model-pricing.json.
 * @param {{ keepTiered?: boolean, pricingPath?: string }} [opts]
 * @returns {Promise<{ updated: string[], skipped: string[], tieredUpdated: number, syncedAt: string, sources: string[] }>}
 */
export async function syncPricingFromOpenRouter(opts = {}) {
  const { keepTiered = false, pricingPath = PRICING_FILE } = opts;
  const raw = fs.readFileSync(pricingPath, 'utf8').replace(/^\uFEFF/, '');
  const pricing = JSON.parse(raw);

  const [orRes, litellm] = await Promise.all([
    fetch(OPENROUTER_MODELS_URL, {
      signal: AbortSignal.timeout(8000),
      headers: { Accept: 'application/json' },
    }),
    fetchLiteLLMSafe(),
  ]);
  if (!orRes.ok) {
    throw new Error(`OpenRouter HTTP ${orRes.status}`);
  }
  const payload = await orRes.json();
  const byId = new Map((payload?.data || []).map((m) => [m.id, m]));

  const updated = [];
  const skipped = [];
  let tieredUpdated = 0;

  for (const [key, spec] of Object.entries(pricing.models || {})) {
    const mapping = OPENROUTER_MAP.find((m) => key.startsWith(m.prefix));
    const orId = mapping?.orId || spec?.openrouterId || '';
    if (!orId) {
      skipped.push(key);
      continue;
    }
    const orModel = byId.get(orId);
    const candidateLlIds = mapping?.litellmIds || [key, orId, orId.split('/').pop()].filter(Boolean);
    const llEntry = litellm ? candidateLlIds.map((id) => litellm[id]).find(Boolean) : null;

    if (!orModel?.pricing && !llEntry) {
      skipped.push(key);
      continue;
    }

    if (orModel?.pricing) {
      const p = orModel.pricing;
      spec.input = toPerMillion(p.prompt, spec.input);
      spec.cacheRead = toPerMillion(p.input_cache_read, spec.cacheRead);
      spec.output = toPerMillion(p.completion, spec.output);
      spec.openrouterId = orId;
    } else if (llEntry) {
      spec.input = toPerMillion(llEntry.input_cost_per_token, spec.input);
      spec.cacheRead = toPerMillion(llEntry.cache_read_input_token_cost, spec.cacheRead);
      spec.output = toPerMillion(llEntry.output_cost_per_token, spec.output);
    }

    if (!keepTiered) {
      const llTiered = detectTieredFromLiteLLM(llEntry);
      if (llTiered) {
        spec.tieredThreshold = llTiered.tieredThreshold;
        spec.tieredMultiplier = llTiered.tieredMultiplier;
        tieredUpdated += 1;
      } else if (orModel?.pricing) {
        const hasOverrides = Array.isArray(orModel.pricing.overrides) && orModel.pricing.overrides.length > 0;
        if (!hasOverrides && !spec.tieredMultiplier) {
          spec.tieredMultiplier = 1.0;
        }
      }
    }
    updated.push(`${key} (${orId})`);
  }

  // Keep defaultModel aligned with gemini-4-hydrogen if present
  const hyd = byId.get('google/gemini-4-hydrogen');
  if (hyd?.pricing && pricing.defaultModel) {
    pricing.defaultModel.input = toPerMillion(hyd.pricing.prompt, pricing.defaultModel.input);
    pricing.defaultModel.cacheRead = toPerMillion(hyd.pricing.input_cache_read, pricing.defaultModel.cacheRead);
    pricing.defaultModel.output = toPerMillion(hyd.pricing.completion, pricing.defaultModel.output);
  }

  const syncedAt = new Date().toISOString();
  const sources = [OPENROUTER_MODELS_URL];
  if (litellm) sources.push(LITELLM_PRICING_URL);
  pricing.syncedAt = syncedAt;
  pricing.syncedFrom = sources.join(' + ');

  const tmpFile = `${pricingPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, `${JSON.stringify(pricing, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpFile, pricingPath);
  return { updated, skipped, tieredUpdated, syncedAt, sources };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  const keepTiered = process.argv.includes('--keep-tiered');
  syncPricingFromOpenRouter({ keepTiered })
    .then((r) => {
      console.log(`Synced ${r.updated.length} models at ${r.syncedAt} (skipped: ${r.skipped.length})`);
    })
    .catch((err) => {
      console.error(`Sync failed: ${err.message}`);
      process.exit(1);
    });
}
