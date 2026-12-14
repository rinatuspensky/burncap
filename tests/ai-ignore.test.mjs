import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AI_IGNORE_PLATFORMS,
  MANAGED_START,
  MANAGED_END,
  validateProjectRoot,
  sanitizeIgnorePattern,
  scanProjectHeavyFiles,
  applyAiIgnore,
  findNearestGitRoot,
} from '../core/ai-ignore.mjs';
import { createHudServer } from '../sidecars/hud/server.mjs';

function mkTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-ai-ignore-'));
  fs.mkdirSync(path.join(dir, '.git'));
  fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });

  // Heavy files that should be detected
  fs.writeFileSync(path.join(dir, 'package-lock.json'), 'x'.repeat(25 * 1024));
  fs.writeFileSync(path.join(dir, 'public', 'hero.svg'), '<svg>' + 'a'.repeat(60 * 1024) + '</svg>');
  fs.writeFileSync(path.join(dir, 'public', 'app.min.js'), 'var a=1;'.repeat(5000));
  fs.writeFileSync(path.join(dir, 'src', 'huge-module.js'), '// code\n'.repeat(12000));

  // Files that must be skipped (node_modules, binary png, small source)
  fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'big.json'), 'z'.repeat(100 * 1024));
  fs.writeFileSync(path.join(dir, 'public', 'photo.png'), Buffer.alloc(120 * 1024, 1));
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), 'console.log("ok");\n');
  return dir;
}

test('sanitizeIgnorePattern normalizes slashes and blocks traversal/control chars', () => {
  assert.equal(sanitizeIgnorePattern('public\\hero.svg'), 'public/hero.svg');
  assert.equal(sanitizeIgnorePattern('./package-lock.json'), 'package-lock.json');
  assert.equal(sanitizeIgnorePattern('../secrets.env'), null);
  assert.equal(sanitizeIgnorePattern('foo/../../bar'), null);
  assert.equal(sanitizeIgnorePattern('ok.json\ninjected'), null);
  assert.equal(sanitizeIgnorePattern('   '), null);
});

test('validateProjectRoot rejects filesystem root and nonexistent dirs', () => {
  const root = path.parse(os.tmpdir()).root;
  assert.equal(validateProjectRoot(root).ok, false);
  assert.equal(validateProjectRoot(path.join(os.tmpdir(), 'definitely-missing-dir-999999')).ok, false);
});

test('scanProjectHeavyFiles finds heavy repo files, skips node_modules and binaries', () => {
  const dir = mkTempRepo();
  try {
    const res = scanProjectHeavyFiles(dir, { minSizeKb: 50 });
    assert.equal(res.ok, true);
    const rels = res.files.map((f) => f.relPath);
    assert.ok(rels.includes('package-lock.json'));
    assert.ok(rels.includes('public/hero.svg'));
    assert.ok(rels.includes('public/app.min.js'));
    assert.ok(rels.includes('src/huge-module.js'));
    assert.equal(rels.some((r) => r.includes('node_modules')), false);
    assert.equal(rels.includes('public/photo.png'), false);

    const lock = res.files.find((f) => f.relPath === 'package-lock.json');
    const src = res.files.find((f) => f.relPath === 'src/huge-module.js');
    assert.equal(lock.recommended, true);
    assert.equal(lock.category, 'lockfile');
    assert.equal(src.recommended, false);
    assert.equal(src.category, 'large_source');
    assert.ok(res.platforms.length >= AI_IGNORE_PLATFORMS.length);
    assert.equal(findNearestGitRoot(path.join(dir, 'src', 'index.js')), dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('applyAiIgnore writes multi-platform ignores safely, preserves user rules, creates backup, and is idempotent', () => {
  const dir = mkTempRepo();
  try {
    // Pre-existing user files
    fs.writeFileSync(path.join(dir, '.aiexclude'), '# user rule\nsecrets/**\n', 'utf8');
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.claude', 'settings.json'),
      JSON.stringify({ env: { FOO: '1' }, permissions: { allow: ['Bash(git status)'], deny: ['Read(.env)'] } }, null, 2),
      'utf8',
    );

    const patterns = ['package-lock.json', 'public/hero.svg'];
    const first = applyAiIgnore({
      projectRoot: dir,
      patterns,
      platformIds: ['antigravity', 'claude_code', 'cursor', 'windsurf'],
    });
    assert.equal(first.ok, true);

    const agy = first.results.find((r) => r.platformId === 'antigravity');
    const cc = first.results.find((r) => r.platformId === 'claude_code');
    const cur = first.results.find((r) => r.platformId === 'cursor');
    const ws = first.results.find((r) => r.platformId === 'windsurf');

    assert.equal(agy.status, 'updated');
    assert.equal(agy.backupPath, '.aiexclude.burncap.bak');
    assert.equal(cc.status, 'updated');
    assert.equal(cc.backupPath, '.claude/settings.json.burncap.bak');
    assert.equal(cur.status, 'created');
    assert.equal(ws.status, 'created');

    // Verify existing user content preserved
    const aiExText = fs.readFileSync(path.join(dir, '.aiexclude'), 'utf8');
    assert.ok(aiExText.includes('secrets/**'));
    assert.ok(aiExText.includes(MANAGED_START));
    assert.ok(aiExText.includes('package-lock.json'));
    assert.ok(aiExText.includes(MANAGED_END));

    const claudeJson = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'));
    assert.equal(claudeJson.env.FOO, '1');
    assert.deepEqual(claudeJson.permissions.allow, ['Bash(git status)']);
    assert.ok(claudeJson.permissions.deny.includes('Read(.env)'));
    assert.ok(claudeJson.permissions.deny.includes('Read(package-lock.json)'));
    assert.ok(claudeJson.permissions.deny.includes('Read(public/hero.svg)'));

    // Re-running with same patterns must be a clean no-op
    const second = applyAiIgnore({
      projectRoot: dir,
      patterns,
      platformIds: ['antigravity', 'claude_code', 'cursor'],
    });
    for (const r of second.results) {
      assert.equal(r.status, 'unchanged');
      assert.equal(r.addedCount, 0);
    }

    // Re-scanning now marks files as ignored in all 4 platforms
    const rescan = scanProjectHeavyFiles(dir, { minSizeKb: 50 });
    const lock = rescan.files.find((f) => f.relPath === 'package-lock.json');
    assert.ok(lock.ignoredIn.includes('antigravity'));
    assert.ok(lock.ignoredIn.includes('claude_code'));
    assert.ok(lock.ignoredIn.includes('cursor'));
    assert.ok(lock.ignoredIn.includes('windsurf'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('applyAiIgnore supports future custom platforms via registry and never clobbers invalid JSON', () => {
  const dir = mkTempRepo();
  try {
    fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), '{ broken json', 'utf8');

    const customPlatforms = [
      ...AI_IGNORE_PLATFORMS,
      { id: 'future_ide', label: 'Future IDE', relPath: '.futureignore', format: 'ignorefile' },
    ];
    const res = applyAiIgnore({
      projectRoot: dir,
      patterns: ['package-lock.json'],
      platformIds: ['claude_code', 'future_ide'],
      platforms: customPlatforms,
    });
    const cc = res.results.find((r) => r.platformId === 'claude_code');
    const fut = res.results.find((r) => r.platformId === 'future_ide');
    assert.equal(cc.status, 'error');
    assert.equal(cc.error, 'invalid_claude_settings_json');
    assert.equal(fs.readFileSync(path.join(dir, '.claude', 'settings.json'), 'utf8'), '{ broken json');
    assert.equal(fut.status, 'created');
    assert.ok(fs.readFileSync(path.join(dir, '.futureignore'), 'utf8').includes('package-lock.json'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('HUD server /api/ai-ignore/scan and /api/ai-ignore/apply work end-to-end', async () => {
  const dir = mkTempRepo();
  const server = createHudServer({ port: 0, allowNoAuth: true, defaultProjectRoot: dir });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const scanRes = await fetch(`${base}/api/ai-ignore/scan?path=${encodeURIComponent(dir)}`);
    assert.equal(scanRes.status, 200);
    const scanData = await scanRes.json();
    assert.equal(scanData.ok, true);
    assert.ok(scanData.files.some((f) => f.relPath === 'package-lock.json'));

    const applyRes = await fetch(`${base}/api/ai-ignore/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectRoot: dir,
        patterns: ['package-lock.json'],
        platformIds: ['antigravity', 'claude_code'],
      }),
    });
    assert.equal(applyRes.status, 200);
    const applyData = await applyRes.json();
    assert.equal(applyData.ok, true);
    assert.equal(fs.existsSync(path.join(dir, '.aiexclude')), true);
    assert.equal(fs.existsSync(path.join(dir, '.claude', 'settings.json')), true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
