import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHudServer } from '../sidecars/hud/server.mjs';

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'token-hud-srv-'));
  const brainDir = path.join(root, 'brain');
  const settingsPath = path.join(root, 'settings.json');
  const convId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const logsDir = path.join(brainDir, convId, '.system_generated', 'logs');
  fs.mkdirSync(logsDir, { recursive: true });

  const lines = [
    { type: 'USER_INPUT', content: '<USER_REQUEST>Build billing endpoint</USER_REQUEST>' },
    {
      type: 'PLANNER_RESPONSE',
      created_at: new Date().toISOString(),
      model: 'gpt-5',
      input_tokens: 12000,
      cache_read_tokens: 4000,
      output_tokens: 800,
      content: 'Done implementing endpoint.',
      tool_calls: [{ name: 'edit_file', args: { Path: '/Users/dev/repos/billing-api/index.js' } }],
    },
  ];
  fs.writeFileSync(
    path.join(logsDir, 'transcript.jsonl'),
    `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`,
    'utf8',
  );
  return { root, brainDir, settingsPath, convId };
}

test('HUD sidecar server handles auth, chat, history, export, and settings', async () => {
  const { root, brainDir, settingsPath, convId } = makeTempEnv();
  const token = 'secret-token-123';
  const server = createHudServer({ brainDir, settingsPath, uiToken: token });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    // 1. Health & HTML UI
    const hRes = await fetch(`${base}/healthz`);
    assert.equal(hRes.status, 200);
    const hJson = await hRes.json();
    assert.equal(hJson.ok, true);

    const uiRes = await fetch(`${base}/`);
    assert.equal(uiRes.status, 200);
    const uiHtml = await uiRes.text();
    assert.match(uiHtml, /Token HUD/);

    // 2. Unauthorized check
    const unauth = await fetch(`${base}/api/chat`);
    assert.equal(unauth.status, 401);

    // 3. Authorized /api/chat
    const chatRes = await fetch(`${base}/api/chat?token=${token}`);
    assert.equal(chatRes.status, 200);
    const chatJson = await chatRes.json();
    assert.equal(chatJson.activeId, convId);
    assert.equal(chatJson.stats.projectName, 'billing-api');

    // 4. /api/history?days=7
    const histRes = await fetch(`${base}/api/history?days=7&token=${token}`);
    assert.equal(histRes.status, 200);
    const histJson = await histRes.json();
    assert.equal(histJson.days, 7);
    assert.equal(histJson.count, 1);
    assert.equal(histJson.daily.length, 7);
    assert.equal(histJson.projects[0].name, 'billing-api');

    // 5. /api/export in Spanish
    const expRes = await fetch(`${base}/api/export?lang=es&token=${token}`);
    assert.equal(expRes.status, 200);
    const expJson = await expRes.json();
    assert.match(expJson.markdown, /Recibo de sesión/);

    // 6. POST /api/settings + GET /api/settings
    const postRes = await fetch(`${base}/api/settings?token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lang: 'es', dailyBudgetUsd: 12.5, yellowWindow: 90000, redWindow: 150000 }),
    });
    assert.equal(postRes.status, 200);
    const saved = await postRes.json();
    assert.equal(saved.lang, 'es');
    assert.equal(saved.dailyBudgetUsd, 12.5);
    assert.equal(saved.yellowWindow, 90000);

    // 7. Security: foreign Origin is rejected (403)
    const evilOrigin = await fetch(`${base}/api/chat?token=${token}`, {
      headers: { Origin: 'https://evil.example' },
    });
    assert.equal(evilOrigin.status, 403);
    assert.equal(evilOrigin.headers.get('access-control-allow-origin'), null);

    // 8. Security: POST /api/settings without token is rejected (401)
    const unauthPost = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dailyBudgetUsd: 999 }),
    });
    assert.equal(unauthPost.status, 401);

    // 9. Security: path traversal in convId is rejected (400)
    const traversalChat = await fetch(`${base}/api/chat?convId=../../etc&token=${token}`);
    assert.equal(traversalChat.status, 400);
    const traversalExport = await fetch(`${base}/api/export?convId=../secret&token=${token}`);
    assert.equal(traversalExport.status, 400);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('HUD server generates a random per-session token when none is provided', async () => {
  const { root, brainDir, settingsPath } = makeTempEnv();
  const prevTokens = [
    process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN,
    process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN,
    process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN,
  ];
  delete process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN;
  delete process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN;
  delete process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN;

  const server = createHudServer({ brainDir, settingsPath });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  try {
    assert.ok(server.uiToken && server.uiToken.length >= 32);
    const unauth = await fetch(`${base}/api/chat`);
    assert.equal(unauth.status, 401);

    const auth = await fetch(`${base}/api/chat?token=${server.uiToken}`);
    assert.equal(auth.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    if (prevTokens[0] !== undefined) process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = prevTokens[0];
    if (prevTokens[1] !== undefined) process.env.ANTIGRAVITY_SIDECAR_AUTH_TOKEN = prevTokens[1];
    if (prevTokens[2] !== undefined) process.env.ANTIGRAVITY_SIDECAR_WEB_TOKEN = prevTokens[2];
    fs.rmSync(root, { recursive: true, force: true });
  }
});
