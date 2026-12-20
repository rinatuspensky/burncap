/**
 * BurnCap Guard Modes & Privacy-Safe Event Log (`core/guard-modes.mjs`).
 * Zero external dependencies. No file paths, SQL, prompts, or PII are ever logged.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const GUARD_IDS = Object.freeze([
  'fileGuard',
  'antiBloatGuard',
  'thrashingGuard',
  'contextGuard',
]);

export const GUARD_MODES = Object.freeze(['block', 'warn', 'off']);

export const DEFAULT_GUARD_MODES = Object.freeze({
  fileGuard: 'block',
  antiBloatGuard: 'block',
  thrashingGuard: 'block',
  contextGuard: 'block',
});

export const DEFAULT_GUARD_EVENTS_FILE = path.join(os.tmpdir(), 'burncap_guard_events.jsonl');
const MAX_LOG_BYTES = 128 * 1024;
const MAX_RETAINED_LINES = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const VALID_RULE_RE = /^[a-z0-9_-]{1,40}$/i;
const VALID_ACTIONS = new Set(['warn', 'block']);

const LEGACY_FLAG_BY_GUARD = Object.freeze({
  fileGuard: 'fileGuardEnabled',
  antiBloatGuard: 'antiBloatGuardEnabled',
  thrashingGuard: 'thrashingGuardEnabled',
});

export function normalizeGuardMode(value, fallback = 'block') {
  if (typeof value === 'string' && GUARD_MODES.includes(value)) return value;
  return GUARD_MODES.includes(fallback) ? fallback : 'block';
}

export function normalizeGuardModes(rawModes, legacySettings = {}) {
  const srcModes = rawModes && typeof rawModes === 'object' && !Array.isArray(rawModes) ? rawModes : {};
  const legacy = legacySettings && typeof legacySettings === 'object' ? legacySettings : {};
  const out = {};
  for (const id of GUARD_IDS) {
    if (typeof srcModes[id] === 'string' && GUARD_MODES.includes(srcModes[id])) {
      out[id] = srcModes[id];
      continue;
    }
    const legacyKey = LEGACY_FLAG_BY_GUARD[id];
    if (legacyKey && legacy[legacyKey] === false) {
      out[id] = 'off';
    } else {
      out[id] = DEFAULT_GUARD_MODES[id];
    }
  }
  return out;
}

export function resolveGuardMode(settings, guardId) {
  if (!GUARD_IDS.includes(guardId)) return 'block';
  const explicit = settings?.guardModes?.[guardId];
  if (typeof explicit === 'string' && GUARD_MODES.includes(explicit)) return explicit;
  const legacyKey = LEGACY_FLAG_BY_GUARD[guardId];
  if (legacyKey && settings?.[legacyKey] === false) return 'off';
  return DEFAULT_GUARD_MODES[guardId];
}

function resolveEventsFile(eventsFile) {
  if (typeof eventsFile === 'string' && eventsFile.trim()) return eventsFile.trim();
  const fromEnv = process.env.BURNCAP_GUARD_EVENTS_FILE;
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
  return DEFAULT_GUARD_EVENTS_FILE;
}

function emptyGuardStats() {
  return {
    fileGuard: { warn: 0, block: 0 },
    antiBloatGuard: { warn: 0, block: 0 },
    thrashingGuard: { warn: 0, block: 0 },
    contextGuard: { warn: 0, block: 0 },
  };
}

function trimLogIfOversized(filePath) {
  try {
    const stat = fs.statSync(filePath);
    if (stat.size <= MAX_LOG_BYTES) return;
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/).filter(Boolean).slice(-MAX_RETAINED_LINES);
    const tmpFile = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpFile, lines.join('\n') + (lines.length ? '\n' : ''), 'utf8');
      fs.renameSync(tmpFile, filePath);
    } catch {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch {
        // Non-critical
      }
    }
  } catch {
    // Non-critical
  }
}

/**
 * Records a privacy-safe guard event `{ ts, guard, mode, action, rule }`.
 * Never throws so logging issues cannot break a runtime hook.
 */
export function recordGuardEvent({ guard, mode, action, rule } = {}, opts = {}) {
  if (opts?.skipLog === true) return false;
  if (!GUARD_IDS.includes(guard)) return false;
  if (!GUARD_MODES.includes(mode)) return false;
  if (!VALID_ACTIONS.has(action)) return false;

  const safeRule = typeof rule === 'string' && VALID_RULE_RE.test(rule) ? rule : 'unknown';
  const ts = typeof opts?.now === 'number' && Number.isFinite(opts.now) ? Math.round(opts.now) : Date.now();
  const filePath = resolveEventsFile(opts?.eventsFile);
  const line = JSON.stringify({ ts, guard, mode, action, rule: safeRule }) + '\n';

  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, line, 'utf8');
    trimLogIfOversized(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Counts `warn` and `block` events per guard over the last 24 hours.
 */
export function readGuardStats24h(eventsFile, now = Date.now()) {
  const stats = emptyGuardStats();
  const filePath = resolveEventsFile(eventsFile);
  const cutoff = (typeof now === 'number' && Number.isFinite(now) ? now : Date.now()) - DAY_MS;

  try {
    if (!fs.existsSync(filePath)) return stats;
    const raw = fs.readFileSync(filePath, 'utf8');
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      if (!line) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      if (!ev || typeof ev !== 'object') continue;
      if (typeof ev.ts !== 'number' || !Number.isFinite(ev.ts) || ev.ts < cutoff) continue;
      if (!GUARD_IDS.includes(ev.guard)) continue;
      if (!VALID_ACTIONS.has(ev.action)) continue;
      stats[ev.guard][ev.action] += 1;
    }
  } catch {
    return emptyGuardStats();
  }
  return stats;
}
