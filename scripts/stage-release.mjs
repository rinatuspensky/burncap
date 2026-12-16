#!/usr/bin/env node
/**
 * BurnCap Release Stager (`npm run release:stage`)
 *
 * Exports a clean, verified public build from the local working plugin folder
 * into a separate release directory (default: ~/burncap-release) using a strict
 * allowlist, runs tests, checks for personal-path leaks and i18n key parity.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_ROOT = path.resolve(__dirname, '..');

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const OUT_ROOT = path.resolve(
  (outIdx !== -1 && args[outIdx + 1]) ||
    process.env.BURNCAP_RELEASE_DIR ||
    path.join(os.homedir(), 'burncap-release'),
);
const SKIP_TESTS = args.includes('--skip-tests');

const ALLOWLIST_FILES = [
  'plugin.json',
  'hooks.json',
  'package.json',
  'LICENSE',
  'README.md',
  'README.ru.md',
  'README.es.md',
  '.gitignore',
];

const ALLOWLIST_DIRS = [
  'assets',
  'bin',
  'core',
  'adapters',
  'hooks',
  'sidecars/hud',
  'skills',
  '.github',
];

const FORBIDDEN_NAMES = new Set([
  'settings.json',
  '.DS_Store',
  'Thumbs.db',
  'node_modules',
  '.git',
  '.codebase-memory',
  '.serena',
  'scratch',
]);

const LEAK_PATTERNS = [
  /C:\\Users\\Rinat/i,
  /C:\/Users\/Rinat/i,
  /\/Users\/rinat/i,
  /\/home\/rinat/i,
];

const TEXT_EXTS = new Set(['.js', '.mjs', '.json', '.md', '.html', '.css', '.svg', '.yml', '.yaml', '.txt']);

function runTests() {
  if (SKIP_TESTS) {
    console.log('⏭  Skipping tests (--skip-tests)');
    return;
  }
  console.log('1/4 Running test suite...');
  const pkg = JSON.parse(fs.readFileSync(path.join(SRC_ROOT, 'package.json'), 'utf8'));
  const testScript = String(pkg.scripts?.test || '');
  const testFiles = testScript.match(/tests\/[\w.-]+\.mjs/g) || [];
  if (testFiles.length === 0) {
    throw new Error('No test files found in package.json scripts.test');
  }
  execFileSync(process.execPath, ['--test', '--test-concurrency=4', ...testFiles], {
    cwd: SRC_ROOT,
    stdio: 'inherit',
  });
}

async function checkI18nParity() {
  console.log('2/4 Checking HUD i18n key parity (ru / en / es)...');
  const jsDir = path.join(SRC_ROOT, 'sidecars', 'hud', 'assets', 'js');
  const [{ RU_DICT }, { EN_DICT }, { ES_DICT }] = await Promise.all([
    import(pathToFileURL(path.join(jsDir, 'i18n-ru.js')).href),
    import(pathToFileURL(path.join(jsDir, 'i18n-en.js')).href),
    import(pathToFileURL(path.join(jsDir, 'i18n-es.js')).href),
  ]);
  const ruKeys = new Set(Object.keys(RU_DICT));
  const checks = [
    ['en', new Set(Object.keys(EN_DICT))],
    ['es', new Set(Object.keys(ES_DICT))],
  ];
  const problems = [];
  for (const [lang, keys] of checks) {
    for (const k of ruKeys) {
      if (!keys.has(k)) problems.push(`Missing key "${k}" in i18n-${lang}.js`);
    }
    for (const k of keys) {
      if (!ruKeys.has(k)) problems.push(`Extra key "${k}" in i18n-${lang}.js (absent in i18n-ru.js)`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`i18n parity check failed:\n  - ${problems.join('\n  - ')}`);
  }
  console.log(`    ✓ All ${ruKeys.size} HUD i18n keys match across ru / en / es`);
}

function cleanOutDirPreservingGit(dir) {
  fs.mkdirSync(dir, { recursive: true });
  for (const entry of fs.readdirSync(dir)) {
    if (entry === '.git') continue;
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  }
}

function copyTreeFiltered(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (FORBIDDEN_NAMES.has(entry) || entry.endsWith('.tmp') || entry.endsWith('.log')) continue;
      copyTreeFiltered(path.join(src, entry), path.join(dst, entry));
    }
    return;
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

function scanLeaksAndJson(dir, relBase = '') {
  const leaks = [];
  for (const entry of fs.readdirSync(dir)) {
    if (entry === '.git') continue;
    const full = path.join(dir, entry);
    const rel = relBase ? `${relBase}/${entry}` : entry;
    const stat = fs.statSync(full);
    if (stat.isDirectory()) {
      leaks.push(...scanLeaksAndJson(full, rel));
      continue;
    }
    if (entry === 'settings.json') {
      leaks.push(`Forbidden personal file exported: ${rel}`);
      continue;
    }
    const ext = path.extname(entry).toLowerCase();
    if (!TEXT_EXTS.has(ext)) continue;
    const text = fs.readFileSync(full, 'utf8');
    if (ext === '.json') {
      try {
        JSON.parse(text);
      } catch (err) {
        leaks.push(`Invalid JSON in ${rel}: ${err.message}`);
      }
    }
    for (const re of LEAK_PATTERNS) {
      if (re.test(text)) {
        leaks.push(`Personal path leak (${re}) in ${rel}`);
      }
    }
  }
  return leaks;
}

async function main() {
  if (path.resolve(OUT_ROOT) === path.resolve(SRC_ROOT)) {
    throw new Error('Release output directory must differ from source directory');
  }

  runTests();
  await checkI18nParity();

  console.log(`3/4 Copying clean release files to: ${OUT_ROOT}`);
  cleanOutDirPreservingGit(OUT_ROOT);

  for (const relFile of ALLOWLIST_FILES) {
    const src = path.join(SRC_ROOT, relFile);
    if (!fs.existsSync(src)) throw new Error(`Required release file missing: ${relFile}`);
    copyTreeFiltered(src, path.join(OUT_ROOT, relFile));
  }
  for (const relDir of ALLOWLIST_DIRS) {
    const src = path.join(SRC_ROOT, relDir);
    if (!fs.existsSync(src)) throw new Error(`Required release directory missing: ${relDir}`);
    copyTreeFiltered(src, path.join(OUT_ROOT, relDir));
  }

  console.log('4/4 Auditing staged release for leaks and invalid JSON...');
  const leaks = scanLeaksAndJson(OUT_ROOT);
  if (leaks.length > 0) {
    throw new Error(`Release audit FAILED:\n  - ${leaks.join('\n  - ')}`);
  }
  console.log('    ✓ 0 personal path leaks, 0 forbidden files, all JSON valid');

  if (fs.existsSync(path.join(OUT_ROOT, '.git'))) {
    console.log('\nGit status in release repo:');
    execFileSync('git', ['status', '-s'], { cwd: OUT_ROOT, stdio: 'inherit' });
  } else {
    console.log('\nRelease folder is ready! Initialize GitHub repo once with:');
    console.log(`  cd "${OUT_ROOT}"`);
    console.log('  git init -b main');
    console.log('  git remote add origin https://github.com/rinatuspensky/burncap.git');
    console.log('  git add . && git commit -m "chore(release): BurnCap v1.0.0" && git push -u origin main');
  }
}

main().catch((err) => {
  console.error(`\n❌ ${err.message}`);
  process.exit(1);
});
