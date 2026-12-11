/**
 * BurnCap i18n module — Russian default (`ru`), English (`en`) ready,
 * structured so adding new locales requires only adding a dictionary entry.
 */

export const SUPPORTED_LANGS = Object.freeze(['ru', 'en']);
export const DEFAULT_LANG = 'ru';

export function normalizeLang(raw, fallback = DEFAULT_LANG) {
  const s = String(raw || '').trim().toLowerCase();
  if (s.startsWith('ru')) return 'ru';
  if (s.startsWith('en')) return 'en';
  return SUPPORTED_LANGS.includes(fallback) ? fallback : DEFAULT_LANG;
}

export function detectLangFromCommand(text, fallback = DEFAULT_LANG) {
  const s = String(text || '').trim().toLowerCase();
  if (/^(\/)?(цена|cena)(?:\s|$|[:?!.])/i.test(s)) return 'ru';
  if (/^(\/)?cost(?:\s|$|[:?!.])/i.test(s)) return 'en';
  return normalizeLang(fallback, DEFAULT_LANG);
}

export function getLocalDateStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const DICT = {
  ru: {
    locale: 'ru-RU',
    noActiveChats: 'Нет активных чатов',
    quotaTiers: {
      minimal: '🟢 Минимальный',
      low: '🟢 Низкий',
      mid: '🟡 Умеренный',
      high: '🟠 Высокий',
      max: '🔥 Максимальный',
    },
    emptyChat: '> 💰 **Чек беседы:** `$0.00` • В этом чате ещё нет завершённых шагов модели (0 токенов).',
    chatTitle: 'Чек беседы',
    apiEquiv: 'экв. API',
    efficiency: 'КПД',
    window: 'Окно',
    contextTax: 'Налог на контекст',
    cache: 'Кэш',
    mode: 'Режим',
    modeCoding: (n) => `Код (${n} файл.)`,
    modeResearch: (n) => `Анализ / Q&A (${n} отв.)`,
    tblModel: 'Модель / Агент',
    tblSteps: 'Шагов',
    tblFresh: 'Свежий вход',
    tblCache: 'Чтение кэша',
    tblOut: 'Выход',
    tblCost: 'Стоимость',
    tblQuota: 'Вес лимита',
    subagents: (n) => `Сабагенты (${n} шт.)`,
    childQuota: '🟢 Дочерние',
    totalRow: 'Итого по чату',
    switches: (n) => ` (${n} перекл.)`,
    tokShort: 'ток.',
    routingSavings: (usd, pct, maxLabel, maxUsd, ownUsd) =>
      `⚡ **Экономия сменой моделей:** **\`−${usd}\` (\`−${pct}%\`)** — *на одном ${maxLabel} вышло бы \`${maxUsd}\` вместо \`${ownUsd}\`.*`,
    unknownWarning: (list) =>
      `⚠️ **Оценочный тариф:** неизвестные модели \`${list}\` посчитаны по базовой ставке.`,
    effHeader: (score) => `**📊 Интегральная эффективность (${score}/100):**`,
    usefulCoding: (files, cmds, perFile) =>
      `**Полезная работа:** изменено файлов: **${files}**, команд: **${cmds}** → **\`${perFile}\` за файл**.`,
    usefulResearch: (outTok, replies, cmds, perReply) =>
      `**Полезный выход:** \`${outTok}\` токенов ответа (${replies} развёрнутых отв., команд: ${cmds}) → **\`${perReply}\` за ответ**.`,
    penBloat: (p, trunc, spikes) =>
      `**Сырые логи и дампы (\`−${p} б.\`):** обрезок вывода: **${trunc}**, вбросов >14K свежих токенов: **${spikes}**.`,
    penThrash: (p, errs, blocks, reps) =>
      `**Холостые шаги и ошибки (\`−${p} б.\`):** ошибок тулов: **${errs}** (блоков защиты: ${blocks}), повторов правок файла: **${reps}**.`,
    penWindow: (p, win, mult) =>
      `**Налог на размер окна (\`−${p} б.\`):** окно \`${win}\` — каждый новый шаг стоит как **${mult}x** стартового.`,
    topSpikesTitle: '**🔥 Топ-3 скачков токенов:**',
    spikeLine: (idx, tools, fresh, cost) =>
      `Шаг #${idx} · ${tools} · \`+${fresh}\` свежих ток. (\`${cost}\`)`,
    tipLabel: '💡 Совет:',
    tips: {
      newChatUrgent: (proc, compacts) =>
        `Контекст перегружен (прошло ${proc} ток.${compacts >= 2 ? `, сжатий: ${compacts}` : ''})! Зафиксируй итог и открой **новый чат** вместо \`/compact\` — иначе модель начнёт пропускать решения и тупить.`,
      newChat: (proc, compacts) =>
        `Через чат уже прошло ${proc} ток.${compacts >= 2 ? ` (сжатий: ${compacts})` : ''} — перед следующей задачей лучше начать **новый чат** вместо \`/compact\`, чтобы сохранить качество ответов.`,
      red: (redK) => `Красная зона (>${redK}K)! Сохрани итог и открой **новый чат** или вызови \`/compact\` — каждый шаг в 5–6 раз дороже нормы.`,
      yellow: (yellowK) => `Жёлтая зона (>${yellowK}K): перед следующей подзадачей выгодно сделать \`/compact\`.`,
      flagship: 'Флагманская модель сделала 4+ шагов на большом окне — для рутинных правок выгодно переключиться на более лёгкую модель.',
      bloat: 'Основная просадка КПД — чтение крупных файлов и логов без фильтра (>14K свежих токенов за шаг).',
      approaching: (yellowK, leftK) => `До жёлтого порога (${yellowK}K) осталось ~${leftK}K токенов — при смене темы используй \`/compact\`.`,
      good: 'Чистый темп: кэш работает эффективно, смена чата не требуется.',
    },
    hookFooter: '*(⚡ Мгновенный расчёт перехватчиком — потрачено **0 токенов** модели. Для живого разбора напиши `/цена разбери`)*',
    noBrainDir: '> 📅 Папка `brain/` не найдена.',
    todayEmpty: (d) => `> 📅 **Расход за сегодня (${d}):** пока 0 активных чатов.`,
    todayHeader: (d, cost, avg) => `> ### 📅 Сводка за сегодня (${d}): \`${cost}\` • Средний КПД: **${avg}/100**`,
    todayMeta: (cnt, steps, tok, sav) =>
      `> Активных сессий: **${cnt}** • Шагов LLM: **${steps}** • Токенов: **\`${tok}\`**` +
      (sav ? ` • ⚡ Сэкономлено: **\`${sav}\`**` : ''),
    todayTbl: '> | Топ чатов дня | Шагов | Пик окна | Файлов | КПД | Стоимость |',
  },
  en: {
    locale: 'en-US',
    noActiveChats: 'No active chats',
    quotaTiers: {
      minimal: '🟢 Minimal',
      low: '🟢 Low',
      mid: '🟡 Moderate',
      high: '🟠 High',
      max: '🔥 Max',
    },
    emptyChat: '> 💰 **Session Receipt:** `$0.00` • No completed LLM steps in this chat yet (0 tokens).',
    chatTitle: 'Session Receipt',
    apiEquiv: 'API-equiv.',
    efficiency: 'Efficiency',
    window: 'Window',
    contextTax: 'Context Tax',
    cache: 'Cache',
    mode: 'Mode',
    modeCoding: (n) => `Coding (${n} files)`,
    modeResearch: (n) => `Research / Q&A (${n} replies)`,
    tblModel: 'Model / Agent',
    tblSteps: 'Steps',
    tblFresh: 'Fresh In',
    tblCache: 'Cache Read',
    tblOut: 'Output',
    tblCost: 'Est. Cost',
    tblQuota: 'Quota Weight',
    subagents: (n) => `Subagents (${n})`,
    childQuota: '🟢 Child',
    totalRow: 'Total',
    switches: (n) => ` (${n} switches)`,
    tokShort: 'tok',
    routingSavings: (usd, pct, maxLabel, maxUsd, ownUsd) =>
      `⚡ **Model routing savings:** **\`−${usd}\` (\`−${pct}%\`)** — *running only ${maxLabel} would cost \`${maxUsd}\` instead of \`${ownUsd}\`.*`,
    unknownWarning: (list) =>
      `⚠️ **Estimated pricing:** unknown model(s) \`${list}\` priced using default fallback.`,
    effHeader: (score) => `**📊 Efficiency Breakdown (${score}/100):**`,
    usefulCoding: (files, cmds, perFile) =>
      `**Useful work:** edited files: **${files}**, commands: **${cmds}** → **\`${perFile}\` / file**.`,
    usefulResearch: (outTok, replies, cmds, perReply) =>
      `**Useful output:** \`${outTok}\` output tokens (${replies} detailed replies, ${cmds} cmds) → **\`${perReply}\` / reply**.`,
    penBloat: (p, trunc, spikes) =>
      `**Raw logs & dumps (\`−${p} pts\`):** truncated outputs: **${trunc}**, large spikes (>14K fresh tok): **${spikes}**.`,
    penThrash: (p, errs, blocks, reps) =>
      `**Idle steps & errors (\`−${p} pts\`):** tool errors: **${errs}** (guard blocks: ${blocks}), repeated file edits: **${reps}**.`,
    penWindow: (p, win, mult) =>
      `**Context window tax (\`−${p} pts\`):** window \`${win}\` — each turn now costs **${mult}x** a fresh start.`,
    topSpikesTitle: '**🔥 Top Token Spikes:**',
    spikeLine: (idx, tools, fresh, cost) =>
      `Step #${idx} · ${tools} · \`+${fresh}\` fresh tok (\`${cost}\`)`,
    tipLabel: '💡 Tip:',
    tips: {
      newChatUrgent: (proc, compacts) =>
        `Context fatigued (${proc} tokens processed${compacts >= 2 ? `, ${compacts} compactions` : ''})! Save a summary and start a **new chat** instead of \`/compact\` to avoid quality degradation.`,
      newChat: (proc, compacts) =>
        `${proc} tokens have passed through this chat${compacts >= 2 ? ` (${compacts} compactions)` : ''} — start a **new chat** instead of \`/compact\` before the next task to keep answer quality sharp.`,
      red: (redK) => `Red zone (>${redK}K)! Save your summary and open a **new chat** or run \`/compact\` — each turn costs 5–6x normal.`,
      yellow: (yellowK) => `Yellow zone (>${yellowK}K): run \`/compact\` before starting the next subtask.`,
      flagship: 'Flagship model ran 4+ steps on a large window — switch to a lighter model for routine edits.',
      bloat: 'Main efficiency drop is reading large files/logs unfiltered (>14K fresh tokens in one step).',
      approaching: (yellowK, leftK) => `~${leftK}K tokens left before yellow threshold (${yellowK}K) — use \`/compact\` when switching topics.`,
      good: 'Clean pace: prompt cache is working well, no chat reset needed.',
    },
    hookFooter: '*(⚡ Instant hook report — **0 model tokens** spent. For an AI breakdown, run `/cost analyze`)*',
    noBrainDir: '> 📅 Antigravity `brain/` directory not found.',
    todayEmpty: (d) => `> 📅 **Today (${d}):** 0 active sessions so far.`,
    todayHeader: (d, cost, avg) => `> ### 📅 Today (${d}): \`${cost}\` • Avg Efficiency: **${avg}/100**`,
    todayMeta: (cnt, steps, tok, sav) =>
      `> Active sessions: **${cnt}** • LLM steps: **${steps}** • Tokens processed: **\`${tok}\`**` +
      (sav ? ` • ⚡ Savings: **\`${sav}\`**` : ''),
    todayTbl: '> | Top Sessions | Steps | Peak Win | Files | Score | Cost |',
  },
};

export function getDict(lang) {
  return DICT[normalizeLang(lang, DEFAULT_LANG)] || DICT[DEFAULT_LANG];
}
