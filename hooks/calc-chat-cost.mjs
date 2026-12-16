/**
 * Antigravity Chat Cost & Integral Efficiency Analyzer (/цена | /cost)
 *
 * Works in 2 modes:
 *  1. PreInvocation Hook (stdin JSON): intercepts `/цена` / `/cost` / `цена:` with 0 model tokens!
 *  2. CLI (`node calc-chat-cost.mjs [--conv <id>] [--today] [--json]`): standalone report.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectUserTurnTriggers } from './cost/triggers.mjs';
import { loadPricing, getBaseModelName } from './cost/pricing.mjs';
import { analyzeConversation } from './cost/analyzer.mjs';
import { sliceConversationForDate, sliceConversationForSince } from './cost/kpi-and-steps.mjs';
import { formatChatCard, formatTodaySummary } from './cost/formatter.mjs';
import { detectLangFromCommand, getDict, loadBurnCapSettings } from '../core/index.mjs';

export {
  detectUserTurnTriggers,
  getBaseModelName,
  analyzeConversation,
  sliceConversationForDate,
  sliceConversationForSince,
  formatChatCard,
  formatTodaySummary,
};

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const args = process.argv.slice(2);
  if (args.includes('--sync-pricing')) {
    const { syncPricingFromOpenRouter } = await import('../core/sync-pricing.mjs');
    const keepTiered = args.includes('--keep-tiered');
    const r = await syncPricingFromOpenRouter({ keepTiered });
    console.log(`Synced ${r.updated.length} models from OpenRouter (${r.syncedAt})`);
    if (!args.includes('--conv') && !args.includes('--today')) {
      process.exit(0);
    }
  }
  const isCliFlag = args.includes('--cli') || args.includes('--today') || args.includes('--conv') || args.includes('--json');

  if (isCliFlag) {
    const pricing = loadPricing();
    if (args.includes('--today')) {
      process.stdout.write(`${formatTodaySummary(pricing)}\n`);
      process.exit(0);
    }
    const convIdx = args.indexOf('--conv');
    const convId =
      (convIdx !== -1 && args[convIdx + 1]) ||
      process.env.ANTIGRAVITY_CONVERSATION_ID ||
      '';
    if (!convId) {
      console.error('Укажи --conv <conversationId> или --today');
      process.exit(1);
    }
    const stats = analyzeConversation(convId, '', pricing);
    if (args.includes('--json')) {
      process.stdout.write(`${JSON.stringify(stats, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatChatCard(stats)}\n`);
    }
    process.exit(0);
  }

  // PreInvocation Hook mode (reads JSON from stdin)
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    if (!raw) {
      process.stdout.write('{}');
      process.exit(0);
    }
    const input = JSON.parse(raw);
    const invocationNum = Number(input?.invocationNum || 0);
    if (invocationNum > 1) {
      process.stdout.write('{}');
      process.exit(0);
    }

    let userText = String(input?.lastUserInput || '').trim();
    const matchReq = userText.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
    if (matchReq) userText = matchReq[1].trim();
    const norm = userText.toLowerCase();

    const isTodayCmd = /^(\/)?(цена|cena|cost|costo|coste)\s+(сегодня|день|today|hoy|d[ií]a)\s*[?!.]*$/i.test(norm);
    const isChatCmd = /^(\/)?(цена|cena|cost|costo|coste)\s*:?\s*[?!.]*$/i.test(norm);

    if (!isTodayCmd && !isChatCmd) {
      process.stdout.write('{}');
      process.exit(0);
    }

    const pricing = loadPricing();
    const convId = String(input?.conversationId || 'unknown');
    const lang = detectLangFromCommand(norm, loadBurnCapSettings().lang);
    const dict = getDict(lang);
    const card = isTodayCmd
      ? formatTodaySummary(pricing, lang)
      : formatChatCard(analyzeConversation(convId, input?.transcriptPath || '', pricing), lang);

    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            errorMessage: {
              userMessage: `${card}\n\n${dict.hookFooter}`,
            },
          },
        ],
        terminationBehavior: 'terminate',
      }),
    );
  } catch {
    process.stdout.write('{}');
  }
}
