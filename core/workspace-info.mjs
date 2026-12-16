/**
 * Resolves Project and Folder metadata from transcript tool calls or working directories.
 * Keeps worktrees grouped under their main repository project while distinguishing each folder/worktree.
 */
import fs from 'node:fs';
import path from 'node:path';

const GENERIC_SKIP_DIRS = new Set([
  'users', 'home', 'documents', 'desktop', 'downloads',
  'projects', 'repos', 'workspace', 'workspaces', 'worktrees',
  'phpstormprojects', 'webstormprojects', 'src', 'lib', 'app',
  'tests', 'test', 'dist', 'build', 'docs', 'scripts', 'config',
]);

const PATH_ARG_KEYS = [
  'Cwd', 'cwd', 'Path', 'path', 'TargetFile', 'AbsolutePath',
  'SearchPath', 'DirectoryPath', 'ProjectPath', 'RepoPath',
];

function normSlash(p) {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

function isIgnoredSystemPath(p) {
  const low = normSlash(p).toLowerCase();
  if (!low) return true;
  if (
    low.includes('/.gemini/antigravity/brain/') ||
    low.includes('/.gemini/antigravity/annotations/') ||
    low.includes('/.gemini/config/') ||
    low.includes('/scratch/')
  ) {
    return true;
  }
  return false;
}

/**
 * Infers a clean project name from a path without leaking full home paths.
 * @param {string} rawPath
 * @param {string} [fallback]
 */
export function inferProjectName(rawPath, fallback = '') {
  const norm = normSlash(rawPath);
  if (!norm) return fallback;
  const parts = norm.split('/').filter(Boolean);
  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const seg = parts[i];
    if (seg.endsWith(':')) continue;
    if (!GENERIC_SKIP_DIRS.has(seg.toLowerCase())) return seg;
  }
  return parts[parts.length - 1] || fallback;
}

function parseGitdirMainRepo(gitFilePath) {
  try {
    const raw = fs.readFileSync(gitFilePath, 'utf8');
    const m = raw.match(/gitdir:\s*(.+)/i);
    if (!m) return '';
    const gitdir = normSlash(m[1].trim());
    const idx = gitdir.toLowerCase().lastIndexOf('/.git/worktrees/');
    if (idx > 0) {
      return gitdir.slice(0, idx);
    }
  } catch {
    // ignore unreadable .git file
  }
  return '';
}

function findGitContext(startDir) {
  let cur = path.resolve(startDir);
  for (let i = 0; i < 8; i += 1) {
    const gitEntry = path.join(cur, '.git');
    try {
      const st = fs.statSync(gitEntry);
      if (st.isFile()) {
        const mainRepo = parseGitdirMainRepo(gitEntry);
        return {
          kind: 'worktree',
          gitRoot: normSlash(cur),
          mainRepo: mainRepo || normSlash(cur),
        };
      }
      if (st.isDirectory()) {
        return {
          kind: 'repo',
          gitRoot: normSlash(cur),
          mainRepo: normSlash(cur),
        };
      }
    } catch {
      // .git not at this level
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

function toExistingDir(rawPath) {
  const cleaned = String(rawPath || '').replace(/^["']|["']$/g, '').trim();
  if (!cleaned || isIgnoredSystemPath(cleaned)) return '';
  try {
    const st = fs.statSync(cleaned);
    return st.isDirectory() ? cleaned : path.dirname(cleaned);
  } catch {
    // Path might not exist anymore; strip probable filename if it has an extension
    const base = path.basename(cleaned);
    if (base.includes('.') && !base.startsWith('.')) {
      return path.dirname(cleaned);
    }
    return cleaned;
  }
}

/**
 * Resolves `{ projectKey, projectName, folderKey, folderName, folderPath }`
 * from one or more file/directory paths used in a session.
 * @param {string[]} rawPaths
 */
export function resolveWorkspaceFromPaths(rawPaths) {
  const dirs = [];
  for (const p of rawPaths || []) {
    const d = toExistingDir(p);
    if (d && !isIgnoredSystemPath(d)) dirs.push(normSlash(d));
  }
  if (dirs.length === 0) {
    return {
      projectKey: '__none__',
      projectName: '',
      folderKey: '__none__',
      folderName: '',
      folderPath: '',
    };
  }

  // Pick the most frequent directory
  const counts = new Map();
  for (const d of dirs) counts.set(d, (counts.get(d) || 0) + 1);
  const sortedDirs = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([d]) => d);
  const primaryDir = sortedDirs[0];

  const gitCtx = findGitContext(primaryDir);
  if (gitCtx) {
    const projectPath = gitCtx.mainRepo;
    const projectName = path.basename(projectPath) || inferProjectName(projectPath);

    if (gitCtx.kind === 'worktree') {
      const folderPath = gitCtx.gitRoot;
      const folderName = path.basename(folderPath) || projectName;
      return {
        projectKey: `proj:${projectPath.toLowerCase()}`,
        projectName,
        folderKey: `dir:${folderPath.toLowerCase()}`,
        folderName,
        folderPath,
      };
    }

    // Standard git repo: check if all paths in this repo share a single non-generic top-level subfolder
    const rootPrefix = `${gitCtx.gitRoot.toLowerCase()}/`;
    const subDirs = new Set();
    let hasRootDirect = false;
    for (const d of dirs) {
      const dl = d.toLowerCase();
      if (dl === gitCtx.gitRoot.toLowerCase()) {
        hasRootDirect = true;
      } else if (dl.startsWith(rootPrefix)) {
        const rel = d.slice(gitCtx.gitRoot.length + 1);
        const top = rel.split('/')[0];
        if (top) subDirs.add(top);
      }
    }

    if (!hasRootDirect && subDirs.size === 1) {
      const sub = [...subDirs][0];
      if (!GENERIC_SKIP_DIRS.has(sub.toLowerCase())) {
        const folderPath = `${gitCtx.gitRoot}/${sub}`;
        return {
          projectKey: `proj:${projectPath.toLowerCase()}`,
          projectName,
          folderKey: `dir:${folderPath.toLowerCase()}`,
          folderName: `${projectName}/${sub}`,
          folderPath,
        };
      }
    }

    const folderPath = gitCtx.gitRoot;
    return {
      projectKey: `proj:${projectPath.toLowerCase()}`,
      projectName,
      folderKey: `dir:${folderPath.toLowerCase()}`,
      folderName: path.basename(folderPath) || projectName,
      folderPath,
    };
  }

  // Fallback without .git: infer project & folder from path
  const folderPath = primaryDir;
  const folderName = path.basename(folderPath) || inferProjectName(folderPath);
  const projectName = inferProjectName(folderPath, folderName);
  return {
    projectKey: `proj:${projectName.toLowerCase()}`,
    projectName,
    folderKey: `dir:${folderPath.toLowerCase()}`,
    folderName,
    folderPath,
  };
}

/**
 * Extracts workspace project & folder metadata from an Antigravity `transcript.jsonl`.
 * Scans up to 150 lines from the tail (and head if needed) without loading huge files.
 * @param {string} transcriptPath
 */
export function detectWorkspaceFromTranscript(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return resolveWorkspaceFromPaths([]);
  }
  try {
    const st = fs.statSync(transcriptPath);
    const MAX_READ = 65536;
    let raw = '';
    if (st.size <= MAX_READ) {
      raw = fs.readFileSync(transcriptPath, 'utf8');
    } else {
      const fd = fs.openSync(transcriptPath, 'r');
      try {
        const buf = Buffer.alloc(MAX_READ);
        const bytes = fs.readSync(fd, buf, 0, MAX_READ, Math.max(0, st.size - MAX_READ));
        raw = buf.toString('utf8', 0, bytes);
      } finally {
        fs.closeSync(fd);
      }
    }

    const candidates = [];
    const lines = raw.split('\n');
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      const line = lines[i].trim();
      if (!line || !line.startsWith('{')) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      const calls = Array.isArray(obj?.tool_calls) ? obj.tool_calls : [];
      for (const tc of calls) {
        const args = tc?.args;
        if (!args || typeof args !== 'object') continue;
        for (const k of PATH_ARG_KEYS) {
          const v = args[k];
          if (typeof v === 'string' && v.trim()) {
            candidates.push(v.trim());
          }
        }
      }
      if (candidates.length >= 20) break;
    }

    return resolveWorkspaceFromPaths(candidates);
  } catch {
    return resolveWorkspaceFromPaths([]);
  }
}
