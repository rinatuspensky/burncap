/**
 * BurnCap Multi-Platform AI-Ignore Engine.
 * Scans a project repository for heavy files that waste LLM tokens (lockfiles, minified bundles,
 * huge SVGs/dumps/logs) and generates/updates platform-specific ignore rules across AI coding tools.
 *
 * Adding a future AI coding platform only requires adding one declarative entry to AI_IGNORE_PLATFORMS.
 */
import fs from 'node:fs';
import path from 'node:path';

export const MANAGED_START = '# >>> BurnCap AI-Ignore (managed) >>>';
export const MANAGED_END = '# <<< BurnCap AI-Ignore <<<';

/**
 * Declarative registry of supported AI coding platforms and their native ignore mechanisms.
 * Format types:
 *  - 'ignorefile': gitignore-style line-based file (managed via BurnCap block)
 *  - 'claude_settings_deny': JSON settings file with `permissions.deny: ["Read(<pattern>)"]`
 */
export const AI_IGNORE_PLATFORMS = Object.freeze([
  Object.freeze({
    id: 'antigravity',
    label: 'Antigravity / Gemini',
    relPath: '.aiexclude',
    format: 'ignorefile',
    detectPaths: ['.aiexclude', '.gemini', '.agent'],
    defaultSelected: true,
  }),
  Object.freeze({
    id: 'claude_code',
    label: 'Claude Code',
    relPath: '.claude/settings.json',
    format: 'claude_settings_deny',
    detectPaths: ['.claude', 'CLAUDE.md'],
    defaultSelected: true,
  }),
  Object.freeze({
    id: 'cursor',
    label: 'Cursor',
    relPath: '.cursorignore',
    format: 'ignorefile',
    detectPaths: ['.cursorignore', '.cursor', '.cursorrules'],
    defaultSelected: true,
  }),
  Object.freeze({
    id: 'gemini_cli',
    label: 'Gemini CLI',
    relPath: '.geminiignore',
    format: 'ignorefile',
    detectPaths: ['.geminiignore', 'GEMINI.md'],
    defaultSelected: false,
  }),
  Object.freeze({
    id: 'windsurf',
    label: 'Windsurf',
    relPath: '.codeiumignore',
    format: 'ignorefile',
    detectPaths: ['.codeiumignore', '.windsurf', '.windsurfrules'],
    defaultSelected: false,
  }),
  Object.freeze({
    id: 'cline',
    label: 'Cline',
    relPath: '.clineignore',
    format: 'ignorefile',
    detectPaths: ['.clineignore', '.clinerules'],
    defaultSelected: false,
  }),
  Object.freeze({
    id: 'roo_code',
    label: 'Roo Code',
    relPath: '.rooignore',
    format: 'ignorefile',
    detectPaths: ['.rooignore', '.roorules', '.roo'],
    defaultSelected: false,
  }),
  Object.freeze({
    id: 'aider',
    label: 'Aider',
    relPath: '.aiderignore',
    format: 'ignorefile',
    detectPaths: ['.aiderignore', '.aider.conf.yml'],
    defaultSelected: false,
  }),
]);

const SKIP_DIRS = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'dist',
  'build',
  'out',
  'target',
  'vendor',
  '.cache',
  '.idea',
  '.vscode',
  '.gradle',
  'coverage',
  '.turbo',
]);

const LOCKFILE_NAMES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'composer.lock',
  'cargo.lock',
  'poetry.lock',
  'uv.lock',
  'gemfile.lock',
  'pipfile.lock',
  'bun.lock',
  'bun.lockb',
]);

const BINARY_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.bmp', '.tiff',
  '.mp4', '.mov', '.avi', '.mkv', '.webm', '.mp3', '.wav', '.ogg', '.flac',
  '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar', '.br', '.zst',
  '.woff', '.woff2', '.ttf', '.otf', '.eot',
  '.exe', '.dll', '.so', '.dylib', '.bin', '.wasm', '.pyc', '.class', '.jar',
  '.sqlite', '.db', '.pdf', '.psd', '.ai', '.fig',
]);

const DATA_DUMP_EXTS = new Set([
  '.json', '.csv', '.tsv', '.sql', '.xml', '.ndjson', '.jsonl', '.log', '.har', '.dump', '.snap',
]);

const SOURCE_CODE_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.php', '.go', '.rs', '.java', '.kt',
  '.cs', '.cpp', '.c', '.h', '.hpp', '.rb', '.swift', '.dart', '.vue', '.svelte', '.html', '.css', '.scss',
]);

/**
 * Validates that a project root path exists, is a directory, and is not a filesystem root.
 * @param {string} rawPath
 * @returns {{ ok: true, resolved: string } | { ok: false, error: string }}
 */
export function validateProjectRoot(rawPath) {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) return { ok: false, error: 'empty_project_root' };
  const resolved = path.resolve(trimmed);
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) {
    return { ok: false, error: 'filesystem_root_not_allowed' };
  }
  try {
    const st = fs.statSync(resolved);
    if (!st.isDirectory()) return { ok: false, error: 'not_a_directory' };
    return { ok: true, resolved };
  } catch {
    return { ok: false, error: 'directory_not_found' };
  }
}

/**
 * Normalizes and validates a relative ignore pattern (POSIX slashes, no traversal, no control chars).
 * @param {string} raw
 * @returns {string | null}
 */
export function sanitizeIgnorePattern(raw) {
  if (typeof raw !== 'string') return null;
  if (/[\r\n\0]/.test(raw)) return null;
  let p = raw.trim().replace(/\\/g, '/');
  p = p.replace(/^\.\//, '').replace(/^\/+/, '');
  if (!p || p.length > 300) return null;
  if (p.split('/').some((seg) => seg === '..')) return null;
  return p;
}

/**
 * Classifies a candidate file by waste category and whether it is safe to recommend hiding by default.
 * @param {string} relPosix
 * @param {number} bytes
 * @param {number} minSizeBytes
 * @returns {{ category: string, recommended: boolean } | null}
 */
export function classifyHeavyFile(relPosix, bytes, minSizeBytes = 50 * 1024) {
  const base = path.posix.basename(relPosix);
  const lowerBase = base.toLowerCase();
  const ext = path.posix.extname(lowerBase);

  if (LOCKFILE_NAMES.has(lowerBase)) {
    return bytes >= 10 * 1024 ? { category: 'lockfile', recommended: true } : null;
  }
  if (BINARY_EXTS.has(ext)) return null;

  if (
    lowerBase.endsWith('.min.js') ||
    lowerBase.endsWith('.min.css') ||
    lowerBase.endsWith('.bundle.js') ||
    lowerBase.endsWith('.chunk.js') ||
    lowerBase.endsWith('.js.map') ||
    lowerBase.endsWith('.css.map')
  ) {
    return bytes >= Math.min(minSizeBytes, 25 * 1024)
      ? { category: 'minified', recommended: true }
      : null;
  }

  if (
    lowerBase.endsWith('.pb.go') ||
    lowerBase.endsWith('.pb.ts') ||
    lowerBase.endsWith('.g.dart') ||
    lowerBase.includes('.generated.')
  ) {
    return bytes >= minSizeBytes ? { category: 'generated', recommended: true } : null;
  }

  if (ext === '.svg' && bytes >= minSizeBytes) {
    return { category: 'vector_asset', recommended: true };
  }

  if (DATA_DUMP_EXTS.has(ext) && bytes >= minSizeBytes) {
    return { category: 'data_dump', recommended: true };
  }

  // Regular source code files: surface only when genuinely huge (>= max(minSize, 80 KB)),
  // and keep unchecked by default so the user explicitly decides.
  const largeTextThreshold = Math.max(minSizeBytes, 80 * 1024);
  if (bytes >= largeTextThreshold) {
    return {
      category: SOURCE_CODE_EXTS.has(ext) ? 'large_source' : 'large_text',
      recommended: !SOURCE_CODE_EXTS.has(ext),
    };
  }
  return null;
}

/**
 * Reads currently ignored patterns for a given platform inside projectRoot.
 * @param {string} projectRoot
 * @param {{ id: string, relPath: string, format: string }} platform
 * @returns {{ exists: boolean, patterns: Set<string>, managedPatterns: string[] }}
 */
export function readPlatformIgnoredPatterns(projectRoot, platform) {
  const fullPath = path.join(projectRoot, platform.relPath);
  const patterns = new Set();
  const managedPatterns = [];
  if (!fs.existsSync(fullPath)) {
    return { exists: false, patterns, managedPatterns };
  }
  try {
    const raw = fs.readFileSync(fullPath, 'utf8');
    if (platform.format === 'claude_settings_deny') {
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      const deny = Array.isArray(parsed?.permissions?.deny) ? parsed.permissions.deny : [];
      for (const rule of deny) {
        const m = String(rule || '').match(/^Read\((.+)\)$/);
        if (m) {
          const clean = sanitizeIgnorePattern(m[1]);
          if (clean) patterns.add(clean);
        }
      }
      return { exists: true, patterns, managedPatterns };
    }

    let inManaged = false;
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (trimmed === MANAGED_START) { inManaged = true; continue; }
      if (trimmed === MANAGED_END) { inManaged = false; continue; }
      if (!trimmed || trimmed.startsWith('#')) continue;
      const clean = sanitizeIgnorePattern(trimmed);
      if (!clean) continue;
      patterns.add(clean);
      if (inManaged) managedPatterns.push(clean);
    }
    return { exists: true, patterns, managedPatterns };
  } catch {
    return { exists: true, patterns, managedPatterns };
  }
}

/**
 * Scans a repository for heavy files that inflate AI agent context windows.
 * @param {string} projectRoot
 * @param {{ minSizeKb?: number, maxDepth?: number, maxScannedFiles?: number, limit?: number, platforms?: readonly object[] }} [opts]
 */
export function scanProjectHeavyFiles(projectRoot, opts = {}) {
  const valid = validateProjectRoot(projectRoot);
  if (!valid.ok) return { ok: false, error: valid.error };

  const root = valid.resolved;
  const minSizeKb = Math.max(10, Math.min(2000, Number(opts.minSizeKb) || 50));
  const minSizeBytes = minSizeKb * 1024;
  const maxDepth = Math.max(1, Math.min(12, Number(opts.maxDepth) || 6));
  const maxScannedFiles = Math.max(100, Math.min(25000, Number(opts.maxScannedFiles) || 8000));
  const limit = Math.max(5, Math.min(200, Number(opts.limit) || 50));
  const registry = Array.isArray(opts.platforms) && opts.platforms.length > 0 ? opts.platforms : AI_IGNORE_PLATFORMS;

  const platformStates = registry.map((p) => {
    const state = readPlatformIgnoredPatterns(root, p);
    const detected = state.exists || (p.detectPaths || []).some((rel) => fs.existsSync(path.join(root, rel)));
    return {
      id: p.id,
      label: p.label,
      relPath: p.relPath,
      format: p.format,
      exists: state.exists,
      detected,
      defaultSelected: detected || Boolean(p.defaultSelected),
      existingCount: state.patterns.size,
      _patterns: state.patterns,
    };
  });

  const files = [];
  let scannedFiles = 0;
  let truncated = false;

  const walk = (dir, relDir, depth) => {
    if (depth > maxDepth || scannedFiles >= maxScannedFiles) {
      if (scannedFiles >= maxScannedFiles) truncated = true;
      return;
    }
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (scannedFiles >= maxScannedFiles) {
        truncated = true;
        break;
      }
      const name = entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(name) || SKIP_DIRS.has(name.toLowerCase())) continue;
        walk(path.join(dir, name), relDir ? `${relDir}/${name}` : name, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      scannedFiles += 1;

      const relPosix = relDir ? `${relDir}/${name}` : name;
      let bytes = 0;
      try {
        bytes = fs.statSync(path.join(dir, name)).size;
      } catch {
        continue;
      }
      const classified = classifyHeavyFile(relPosix, bytes, minSizeBytes);
      if (!classified) continue;

      const ignoredIn = platformStates
        .filter((ps) => ps._patterns.has(relPosix))
        .map((ps) => ps.id);

      files.push({
        relPath: relPosix,
        bytes,
        sizeKb: Math.round((bytes / 1024) * 10) / 10,
        estTokens: Math.round(bytes / 4),
        category: classified.category,
        recommended: classified.recommended,
        ignoredIn,
      });
    }
  };

  walk(root, '', 0);
  files.sort((a, b) => b.bytes - a.bytes);
  const topFiles = files.slice(0, limit);
  const totalBytes = topFiles.reduce((sum, f) => sum + f.bytes, 0);
  const totalEstTokens = topFiles.reduce((sum, f) => sum + f.estTokens, 0);

  return {
    ok: true,
    projectRoot: root,
    minSizeKb,
    scannedFiles,
    truncated,
    totalFound: files.length,
    totalSizeKb: Math.round((totalBytes / 1024) * 10) / 10,
    totalEstTokens,
    files: topFiles,
    platforms: platformStates.map(({ _patterns, ...pub }) => pub),
  };
}

/**
 * Pure helper: merges patterns into a gitignore-style text using an idempotent BurnCap managed block.
 * @param {string} existingContent
 * @param {string[]} patterns
 * @returns {{ nextContent: string, addedCount: number, changed: boolean }}
 */
export function mergeIgnoreFileContent(existingContent, patterns) {
  const eol = existingContent.includes('\r\n') ? '\r\n' : '\n';
  const lines = existingContent ? existingContent.split(/\r?\n/) : [];
  const startIdx = lines.findIndex((l) => l.trim() === MANAGED_START);
  const endIdx = startIdx >= 0 ? lines.findIndex((l, i) => i > startIdx && l.trim() === MANAGED_END) : -1;

  const beforeLines = startIdx >= 0 && endIdx > startIdx ? lines.slice(0, startIdx) : lines;
  const afterLines = startIdx >= 0 && endIdx > startIdx ? lines.slice(endIdx + 1) : [];
  const prevManaged =
    startIdx >= 0 && endIdx > startIdx
      ? lines.slice(startIdx + 1, endIdx).map((l) => sanitizeIgnorePattern(l)).filter(Boolean)
      : [];

  const userPatterns = new Set();
  for (const l of [...beforeLines, ...afterLines]) {
    const t = l.trim();
    if (!t || t.startsWith('#')) continue;
    const clean = sanitizeIgnorePattern(t);
    if (clean) userPatterns.add(clean);
  }

  const uniqueNew = [];
  const seen = new Set();
  for (const p of [...prevManaged, ...patterns]) {
    const clean = sanitizeIgnorePattern(p);
    if (!clean || seen.has(clean) || userPatterns.has(clean)) continue;
    seen.add(clean);
    uniqueNew.push(clean);
  }

  const prevSet = new Set([...prevManaged, ...userPatterns]);
  const addedCount = patterns.filter((p) => !prevSet.has(p)).length;

  const trimTrailingEmpty = (arr) => {
    const copy = [...arr];
    while (copy.length > 0 && copy[copy.length - 1].trim() === '') copy.pop();
    return copy;
  };
  const trimLeadingEmpty = (arr) => {
    const copy = [...arr];
    while (copy.length > 0 && copy[0].trim() === '') copy.shift();
    return copy;
  };

  const head = trimTrailingEmpty(beforeLines);
  const tail = trimLeadingEmpty(afterLines);
  const block = [MANAGED_START, ...uniqueNew, MANAGED_END];

  const outLines = [];
  if (head.length > 0) outLines.push(...head, '');
  outLines.push(...block);
  if (tail.length > 0) outLines.push('', ...tail);

  const nextContent = `${outLines.join(eol)}${eol}`;
  const changed = nextContent !== existingContent;
  return { nextContent, addedCount, changed };
}

/**
 * Pure helper: merges Read(<pattern>) deny rules into a Claude Code settings.json object.
 * @param {string} existingRaw
 * @param {string[]} patterns
 * @returns {{ ok: true, nextContent: string, addedCount: number, changed: boolean } | { ok: false, error: string }}
 */
export function mergeClaudeSettingsContent(existingRaw, patterns) {
  let obj = {};
  if (existingRaw && existingRaw.trim()) {
    try {
      obj = JSON.parse(existingRaw.replace(/^\uFEFF/, ''));
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return { ok: false, error: 'invalid_claude_settings_json' };
      }
    } catch {
      return { ok: false, error: 'invalid_claude_settings_json' };
    }
  }
  const perms = obj.permissions && typeof obj.permissions === 'object' && !Array.isArray(obj.permissions)
    ? { ...obj.permissions }
    : {};
  const deny = Array.isArray(perms.deny) ? [...perms.deny] : [];
  const existingSet = new Set(deny.map((x) => String(x || '').trim()));

  let addedCount = 0;
  for (const p of patterns) {
    const rule = `Read(${p})`;
    if (!existingSet.has(rule)) {
      deny.push(rule);
      existingSet.add(rule);
      addedCount += 1;
    }
  }
  perms.deny = deny;
  const nextObj = { ...obj, permissions: perms };
  const nextContent = `${JSON.stringify(nextObj, null, 2)}\n`;
  return { ok: true, nextContent, addedCount, changed: addedCount > 0 || !existingRaw.trim() };
}

/**
 * Applies selected ignore patterns across one or more target AI platforms safely (with one-time .bak backups).
 * @param {{ projectRoot: string, patterns: string[], platformIds: string[], createBackup?: boolean, platforms?: readonly object[] }} input
 */
export function applyAiIgnore(input) {
  const valid = validateProjectRoot(input?.projectRoot);
  if (!valid.ok) return { ok: false, error: valid.error };
  const root = valid.resolved;

  const rawPatterns = Array.isArray(input?.patterns) ? input.patterns : [];
  const patterns = [];
  const seen = new Set();
  for (const raw of rawPatterns) {
    const clean = sanitizeIgnorePattern(raw);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      patterns.push(clean);
    }
  }
  if (patterns.length === 0) return { ok: false, error: 'no_valid_patterns' };

  const registry = Array.isArray(input?.platforms) && input.platforms.length > 0 ? input.platforms : AI_IGNORE_PLATFORMS;
  const byId = new Map(registry.map((p) => [p.id, p]));
  const requestedIds = Array.isArray(input?.platformIds) && input.platformIds.length > 0
    ? input.platformIds
    : ['antigravity', 'claude_code', 'cursor'];
  const createBackup = input?.createBackup !== false;

  const results = [];
  for (const id of requestedIds) {
    const platform = byId.get(id);
    if (!platform) {
      results.push({ platformId: id, status: 'error', error: 'unknown_platform' });
      continue;
    }
    const targetPath = path.resolve(root, platform.relPath);
    if (!targetPath.startsWith(root + path.sep)) {
      results.push({ platformId: id, relPath: platform.relPath, status: 'error', error: 'path_escape_blocked' });
      continue;
    }

    const existed = fs.existsSync(targetPath);
    const existingRaw = existed ? fs.readFileSync(targetPath, 'utf8') : '';
    let nextContent = '';
    let addedCount = 0;
    let changed = false;

    if (platform.format === 'claude_settings_deny') {
      const merged = mergeClaudeSettingsContent(existingRaw, patterns);
      if (!merged.ok) {
        results.push({ platformId: id, relPath: platform.relPath, status: 'error', error: merged.error });
        continue;
      }
      nextContent = merged.nextContent;
      addedCount = merged.addedCount;
      changed = merged.changed;
    } else {
      const merged = mergeIgnoreFileContent(existingRaw, patterns);
      nextContent = merged.nextContent;
      addedCount = merged.addedCount;
      changed = merged.changed;
    }

    if (!changed) {
      results.push({
        platformId: id,
        label: platform.label,
        relPath: platform.relPath,
        status: 'unchanged',
        addedCount: 0,
        backupPath: null,
      });
      continue;
    }

    let backupPath = null;
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      if (existed && createBackup) {
        const bak = `${targetPath}.burncap.bak`;
        if (!fs.existsSync(bak)) {
          fs.copyFileSync(targetPath, bak);
          backupPath = path.relative(root, bak).replace(/\\/g, '/');
        }
      }
      fs.writeFileSync(targetPath, nextContent, 'utf8');
      results.push({
        platformId: id,
        label: platform.label,
        relPath: platform.relPath,
        status: existed ? 'updated' : 'created',
        addedCount,
        backupPath,
      });
    } catch (err) {
      results.push({
        platformId: id,
        label: platform.label,
        relPath: platform.relPath,
        status: 'error',
        error: String(err?.message || 'write_failed'),
      });
    }
  }

  return {
    ok: results.some((r) => r.status !== 'error'),
    projectRoot: root,
    totalPatterns: patterns.length,
    results,
  };
}

/**
 * Walks upward from a file/dir path to find the nearest git repository root (or returns the dir).
 * @param {string} startPath
 * @returns {string}
 */
export function findNearestGitRoot(startPath) {
  if (!startPath) return '';
  let cur = path.resolve(startPath);
  try {
    if (fs.existsSync(cur) && fs.statSync(cur).isFile()) {
      cur = path.dirname(cur);
    }
  } catch {
    return '';
  }
  for (let i = 0; i < 8; i += 1) {
    if (fs.existsSync(path.join(cur, '.git'))) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return '';
}

/**
 * Best-effort auto-detection of the active project root from recent Antigravity transcript tool calls.
 * @param {string} transcriptPath
 * @returns {string}
 */
export function detectProjectRootFromTranscript(transcriptPath) {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return '';
  try {
    const raw = fs.readFileSync(transcriptPath, 'utf8');
    const lines = raw.split('\n');
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 120); i -= 1) {
      const line = lines[i].trim();
      if (!line) continue;
      let obj;
      try { obj = JSON.parse(line); } catch { continue; }
      const calls = Array.isArray(obj?.tool_calls) ? obj.tool_calls : [];
      for (const tc of calls) {
        const candidate = String(tc?.args?.Path || tc?.args?.path || tc?.args?.Cwd || '').replace(/^"|"$/g, '').trim();
        if (!candidate || candidate.includes('/brain/') || candidate.includes('\\brain\\')) continue;
        const gitRoot = findNearestGitRoot(candidate);
        if (gitRoot) return gitRoot;
      }
    }
  } catch {
    return '';
  }
  return '';
}
