import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_SETTINGS,
  normalizeBurnCapSettings,
  normalizeLang,
  detectLangFromCommand,
  getLocalDateStr,
  getDict,
  getModelPricingInfo,
  evaluateSessionReset,
} from '../core/index.mjs';
import { createHudServer, isValidConvId, buildHandoffPrompt } from '../sidecars/hud/server.mjs';
import { RU_DICT } from '../sidecars/hud/assets/js/i18n-ru.js';
import { EN_DICT } from '../sidecars/hud/assets/js/i18n-en.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UI_HTML_PATH = path.resolve(__dirname, '..', 'sidecars', 'hud', 'ui.html');

test('core/settings: defaults to minimal uiMode and ru lang', () => {
  assert.equal(DEFAULT_SETTINGS.uiMode, 'minimal');
  assert.equal(DEFAULT_SETTINGS.lang, 'ru');
  assert.equal(DEFAULT_SETTINGS.chatWarningsEnabled, true);

  const norm = normalizeBurnCapSettings({ uiMode: 'invalid', lang: 'fr', chatWarningsEnabled: 'nope' });
  assert.equal(norm.uiMode, 'minimal');
  assert.equal(norm.lang, 'ru');
  assert.equal(norm.chatWarningsEnabled, true);

  const detailed = normalizeBurnCapSettings({ uiMode: 'detailed', lang: 'en-US', newChatThresholdM: 6.5, chatWarningsEnabled: false });
  assert.equal(detailed.uiMode, 'detailed');
  assert.equal(detailed.lang, 'en');
  assert.equal(detailed.newChatThresholdM, 6.5);
  assert.equal(detailed.chatWarningsEnabled, false);

  const clamped = normalizeBurnCapSettings({ newChatThresholdM: 999 });
  assert.equal(clamped.newChatThresholdM, 20);
});

test('core/session-reset: switches from /compact to new_chat at 4M tokens or 2+ compacts', () => {
  const fresh = evaluateSessionReset({ totalProcessed: 2_500_000, compactCount: 0 });
  assert.equal(fresh.shouldStartNewChat, false);
  assert.equal(fresh.action, 'compact');
  assert.equal(fresh.reason, 'none');

  const byTokens = evaluateSessionReset({ totalProcessed: 4_100_000, compactCount: 1 });
  assert.equal(byTokens.shouldStartNewChat, true);
  assert.equal(byTokens.action, 'new_chat');
  assert.equal(byTokens.reason, 'tokens');

  const byCompacts = evaluateSessionReset({ totalProcessed: 1_800_000, compactCount: 2 });
  assert.equal(byCompacts.shouldStartNewChat, true);
  assert.equal(byCompacts.action, 'new_chat');
  assert.equal(byCompacts.reason, 'compacts');

  const custom = evaluateSessionReset({ totalProcessed: 5_000_000, compactCount: 0, settings: { newChatThresholdM: 6 } });
  assert.equal(custom.shouldStartNewChat, false);
  assert.equal(custom.thresholdTokens, 6_000_000);
});

test('core/i18n: normalizes languages (ru/en/es) and local date', () => {
  assert.equal(normalizeLang('ru-RU'), 'ru');
  assert.equal(normalizeLang('en-GB'), 'en');
  assert.equal(normalizeLang('es-ES'), 'es');
  assert.equal(normalizeLang('es-MX'), 'es');
  assert.equal(normalizeLang('unknown'), 'ru');
  assert.equal(detectLangFromCommand('/цена'), 'ru');
  assert.equal(detectLangFromCommand('/cost'), 'en');
  assert.equal(detectLangFromCommand('/costo'), 'es');
  assert.equal(detectLangFromCommand('/coste hoy'), 'es');
  assert.match(getLocalDateStr(new Date(2026, 11, 11)), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(getDict('ru').locale, 'ru-RU');
  assert.equal(getDict('en').locale, 'en-US');
  assert.equal(getDict('es').locale, 'es-ES');
});

test('i18n: HUD dictionaries (ru/en/es) have full key parity and formatter outputs clean EN/ES', async () => {
  const { pathToFileURL } = await import('node:url');
  const jsDir = path.resolve(path.dirname(UI_HTML_PATH), 'assets', 'js');
  const [{ RU_DICT }, { EN_DICT }, { ES_DICT }] = await Promise.all([
    import(pathToFileURL(path.join(jsDir, 'i18n-ru.js')).href),
    import(pathToFileURL(path.join(jsDir, 'i18n-en.js')).href),
    import(pathToFileURL(path.join(jsDir, 'i18n-es.js')).href),
  ]);
  assert.deepEqual(Object.keys(EN_DICT).sort(), Object.keys(RU_DICT).sort());
  assert.deepEqual(Object.keys(ES_DICT).sort(), Object.keys(RU_DICT).sort());

  const { formatChatCard, detectUserTurnTriggers } = await import('../hooks/calc-chat-cost.mjs');
  const esTriggers = detectUserTurnTriggers('/costo hoy');
  assert.ok(esTriggers.some((t) => t.key === 'skill:cena:manual'));

  const sampleStats = {
    plannerSteps: 3,
    currentWindow: 25_000,
    stepMultiplier: 1.5,
    cacheHitRate: 80,
    isCodingMode: true,
    editedFilesCount: 2,
    substantialReplies: 2,
    commandsRun: 1,
    grandCost: 0.12,
    ownCost: 0.12,
    score: 92,
    grade: 'A',
    byModel: [{ label: 'Gemini 4 Neon', steps: 3, inp: 5000, cache: 20000, out: 1200, cost: 0.12, quotaKey: 'mid', quotaLabel: '🟡' }],
    subByModel: [],
    subagents: [],
    modelSwitches: 0,
    grandSteps: 3,
    grandInp: 5000,
    grandCache: 20000,
    grandOut: 1200,
    grandTotalTokens: 26200,
    routingSavingsUsd: 0,
    penalties: { pBloat: 0, pThrash: 0, pWindow: 2, pIdle: 0 },
    truncatedToolOutputs: 0,
    largeSpikeSteps: 0,
    errorSteps: 0,
    hookBlocks: 0,
    repeatedFileEdits: 0,
    flagshipRoutineSteps: 0,
    totalProcessed: 26200,
    compactCount: 0,
  };

  const enCard = formatChatCard(sampleStats, 'en');
  assert.match(enCard, /Session Receipt/);
  assert.doesNotMatch(enCard, /[А-Яа-яЁё]/, 'EN card must not contain Russian strings');

  const esCard = formatChatCard(sampleStats, 'es');
  assert.match(esCard, /Recibo del chat/);
  assert.doesNotMatch(esCard, /[А-Яа-яЁё]/, 'ES card must not contain Russian strings');
});

test('core/pricing: resolves x2 tier threshold by key or label, falls back to 150K for flat models', () => {
  const byLabel = getModelPricingInfo('Gemini 4 Neon (Med)', { flatRateThreshold: 150_000 });
  assert.equal(byLabel.tieredMultiplier > 1, true);
  assert.equal(byLabel.tieredThreshold, 200_000);

  const flat = getModelPricingInfo('unknown-flat-model', { flatRateThreshold: 150_000 });
  assert.equal(flat.tieredMultiplier <= 1 ? 150_000 : flat.tieredThreshold, 150_000);
});

test('ui.html: references external styles/app module, removes header clock, and renders speedometer cluster cleanly', async () => {
  const html = fs.readFileSync(UI_HTML_PATH, 'utf8');
  assert.match(html, /<link rel="stylesheet" href="\/assets\/styles\/base\.css"/);
  assert.match(html, /<script src="\/assets\/app\.bundle\.js" defer><\/script>/);
  assert.doesNotMatch(html, /id="sync-time"/, 'header must not render current clock time');
  assert.doesNotMatch(html, /class="pulse"/, 'header right pulse block must be removed');
  const { buildHudJsBundle } = await import('../sidecars/hud/assets-handler.mjs');
  const vm = await import('node:vm');
  const bundle = buildHudJsBundle(path.resolve(path.dirname(UI_HTML_PATH), 'assets'));
  assert.match(bundle, /\/\/ --- i18n-es\.js ---/);
  assert.match(bundle, /\/\/ --- outcome-widgets\.js ---/);
  assert.match(bundle, /function buildHeroClusterHtml\(/);
  assert.match(bundle, /function buildWindowSpeedometerHtml\(/);
  assert.match(bundle, /function fmtMillionsNum\(/);
  assert.match(bundle, /function resolveCardOrder\(/);
  assert.match(bundle, /function saveCardOrderFromDom\(/);
  assert.match(bundle, /function dragHandleHtml\(/);
  assert.match(html, /id="btn-reset-card-order"/);
  new vm.Script(bundle, { filename: 'app.bundle.js' });
  const jsDir = path.resolve(path.dirname(UI_HTML_PATH), 'assets', 'js');
  const { execFileSync } = await import('node:child_process');
  for (const file of fs.readdirSync(jsDir).filter((f) => f.endsWith('.js'))) {
    execFileSync(process.execPath, ['--check', path.join(jsDir, file)], { stdio: 'pipe' });
  }
});

test('server: security, CORS, convId validation, and settings persistence', async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-test-'));
  const tmpSettings = path.join(tmpDir, 'settings.json');
  const srv = createHudServer({ port: 0, settingsPath: tmpSettings, allowNoAuth: true, liveQuotaFetcher: async () => null });

  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const { port } = srv.address();
  const base = `http://127.0.0.1:${port}`;

  t.after(async () => {
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // /healthz + security headers (must NOT set X-Frame-Options, otherwise Antigravity sidecar iframe shows white screen)
  const hz = await fetch(`${base}/healthz`);
  assert.equal(hz.status, 200);
  assert.equal(hz.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(hz.headers.get('x-frame-options'), null);

  // Webview & local origins allowed for sidecar iframe; external origins rejected
  const webviewOrigin = await fetch(`${base}/healthz`, { headers: { Origin: 'vscode-webview://burncap-pane' } });
  assert.equal(webviewOrigin.status, 200);
  const badOrigin = await fetch(`${base}/healthz`, { headers: { Origin: 'https://evil.example' } });
  assert.equal(badOrigin.status, 403);

  // Invalid convId rejected (path traversal guard)
  assert.equal(isValidConvId('../etc/passwd'), false);
  assert.equal(isValidConvId('valid_conv-1234'), true);
  const badConv = await fetch(`${base}/api/chat?convId=..%2Fsecret`);
  assert.equal(badConv.status, 400);
  const badHandoff = await fetch(`${base}/api/handoff?convId=..%2Fsecret`);
  assert.equal(badHandoff.status, 400);

  // /api/settings GET & POST
  const s1 = await (await fetch(`${base}/api/settings`)).json();
  assert.equal(s1.settings.uiMode, 'minimal');
  assert.equal(s1.settings.lang, 'ru');

  const postRes = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uiMode: 'detailed',
      lang: 'en',
      cardOrder: {
        chat: ['limits', 'chat_hero', 'limits', '../bad', '<xss>'],
        today: ['top_chats', 'today_hero'],
      },
    }),
  });
  const s2 = await postRes.json();
  assert.equal(s2.ok, true);
  assert.equal(s2.settings.uiMode, 'detailed');
  assert.equal(s2.settings.lang, 'en');
  assert.deepEqual(s2.settings.cardOrder, {
    chat: ['limits', 'chat_hero'],
    today: ['top_chats', 'today_hero'],
  });

  // Expired 7d poolCalibration auto-rolls forward on /api/today and persists to settingsPath
  const expired7d = Date.now() - 3600 * 1000;
  const calRes = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      poolCalibration: {
        gemini: {
          '7d': { usedPct: 75, base: 500, resetAt: expired7d, calibratedAt: expired7d - 2 * 3600 * 1000 },
        },
      },
    }),
  });
  assert.equal((await calRes.json()).ok, true);

  const today = await (await fetch(`${base}/api/today`)).json();
  assert.ok(today.limits?.pools?.gemini?.['7d'], '/api/today must return resolved pools');
  assert.equal(today.limits.pools.gemini['7d'].resetAt, expired7d + 7 * 24 * 3600 * 1000);
  assert.equal(today.poolCalibration.gemini['7d'].resetAt, expired7d + 7 * 24 * 3600 * 1000);
  assert.ok(today.outcome && typeof today.outcome === 'object', '/api/today must return outcome');
  assert.equal(Number.isNaN(today.outcome.waste?.totalUsd), false);
  assert.equal(Number.isNaN(today.outcome.waste?.pct), false);
  assert.ok(today.period7d && today.period7d.label === '7d', '/api/today must return period7d');
  assert.ok(today.period7d.outcome && typeof today.period7d.outcome === 'object');
  assert.equal(Number.isNaN(today.period7d.outcome.waste?.totalUsd), false);
  assert.ok(Array.isArray(today.period7d.topChats));

  const chatRes = await (await fetch(`${base}/api/chat`)).json();
  assert.equal(chatRes.agent, 'antigravity');
  if (chatRes.stats) {
    assert.ok(chatRes.stats.outcome && typeof chatRes.stats.outcome === 'object', '/api/chat stats must include outcome');
    assert.equal(Number.isNaN(chatRes.stats.outcome.waste?.totalUsd), false);
  }
  assert.equal(today.period, 'today');
  assert.ok(Array.isArray(today.projects), '/api/today must return projects array');
  assert.ok(Array.isArray(today.folders), '/api/today must return folders array');

  const week = await (await fetch(`${base}/api/today?period=7d`)).json();
  assert.equal(week.period, '7d');
  assert.ok(Array.isArray(week.projects), '/api/today?period=7d must return projects array');

  const s3 = await (await fetch(`${base}/api/settings`)).json();
  assert.equal(s3.settings.poolCalibration.gemini['7d'].resetAt, expired7d + 7 * 24 * 3600 * 1000);
});

test('server: buildHandoffPrompt extracts requests, edited files, artifacts and last reply', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-handoff-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const convId = 'abc12345-test-conv';
  const convDir = path.join(tmpDir, convId);
  const logsDir = path.join(convDir, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  fs.writeFileSync(path.join(convDir, 'implementation_plan.md'), '# Plan\n', 'utf8');
  fs.writeFileSync(
    path.join(logsDir, 'transcript.jsonl'),
    [
      JSON.stringify({ type: 'USER_INPUT', content: '<USER_REQUEST>\nСделай кнопку переноса контекста\n</USER_REQUEST>' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        tool_calls: [{ name: 'edit_file', args: { Path: '"C:\\\\repo\\\\sidecars\\\\hud\\\\ui.html"' } }],
      }),
      JSON.stringify({ type: 'PLANNER_RESPONSE', content: 'Готово — кнопка копирует эстафету.' }),
    ].join('\n') + '\n',
    'utf8'
  );

  const res = buildHandoffPrompt(convId, { title: 'Перенос контекста', lang: 'ru', brainDir: tmpDir });
  assert.match(res.prompt, /\[Перенос контекста\]\(conversation:\/\/abc12345-test-conv\)/);
  assert.match(res.prompt, /transcript\.jsonl/);
  assert.match(res.prompt, /Сделай кнопку переноса контекста/);
  assert.match(res.prompt, /sidecars\/hud\/ui\.html/);
  assert.match(res.prompt, /implementation_plan\.md/);
  assert.match(res.prompt, /Готово — кнопка копирует эстафету/);
});

test('server: /assets/* blocks path traversal and non-whitelisted extensions', async (t) => {
  const srv = createHudServer({ port: 0, allowNoAuth: true });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  t.after(() => srv.close());

  const { port } = srv.address();
  const base = `http://127.0.0.1:${port}`;

  const r1 = await fetch(`${base}/assets/%2e%2e/server.mjs`);
  assert.ok(r1.status === 403 || r1.status === 404, `expected 403/404 for encoded traversal, got ${r1.status}`);

  const r2 = await fetch(`${base}/assets/../server.mjs`);
  assert.ok(r2.status === 403 || r2.status === 404, `expected 403/404 for traversal, got ${r2.status}`);

  const r3 = await fetch(`${base}/assets/secret.json`);
  assert.ok(r3.status === 403 || r3.status === 404, `expected 403/404 for .json asset, got ${r3.status}`);

  const rWidgets = await fetch(`${base}/assets/js/outcome-widgets.js`);
  assert.equal(rWidgets.status, 200);
  assert.match(rWidgets.headers.get('content-type') || '', /javascript/);
});

test('today: getTodayData and getTodayDataForCodex aggregate outcome and period7d without NaN', async (t) => {
  const { getTodayData, getTodayDataForCodex, invalidateTodayCache } = await import('../sidecars/hud/today.mjs');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-today-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const settingsPath = path.join(tmpDir, 'settings.json');
  const missingBrain = path.join(tmpDir, 'missing-brain');
  invalidateTodayCache();

  const empty = getTodayData(missingBrain, missingBrain, settingsPath);
  assert.equal(empty.count, 0);
  assert.equal(empty.outcome.chatCount, 0);
  assert.equal(empty.outcome.waste.totalUsd, 0);
  assert.equal(empty.period7d.label, '7d');
  assert.equal(empty.period7d.count, 0);
  assert.equal(empty.period7d.outcome.chatCount, 0);
  assert.deepEqual(empty.period7d.topChats, []);

  // Populate brainDir with 1 today conversation and 1 3-day-old conversation
  const brainDir = path.join(tmpDir, 'brain');
  const now = new Date();
  const todayIso = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0).toISOString();
  const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 3600 * 1000);
  const oldIso = threeDaysAgo.toISOString();

  const conv1Dir = path.join(brainDir, 'conv-today-1111', '.system_generated', 'logs');
  fs.mkdirSync(conv1Dir, { recursive: true });
  const tf1 = path.join(conv1Dir, 'transcript.jsonl');
  fs.writeFileSync(
    tf1,
    [
      JSON.stringify({ type: 'USER_INPUT', timestamp: todayIso, content: '<USER_REQUEST>\nFix bug\n</USER_REQUEST>' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        timestamp: todayIso,
        model: 'MODEL_GEMINI_4_NEON_MED',
        usage: { input_tokens: 1000, cache_read_input_tokens: 2000, output_tokens: 300 },
        tool_calls: [{ name: 'replace_file_content', args: { TargetFile: 'a.mjs', ReplacementContent: 'line1\nline2', TargetContent: 'line1' } }],
      }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        timestamp: todayIso,
        model: 'MODEL_GEMINI_4_NEON_MED',
        usage: { input_tokens: 1200, cache_read_input_tokens: 2500, output_tokens: 150 },
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test' } }],
      }),
    ].join('\n') + '\n',
    'utf8',
  );

  const conv2Dir = path.join(brainDir, 'conv-old-2222', '.system_generated', 'logs');
  fs.mkdirSync(conv2Dir, { recursive: true });
  const tf2 = path.join(conv2Dir, 'transcript.jsonl');
  fs.writeFileSync(
    tf2,
    [
      JSON.stringify({ type: 'USER_INPUT', timestamp: oldIso, content: '<USER_REQUEST>\nOld task\n</USER_REQUEST>' }),
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        timestamp: oldIso,
        model: 'MODEL_GEMINI_4_NEON_MED',
        usage: { input_tokens: 1500, cache_read_input_tokens: 1000, output_tokens: 200 },
        tool_calls: [{ name: 'write_to_file', args: { TargetFile: 'b.mjs', CodeContent: 'x\ny\nz' } }],
      }),
    ].join('\n') + '\n',
    'utf8',
  );
  fs.utimesSync(tf2, threeDaysAgo, threeDaysAgo);

  invalidateTodayCache();
  const data = getTodayData(brainDir, tmpDir, settingsPath);
  assert.equal(data.count, 1);
  assert.equal(data.topChats.length, 1);
  assert.ok(data.topChats[0].outcomeSummary);
  assert.equal(data.topChats[0].outcomeSummary.mode, 'code');
  assert.equal(data.topChats[0].outcomeSummary.linesAdded, 2);
  assert.equal(data.outcome.chatCount, 1);
  assert.equal(data.outcome.linesAdded, 2);
  assert.equal(data.period7d.label, '7d');
  assert.equal(data.period7d.count, 2);
  assert.equal(data.period7d.topChats.length, 2);
  assert.equal(data.period7d.outcome.chatCount, 2);
  assert.equal(data.period7d.outcome.linesAdded, 5);
  assert.equal(Number.isNaN(data.period7d.outcome.waste.pct), false);

  // Codex adapter parity check
  const mockCodex = {
    listRecentSessions: () => [{ id: 'codex-1', filePath: 'rollout-1.jsonl', mtimeMs: now.getTime() }],
    getSessionTitle: () => 'Codex session',
    analyzeSession: () => ({
      plannerSteps: 1,
      editedFilesCount: 1,
      score: 95,
      grade: 'A',
      ownCost: 0.05,
      totalInp: 500,
      totalCache: 1000,
      totalOut: 100,
      maxWindow: 1500,
      totalSavingsUsd: 0,
      timeline: [{ ts: todayIso, baseModel: 'gpt-5.3-codex', stepQuota: 1, stepCost: 0.05, inp: 500, cache: 1000, out: 100 }],
      outcome: {
        mode: 'code',
        linesAdded: 10,
        linesDeleted: 2,
        netLines: 8,
        editedFilesCount: 1,
        totalEditCalls: 1,
        repeatEditCalls: 0,
        reworkPct: 0,
        waste: { errorUsd: 0, reworkFixUsd: 0, tier2xOverpayUsd: 0, zeroDiffUsd: 0, totalUsd: 0, pct: 0 },
        checks: { green: 1, failed: 0, commits: 0, verifyBatches: 1, firstPassBatches: 1, firstPassPct: 100, unverified: false },
        interventions: 1,
      },
    }),
  };
  const codexToday = getTodayDataForCodex(mockCodex, settingsPath);
  assert.equal(codexToday.count, 1);
  assert.ok(codexToday.topChats[0].outcomeSummary);
  assert.equal(codexToday.outcome.linesAdded, 10);
  assert.equal(codexToday.period7d.label, '7d');
  assert.equal(codexToday.period7d.count, 1);
  assert.equal(codexToday.period7d.outcome.linesAdded, 10);
});

test('qa-fixes: i18n pluralization for RU (1/2/5/11/21) and EN (0/1/2)', () => {
  assert.equal(RU_DICT.stepsPill(1), '1 шаг');
  assert.equal(RU_DICT.stepsPill(2), '2 шага');
  assert.equal(RU_DICT.stepsPill(5), '5 шагов');
  assert.equal(RU_DICT.stepsPill(11), '11 шагов');
  assert.equal(RU_DICT.stepsPill(21), '21 шаг');

  assert.equal(EN_DICT.stopsBadge(0), '🛡 0 stops');
  assert.equal(EN_DICT.stopsBadge(1), '🛡 1 stop');
  assert.equal(EN_DICT.stopsBadge(2), '🛡 2 stops');
  assert.equal(EN_DICT.ptsUnit(0), 'pts');
  assert.equal(EN_DICT.ptsUnit(1), 'pt');
  assert.equal(EN_DICT.ptsUnit(2), 'pts');
});

test('theme: readAntigravityTheme reads host fontSize with app_storage fallback and HUD CSS uses --font-scale rem', async () => {
  const { readAntigravityTheme, normalizeFontSize } = await import('../sidecars/hud/theme.mjs');
  assert.equal(normalizeFontSize(16), 16);
  assert.equal(normalizeFontSize('18.5'), 18.5);
  assert.equal(normalizeFontSize(5), null);
  assert.equal(normalizeFontSize('bad'), null);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'burncap-theme-'));
  try {
    const cfg1 = path.join(tmpDir, 'cfg1.json');
    const app1 = path.join(tmpDir, 'app1.json');
    fs.writeFileSync(cfg1, JSON.stringify({ userSettings: { fontSize: 18 } }));
    fs.writeFileSync(app1, JSON.stringify({ 'jetski.fontSize': '14' }));
    assert.equal(readAntigravityTheme(cfg1, app1).fontSize, 18);

    const cfg2 = path.join(tmpDir, 'cfg2.json');
    const app2 = path.join(tmpDir, 'app2.json');
    fs.writeFileSync(cfg2, JSON.stringify({ userSettings: {} }));
    fs.writeFileSync(app2, JSON.stringify({ 'jetski.fontSize': '16' }));
    assert.equal(readAntigravityTheme(cfg2, app2).fontSize, 16);

    const user3 = path.join(tmpDir, 'user3.json');
    fs.writeFileSync(user3, '{\n  "editor.fontSize": 22,\n}');
    assert.equal(readAntigravityTheme(cfg1, app1, user3).fontSize, 22);

    const baseCss = fs.readFileSync(path.resolve(__dirname, '..', 'sidecars', 'hud', 'assets', 'styles', 'base.css'), 'utf8');
    assert.match(baseCss, /--font-scale/);
    assert.doesNotMatch(baseCss, /font-size:\s*[0-9.]+px/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
