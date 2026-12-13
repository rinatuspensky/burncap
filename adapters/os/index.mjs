/**
 * BurnCap OS Adapter Registry & Safe Launcher.
 * Resolves the right OS adapter (windows | macos | linux) and provides safe local URL launching.
 */
import { spawn } from 'node:child_process';
import { createWindowsAdapter } from './windows.mjs';
import { createMacOsAdapter } from './macos.mjs';
import { createLinuxAdapter } from './linux.mjs';

export { createWindowsAdapter, createMacOsAdapter, createLinuxAdapter };

const SAFE_LOCAL_HUD_URL_RE = /^http:\/\/(127\.0\.0\.1|localhost):\d{2,5}(\/[a-zA-Z0-9._/?&=%#-]*)?$/;

/**
 * Normalizes platform identifier ('win32'|'windows', 'darwin'|'macos'|'mac', 'linux').
 * @param {string} [platformOrName]
 * @returns {'windows' | 'macos' | 'linux'}
 */
export function normalizeOsId(platformOrName = process.platform) {
  const s = String(platformOrName || '').trim().toLowerCase();
  if (s === 'win32' || s === 'windows' || s === 'win') return 'windows';
  if (s === 'darwin' || s === 'macos' || s === 'mac' || s === 'osx') return 'macos';
  return 'linux';
}

/**
 * Creates an OS adapter for the given platform or current runtime.
 * @param {string} [platformOrName]
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function createOsAdapter(platformOrName = process.platform, opts = {}) {
  const id = normalizeOsId(platformOrName);
  if (id === 'windows') return createWindowsAdapter(opts);
  if (id === 'macos') return createMacOsAdapter(opts);
  return createLinuxAdapter(opts);
}

let cachedDefaultAdapter = null;

/**
 * Returns the cached OS adapter for the current host platform.
 */
export function getOsAdapter() {
  if (!cachedDefaultAdapter) {
    cachedDefaultAdapter = createOsAdapter(process.platform);
  }
  return cachedDefaultAdapter;
}

/**
 * Validates that a URL points strictly to local BurnCap HUD on localhost/127.0.0.1.
 * @param {string} url
 */
export function isSafeLocalHudUrl(url) {
  return typeof url === 'string' && SAFE_LOCAL_HUD_URL_RE.test(url);
}

/**
 * Safely launches the local HUD URL in a compact browser window (shell: false).
 * @param {string} url
 * @param {{ appWindow?: boolean, osAdapter?: ReturnType<typeof createOsAdapter> }} [opts]
 * @returns {{ ok: boolean, cmd?: string, args?: string[], error?: string }}
 */
export function openLocalHudUrl(url, opts = {}) {
  if (!isSafeLocalHudUrl(url)) {
    return { ok: false, error: 'Refused to open non-local or invalid HUD URL' };
  }
  const osAdapter = opts.osAdapter || getOsAdapter();
  const spec = opts.appWindow !== false
    ? osAdapter.getOpenAppWindowCommand(url)
    : osAdapter.getOpenUrlCommand(url);

  try {
    const child = spawn(spec.cmd, spec.args, {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
    });
    child.unref();
    return { ok: true, cmd: spec.cmd, args: spec.args };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), cmd: spec.cmd, args: spec.args };
  }
}
