/**
 * BurnCap OS Adapter: Linux
 * Encapsulates XDG paths and xdg-open / Chromium app-window launch commands.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Finds Chromium-based browser binary on Linux for compact --app HUD window.
 * @returns {string | null}
 */
function findLinuxAppBrowser() {
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/usr/bin/brave-browser',
  ];
  for (const exe of candidates) {
    try {
      if (fs.existsSync(exe)) return exe;
    } catch {
      // ignore
    }
  }
  return null;
}

/**
 * Creates a Linux OS adapter instance.
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function createLinuxAdapter(opts = {}) {
  const env = opts.env || process.env;
  const homeDir = opts.homeDir || os.homedir();

  return {
    id: 'linux',
    platform: 'linux',
    label: 'Linux',

    getHomeDir() {
      return homeDir;
    },

    getAppDataDir() {
      return env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
    },

    getLocalAppDataDir() {
      return env.XDG_CACHE_HOME || path.join(homeDir, '.cache');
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
        cmd: 'xdg-open',
        args: [url],
      };
    },

    getOpenAppWindowCommand(url) {
      const browser = findLinuxAppBrowser();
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
