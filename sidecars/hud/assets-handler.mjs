import fs from 'node:fs';
import path from 'node:path';

const ALLOWED_ASSET_TYPES = new Map([
  ['.js', 'application/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
]);

/**
 * Safely serves static .js/.css files from /assets/* with path-traversal protection.
 * @param {import('node:http').ServerResponse} res
 * @param {string} pathname
 * @param {string} assetsRoot
 * @returns {boolean} true if handled
 */
export function serveAsset(res, pathname, assetsRoot) {
  if (!pathname.startsWith('/assets/')) return false;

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
