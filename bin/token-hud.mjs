#!/usr/bin/env node
/**
 * Token HUD — Unified CLI entrypoint (`npx token-hud`).
 *
 * Usage:
 *   token-hud                  Summary for today
 *   token-hud --today          Summary for today
 *   token-hud --ui [--port N]  Start local HUD server on 127.0.0.1 with a random session token
 *   token-hud --statusline     Compact 1-line status for Claude Code / terminal statusline
 *   token-hud --conv <id>      Detailed report for a specific conversation
 *   token-hud --json           Output JSON (with --conv or --statusline)
 *   token-hud --lang en|ru|es  Override output language
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeConversation,
  fmtTokens,
  fmtUsd,
  formatChatCard,
  formatTodaySummary,
} from '../lib/analyzer.mjs';
import { listAllSessions } from '../lib/adapters/index.mjs';
import { normalizeLang } from '../lib/i18n.mjs';
import { loadPricing } from '../lib/pricing.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { createHudServer } from '../sidecars/hud/server.mjs';

function findLatestSessionId() {
  const sessions = listAllSessions();
  return sessions.length > 0 ? sessions[0].id : '';
}

export function formatStatusLine(stats, tieredThreshold = 200_000) {
  if (!stats || stats.plannerSteps === 0) {
    return 'Token HUD: no active session';
  }
  const cost = fmtUsd(stats.grandCost);
  const score = `${stats.score} (${stats.grade})`;
  const win = `${fmtTokens(stats.currentWindow)}/${fmtTokens(tieredThreshold)}`;
  const cache = `cache ${stats.cacheHitRate}%`;
  const wasteFlag = stats.zeroDiffWasteUsd > 0 ? ` | 0-diff ${fmtUsd(stats.zeroDiffWasteUsd)}` : '';
  return `${cost} | Score ${score} | ${win} | ${cache}${wasteFlag}`;
}

function printHelp() {
  process.stdout.write(
    [
      'Token HUD — 100% local AI token cost, Context Tax & efficiency HUD',
      '',
      'Usage:',
      '  npx token-hud                  Show today summary',
      '  npx token-hud --ui [--port N]  Start local HUD on 127.0.0.1 (random port by default)',
      '  npx token-hud --statusline     Compact 1-line status ($ | Score | Window | Cache%)',
      '  npx token-hud --conv <id>      Analyze a specific session',
      '  npx token-hud --lang en|ru|es  Override language',
      '  npx token-hud --json           Output raw JSON',
      '',
    ].join('\n'),
  );
}

export async function runCli(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) {
    printHelp();
    return;
  }

  const settings = loadSettings();
  const pricing = loadPricing();
  const langIdx = argv.indexOf('--lang');
  const lang = langIdx !== -1 && argv[langIdx + 1]
    ? normalizeLang(argv[langIdx + 1], 'en')
    : (settings.lang !== 'auto' ? settings.lang : 'en');

  if (argv.includes('--ui')) {
    const portIdx = argv.indexOf('--port');
    const requestedPort = portIdx !== -1 && argv[portIdx + 1]
      ? parseInt(argv[portIdx + 1], 10)
      : 0;
    const safePort = Number.isFinite(requestedPort) && requestedPort >= 0 ? requestedPort : 0;

    const server = createHudServer();
    await new Promise((resolve) => server.listen(safePort, '127.0.0.1', resolve));
    const { port } = server.address();
    const url = `http://127.0.0.1:${port}/?token=${server.uiToken}`;
    process.stdout.write(`Token HUD running at ${url}\nPress Ctrl+C to stop.\n`);

    const shutdown = () => server.close(() => process.exit(0));
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
    return;
  }

  const convIdx = argv.indexOf('--conv');
  const explicitConv = convIdx !== -1 && argv[convIdx + 1] ? argv[convIdx + 1] : '';

  if (argv.includes('--statusline')) {
    const targetId = explicitConv || process.env.ANTIGRAVITY_CONVERSATION_ID || findLatestSessionId();
    const stats = targetId ? analyzeConversation(targetId, '', pricing, new Set(), { settings }) : null;
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(stats, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatStatusLine(stats, pricing.tieredThreshold || 200_000)}\n`);
    }
    return;
  }

  if (explicitConv) {
    const stats = analyzeConversation(explicitConv, '', pricing, new Set(), { settings });
    if (argv.includes('--json')) {
      process.stdout.write(`${JSON.stringify(stats, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatChatCard(stats, { lang, settings })}\n`);
    }
    return;
  }

  // Default & --today
  process.stdout.write(`${formatTodaySummary(pricing, { lang, settings })}\n`);
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  runCli().catch((err) => {
    console.error(`[token-hud] ${err.message}`);
    process.exit(1);
  });
}
