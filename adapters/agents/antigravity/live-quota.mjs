/**
 * Live Antigravity quota reader modeled on Quotty's RetrieveUserQuotaSummary RPC flow.
 * Reads the official remainingFraction and resetTime directly from the local
 * Antigravity language server (127.0.0.1 only), so quota tracking stays exact
 * regardless of model changes, new models, or guessed quotaWeight values.
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';

const QUOTA_SUMMARY_PATH = '/exa.language_server_pb.LanguageServerService/RetrieveUserQuotaSummary';
const REQUEST_BODY = JSON.stringify({ metadata: { ideName: 'antigravity' } });

const DEFAULT_CACHE_TTL_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 1_500;
const MAX_CANDIDATES = 6;
const MS_5H = 5 * 3600 * 1000;
const MS_7D = 7 * 24 * 3600 * 1000;

let lastGoodEndpoint = null;
let liveQuotaCache = { at: 0, geminiDir: '', value: null };

export function resetLiveQuotaCache() {
  lastGoodEndpoint = null;
  liveQuotaCache = { at: 0, geminiDir: '', value: null };
}

function asNumber(val) {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function asTimeMs(val) {
  if (typeof val === 'string' && val.trim() !== '') {
    const ms = Date.parse(val);
    if (Number.isFinite(ms) && ms > 0) return Math.round(ms);
  }
  const n = asNumber(val);
  if (n !== null && n > 0) {
    // Handle both epoch seconds and epoch milliseconds.
    return Math.round(n > 100_000_000_000 ? n : n * 1000);
  }
  return 0;
}

function parseWindowMs(rawWindow) {
  const w = String(rawWindow || '').trim().toLowerCase();
  if (w === 'daily') return 24 * 3600 * 1000;
  if (w === 'weekly') return MS_7D;
  if (w === 'monthly') return 30 * 24 * 3600 * 1000;
  const hMatch = w.match(/^(\d+)h$/);
  if (hMatch) return Number(hMatch[1]) * 3600 * 1000;
  const dMatch = w.match(/^(\d+)d$/);
  if (dMatch) return Number(dMatch[1]) * 24 * 3600 * 1000;
  return MS_5H;
}

function windowKeyForMs(winMs) {
  if (winMs >= MS_7D) return '7d';
  return '5h';
}

function classifySummaryGroup(displayName) {
  const lower = String(displayName || '').toLowerCase();
  if (lower.includes('claude') || lower.includes('gpt')) {
    return { kind: 'pool', pool: 'claude', label: 'Claude / GPT' };
  }
  if (lower.includes('gemini')) {
    if (lower.includes('models') || lower.trim() === 'gemini') {
      return { kind: 'pool', pool: 'gemini', label: 'Gemini' };
    }
    const shortName = String(displayName || '').trim().split(/\s+/).pop() || displayName;
    return { kind: 'extra', pool: 'gemini', label: `G. ${shortName}` };
  }
  return { kind: 'extra', pool: 'other', label: String(displayName || '').trim() };
}

function roundPct(val) {
  return Math.max(0, Math.min(100, Math.round(Number(val) * 10) / 10));
}

function normalizeBucket(bucket, nowMs) {
  // Protobuf JSON omits default zero values, so missing remainingFraction means exhausted (0).
  const remRaw = asNumber(bucket?.remainingFraction);
  const remainingFraction = remRaw === null ? 0 : Math.max(0, Math.min(1, remRaw));
  const usedPct = roundPct((1 - remainingFraction) * 100);
  const winMs = parseWindowMs(bucket?.window);
  const resetAt = asTimeMs(bucket?.resetTime);
  const derivedStart = resetAt > 0 ? resetAt - winMs : 0;
  // Leave start unplaced (0) if resetAt - winLen lands in the future (Quotty LimitWindow rule).
  const windowStart = derivedStart > 0 && derivedStart <= nowMs ? derivedStart : 0;
  return {
    usedPct,
    remainingFraction,
    usedQuota: 0,
    resetAt,
    windowStart,
    windowMs: winMs,
    rolledOver: false,
    idle: resetAt === 0 && usedPct === 0,
    source: 'live-rpc',
  };
}

/**
 * Parses a RetrieveUserQuotaSummary RPC payload into BurnCap pool windows.
 * @param {object} payload
 * @param {number} [nowMs]
 */
export function parseQuotaSummaryResponse(payload, nowMs = Date.now()) {
  const groups = payload?.response?.groups || payload?.groups;
  if (!Array.isArray(groups) || groups.length === 0) return null;

  const pools = { gemini: {}, claude: {} };
  const extraPools = [];

  for (const group of groups) {
    const info = classifySummaryGroup(group?.displayName);
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
    for (const bucket of buckets) {
      const normalized = normalizeBucket(bucket, nowMs);
      const winKey = windowKeyForMs(normalized.windowMs);
      if (info.kind === 'pool') {
        pools[info.pool][winKey] = normalized;
      } else {
        extraPools.push({
          label: `${info.label} · ${winKey}`,
          pool: info.pool,
          window: winKey,
          ...normalized,
        });
      }
    }
  }

  const hasAny =
    Object.keys(pools.gemini).length > 0 ||
    Object.keys(pools.claude).length > 0 ||
    extraPools.length > 0;
  if (!hasAny) return null;

  return {
    pools,
    extraPools,
    description: typeof payload?.response?.description === 'string' ? payload.response.description : '',
    fetchedAt: nowMs,
    source: 'live-rpc',
  };
}

/**
 * Discovers local Antigravity language server daemon descriptors (`~/.gemini/*\/daemon/*.json`).
 * Returns endpoints ordered newest-first, without exposing tokens outside this module.
 */
export function discoverDaemonEndpoints({ geminiDir = path.join(os.homedir(), '.gemini') } = {}) {
  const out = [];
  if (!geminiDir || !fs.existsSync(geminiDir)) return out;

  let subdirs = [];
  try {
    subdirs = fs.readdirSync(geminiDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return out;
  }

  for (const sub of subdirs) {
    const daemonDir = path.join(geminiDir, sub.name, 'daemon');
    let files = [];
    try {
      files = fs.readdirSync(daemonDir);
    } catch {
      continue;
    }
    for (const name of files) {
      if (!name.endsWith('.json')) continue;
      const fullPath = path.join(daemonDir, name);
      try {
        const st = fs.statSync(fullPath);
        const parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
        const csrfToken = typeof parsed?.csrfToken === 'string' ? parsed.csrfToken.trim() : '';
        if (!csrfToken) continue;
        const httpPort = Number(parsed?.httpPort);
        const httpsPort = Number(parsed?.httpsPort);
        if (Number.isInteger(httpPort) && httpPort > 0 && httpPort <= 65535) {
          out.push({ proto: 'http', port: httpPort, csrfToken, mtimeMs: st.mtimeMs });
        } else if (Number.isInteger(httpsPort) && httpsPort > 0 && httpsPort <= 65535) {
          out.push({ proto: 'https', port: httpsPort, csrfToken, mtimeMs: st.mtimeMs });
        }
      } catch {
        // Ignore stale or unreadable descriptor
      }
    }
  }

  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out.slice(0, MAX_CANDIDATES);
}

function postQuotaSummary(endpoint, timeoutMs) {
  return new Promise((resolve, reject) => {
    const isHttps = endpoint.proto === 'https';
    const transport = isHttps ? https : http;
    const req = transport.request(
      {
        hostname: '127.0.0.1',
        port: endpoint.port,
        path: QUOTA_SUMMARY_PATH,
        method: 'POST',
        timeout: timeoutMs,
        ...(isHttps ? { rejectUnauthorized: false } : {}),
        headers: {
          'Content-Type': 'application/json',
          'X-Codeium-Csrf-Token': endpoint.csrfToken,
          'Connect-Protocol-Version': '1',
          'Content-Length': Buffer.byteLength(REQUEST_BODY),
        },
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`status_${res.statusCode}`));
          return;
        }
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > 256 * 1024) {
            req.destroy(new Error('response_too_large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.write(REQUEST_BODY);
    req.end();
  });
}

/**
 * Fetches live quota summary from the running local Antigravity language server.
 * Never throws; returns `null` when unavailable so callers can fall back cleanly.
 */
export async function fetchLiveAntigravityQuota({
  geminiDir = path.join(os.homedir(), '.gemini'),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  cacheTtlMs = DEFAULT_CACHE_TTL_MS,
  nowMs = Date.now(),
} = {}) {
  if (
    liveQuotaCache.value &&
    liveQuotaCache.geminiDir === geminiDir &&
    nowMs - liveQuotaCache.at < cacheTtlMs
  ) {
    return liveQuotaCache.value;
  }

  const candidates = [];
  if (lastGoodEndpoint) candidates.push(lastGoodEndpoint);
  for (const ep of discoverDaemonEndpoints({ geminiDir })) {
    if (!lastGoodEndpoint || ep.port !== lastGoodEndpoint.port || ep.proto !== lastGoodEndpoint.proto) {
      candidates.push(ep);
    }
  }

  for (const ep of candidates) {
    try {
      const raw = await postQuotaSummary(ep, timeoutMs);
      const parsed = parseQuotaSummaryResponse(raw, nowMs);
      if (parsed) {
        lastGoodEndpoint = ep;
        liveQuotaCache = { at: nowMs, geminiDir, value: parsed };
        return parsed;
      }
    } catch {
      if (lastGoodEndpoint && ep.port === lastGoodEndpoint.port && ep.proto === lastGoodEndpoint.proto) {
        lastGoodEndpoint = null;
      }
    }
  }

  return null;
}
