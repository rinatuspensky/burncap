/**
 * BurnCap OS Adapter: Windows (win32)
 * Encapsulates Windows-specific paths, browser/app-window launch commands, and filesystem helpers.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Finds Chromium-based browser executable on Windows for compact --app HUD window.
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string | null}
 */
function findWindowsAppBrowser(env = process.env) {
  const candidates = [
    path.join(env.PROGRAMFILES || 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(env.PROGRAMFILES || 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
  ].filter(Boolean);

  for (const exe of candidates) {
    try {
      if (fs.existsSync(exe)) return exe;
    } catch {
      // ignore permission errors
    }
  }
  return null;
}

/**
 * Creates a Windows OS adapter instance.
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function createWindowsAdapter(opts = {}) {
  const env = opts.env || process.env;
  const homeDir = opts.homeDir || os.homedir();

  return {
    id: 'windows',
    platform: 'win32',
    label: 'Windows',

    getHomeDir() {
      return homeDir;
    },

    getAppDataDir() {
      return env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    },

    getLocalAppDataDir() {
      return env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    },

    getConfigDir(appName) {
      return path.join(this.getAppDataDir(), appName);
    },

    getAntigravityHome() {
      return path.join(homeDir, '.gemini', 'antigravity');
    },

    getGeminiConfigDir() {
      return path.join(homeDir, '.gemini', 'config');
    },

    getCodexHome() {
      return env.CODEX_HOME ? path.resolve(env.CODEX_HOME) : path.join(homeDir, '.codex');
    },

    getOpenUrlCommand(url) {
      return {
        cmd: 'rundll32.exe',
        args: ['url.dll,FileProtocolHandler', url],
      };
    },

    getOpenAppWindowCommand(url) {
      const browser = findWindowsAppBrowser(env);
      if (browser) {
        return {
          cmd: browser,
          args: [`--app=${url}`, '--window-size=440,760'],
        };
      }
      return this.getOpenUrlCommand(url);
    },

    formatNodeCommand(scriptPath, args = []) {
      const quoted = [scriptPath, ...args].map((a) =>
        /\s/.test(String(a)) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a),
      );
      return `node ${quoted.join(' ')}`;
    },
  };
}
