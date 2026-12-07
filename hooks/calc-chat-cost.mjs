/**
 * Token HUD — PreInvocation Hook (0 tokens) & CLI Entrypoint
 *
 * Modes:
 *  1. PreInvocation Hook (stdin JSON): intercepts /cost, /цена, /cena, /costo, /coste (+ today/сегодня/hoy) with 0 model tokens.
 *  2. CLI (`node hooks/calc-chat-cost.mjs [--conv <id>] [--today] [--lang en|ru|es] [--json]`): standalone report.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  analyzeConversation,
  analyzeSingleNoSubagents,
  formatChatCard,
  formatTodaySummary,
} from '../lib/analyzer.mjs';
import { detectLangFromCommand, getDict, normalizeLang } from '../lib/i18n.mjs';
import { loadPricing } from '../lib/pricing.mjs';
import { loadSettings } from '../lib/settings.mjs';

export { analyzeConversation, analyzeSingleNoSubagents, formatChatCard, formatTodaySummary };

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const args = process.argv.slice(2);
  const isCliFlag =
    args.includes('--cli') ||
    args.includes('--today') ||
    args.includes('--conv') ||
    args.includes('--json') ||
    args.includes('--lang');

  const settings = loadSettings();

  if (isCliFlag) {
    const pricing = loadPricing();
    const langIdx = args.indexOf('--lang');
    const lang = langIdx !== -1 && args[langIdx + 1]
      ? normalizeLang(args[langIdx + 1], 'en')
      : (settings.lang !== 'auto' ? settings.lang : 'en');

    if (args.includes('--today')) {
      process.stdout.write(`${formatTodaySummary(pricing, { lang, settings })}\n`);
      process.exit(0);
    }

    const convIdx = args.indexOf('--conv');
    const convId =
      (convIdx !== -1 && args[convIdx + 1]) ||
      process.env.ANTIGRAVITY_CONVERSATION_ID ||
      '';
    if (!convId) {
      console.error('Usage: node hooks/calc-chat-cost.mjs --conv <conversationId> [--lang en|ru|es] [--json] | --today');
      process.exit(1);
    }
    const stats = analyzeConversation(convId, '', pricing, new Set(), { settings });
    if (args.includes('--json')) {
      process.stdout.write(`${JSON.stringify(stats, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatChatCard(stats, { lang, settings })}\n`);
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
    if (invocationNum !== 1) {
      process.stdout.write('{}');
      process.exit(0);
    }

    let userText = String(input?.lastUserInput || '').trim();
    const matchReq = userText.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
    if (matchReq) userText = matchReq[1].trim();
    const norm = userText.toLowerCase();

    const isTodayCmd = /^(\/)?(cost|цена|cena|costo|coste)\s+(today|сегодня|день|hoy)\s*[?!.]*$/i.test(norm);
    const isChatCmd = /^(\/)?(cost|цена|cena|costo|coste)\s*:?\s*[?!.]*$/i.test(norm);

    if (!isTodayCmd && !isChatCmd) {
      process.stdout.write('{}');
      process.exit(0);
    }

    const fallbackLang = settings.lang !== 'auto' ? settings.lang : 'en';
    const lang = detectLangFromCommand(norm, fallbackLang);
    const t = getDict(lang);
    const pricing = loadPricing();
    const convId = String(input?.conversationId || 'unknown');

    const card = isTodayCmd
      ? formatTodaySummary(pricing, { lang, settings })
      : formatChatCard(
          analyzeConversation(convId, input?.transcriptPath || '', pricing, new Set(), { settings }),
          { lang, settings },
        );

    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: '',
              metadata: {
                user_markdown: `${card}\n>\n> ${t.hookFooter}`,
              },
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
