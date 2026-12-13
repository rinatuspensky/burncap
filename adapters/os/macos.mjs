/**
 * BurnCap OS Adapter: macOS (darwin)
 * Encapsulates macOS-specific Application Support paths and open/app-window launch commands.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Finds Chromium-based browser binary on macOS for compact --app HUD window.
 * @returns {string | null}
 */
function findMacAppBrowser() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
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
 * Creates a macOS OS adapter instance.
 * @param {{ homeDir?: string, env?: NodeJS.ProcessEnv }} [opts]
 */
export function createMacOsAdapter(opts = {}) {
  const env = opts.env || process.env;
  const homeDir = opts.homeDir || os.homedir();

  return {
    id: 'macos',
    platform: 'darwin',
    label: 'macOS',

    getHomeDir() {
      return homeDir;
    },

    getAppDataDir() {
      return path.join(homeDir, 'Library', 'Application Support');
    },

    getLocalAppDataDir() {
      return path.join(homeDir, 'Library', 'Caches');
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
        cmd: 'open',
        args: [url],
      };
    },

    getOpenAppWindowCommand(url) {
      const browser = findMacAppBrowser();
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
