import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_ASSET_TYPES = new Map([
  ['.js', 'application/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
]);

const JS_BUNDLE_ORDER = [
  'state.js',
  'i18n-ru.js',
  'i18n-en.js',
  'i18n-es.js',
  'i18n.js',
  'theme.js',
  'chart-helpers.js',
  'chart-burn.js',
  'chart.js',
  'limits-card.js',
  'chat-widgets.js',
  'outcome-widgets.js',
  'render-chat.js',
  'render-today.js',
  'ai-ignore-panel.js',
  'settings-panel.js',
  'app.js',
];

/**
 * Concatenates HUD ES modules into a classic non-module IIFE bundle so strict
 * Electron/Antigravity sidecar webviews (where CORS/ES-module loading may be blocked)
 * execute the HUD script identically to inline <script>.
 * @param {string} assetsRoot
 * @returns {string}
 */
export function buildHudJsBundle(assetsRoot) {
  const jsDir = path.join(path.resolve(assetsRoot), 'js');
  const parts = [];
  for (const file of JS_BUNDLE_ORDER) {
    const filePath = path.join(jsDir, file);
    if (!fs.existsSync(filePath)) continue;
    let src = fs.readFileSync(filePath, 'utf8');
    src = src.replace(/^\s*import\s+[\s\S]*?from\s+['"]\.\/[^'"]+['"];?\s*$/gm, '');
    src = src.replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
    src = src.replace(/^\s*export\s*\{[^}]*\};?\s*$/gm, '');
    parts.push(`// --- ${file} ---\n${src}`);
  }
  return `(function () {\n'use strict';\n${parts.join('\n\n')}\n})();\n`;
}

/**
 * Safely serves static .js/.css files from /assets/* with path-traversal protection.
 * @param {import('node:http').ServerResponse} res
 * @param {string} pathname
 * @param {string} assetsRoot
 * @returns {boolean} true if handled
 */
export function serveAsset(res, pathname, assetsRoot) {
  if (!pathname.startsWith('/assets/')) return false;

  if (pathname === '/assets/app.bundle.js') {
    try {
      const bundle = buildHudJsBundle(assetsRoot);
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(bundle);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(`Failed to build app.bundle.js: ${err.message}`);
    }
    return true;
  }

  const relRaw = pathname.slice('/assets/'.length);
  let decoded = '';
  try {
    decoded = decodeURIComponent(relRaw);
  } catch {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return true;
  }

  if (!decoded || decoded.includes('\0') || decoded.includes('..') || path.isAbsolute(decoded)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return true;
  }

  const rootResolved = path.resolve(assetsRoot);
  const fileResolved = path.resolve(rootResolved, decoded);
  if (fileResolved !== rootResolved && !fileResolved.startsWith(`${rootResolved}${path.sep}`)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return true;
  }

  const ext = path.extname(fileResolved).toLowerCase();
  const mime = ALLOWED_ASSET_TYPES.get(ext);
  if (!mime) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return true;
  }

  try {
    const stat = fs.statSync(fileResolved);
    if (!stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return true;
    }
    const content = fs.readFileSync(fileResolved, 'utf8');
    res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': 'no-store' });
    res.end(content);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  }
  return true;
}
