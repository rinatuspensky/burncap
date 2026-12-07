/**
 * Lightweight i18n module for Token HUD (EN / RU / ES).
 */

export const SUPPORTED_LANGS = ['en', 'ru', 'es'];

export function normalizeLang(raw, fallback = 'en') {
  const s = String(raw || '').trim().toLowerCase();
  if (s.startsWith('ru')) return 'ru';
  if (s.startsWith('es')) return 'es';
  if (s.startsWith('en')) return 'en';
  return SUPPORTED_LANGS.includes(fallback) ? fallback : 'en';
}

export function detectLangFromCommand(text, fallback = 'en') {
  const s = String(text || '').trim().toLowerCase();
  if (/^(\/)?(цена|cena)(?:\s|$|[:?!.])/i.test(s)) return 'ru';
  if (/^(\/)?(costo|coste|gasto)(?:\s|$|[:?!.])/i.test(s)) return 'es';
  if (/^(\/)?cost(?:\s|$|[:?!.])/i.test(s)) return 'en';
  return normalizeLang(fallback, 'en');
}

export function getLocalDateStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export const DICT = {
  en: {
    locale: 'en-US',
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
    quotaUnits: 'Quota idx',
    zeroDiffBadge: 'Zero-Diff Waste',
    zeroDiffDesc: '0 edited files after 4+ steps',
    baselineTaxLabel: 'Baseline / MCP Tax',
    baselineTaxDesc: 'of session cost spent re-sending initial prompt & tools',
    stockExceeded: '200K (2x tier) reached',
    stockSteps: (n) => `~${n} steps to 200K (2x tier)`,
    modeCoding: (n) => `Coding (${n} files)`,
    modeResearch: (n) => `Research / Q&A (${n} replies)`,
    tblModel: 'Model / Agent',
    tblSteps: 'LLM Steps',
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
      red: (redK) => `Red zone (>${redK}K)! Save your summary and open a **new chat** (or run \`/compact\`) — each turn costs 5–6x normal.`,
      yellow: (yellowK) => `Yellow zone (>${yellowK}K): run \`/compact\` before starting the next subtask.`,
      flagship: 'Flagship model ran 4+ steps on a large window — switch to a lighter model for routine edits.',
      bloat: 'Main efficiency drop is reading large files/logs unfiltered (>14K fresh tokens in one step).',
      approaching: (yellowK, leftK) => `~${leftK}K tokens left before yellow threshold (${yellowK}K) — use \`/compact\` when switching topics.`,
      good: 'Clean pace: prompt cache is working well, no chat reset needed.',
    },
    hookFooter: '*(⚡ Instant hook report — **0 model tokens** spent. For an AI breakdown, run `/cost analyze`)*',
    shareFooter: '*Measured with [Token HUD](https://github.com/4epexa/token-hud)*',
    noBrainDir: '> 📅 Antigravity `brain/` directory not found.',
    todayEmpty: (d) => `> 📅 **Today (${d}):** 0 active sessions so far.`,
    todayHeader: (d, cost, avg) => `> ### 📅 Today (${d}): \`${cost}\` • Avg Efficiency: **${avg}/100**`,
    todayMeta: (cnt, steps, tok, sav) =>
      `> Active sessions: **${cnt}** • LLM steps: **${steps}** • Tokens processed: **\`${tok}\`**` +
      (sav ? ` • ⚡ Routing savings: **\`${sav}\`**` : ''),
    todayTbl: '> | Top Sessions | Steps | Peak Win | Files | Score | Cost |',
  },
  ru: {
    locale: 'ru-RU',
    quotaTiers: {
      minimal: '🟢 Минимальный',
      low: '🟢 Низкий',
      mid: '🟡 Умеренный',
      high: '🟠 Высокий',
      max: '🔥 Максимальный',
    },
    emptyChat: '> 💰 **Чек беседы:** `$0.00` • В этом чате ещё нет завершённых шагов модели (0 токенов).',
    chatTitle: 'Чек беседы',
    apiEquiv: 'API-экв.',
    efficiency: 'КПД',
    window: 'Окно',
    contextTax: 'Налог на контекст',
    cache: 'Кэш',
    mode: 'Режим',
    quotaUnits: 'Индекс квоты',
    zeroDiffBadge: 'Zero-Diff Waste',
    zeroDiffDesc: '0 правок файлов за 4+ шагов',
    baselineTaxLabel: 'Базовый / MCP-налог',
    baselineTaxDesc: 'чека ушло на повторную оплату системного промпта и MCP',
    stockExceeded: 'порог 200K (2x) пробит',
    stockSteps: (n) => `~${n} шаг. до 200K (2x)`,
    modeCoding: (n) => `Coding (${n} файл.)`,
    modeResearch: (n) => `Research / Q&A (${n} отв.)`,
    tblModel: 'Модель / Агент',
    tblSteps: 'Шагов LLM',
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
      `⚡ **Экономия переключением моделей:** **\`−${usd}\` (\`−${pct}%\`)** — *на одном ${maxLabel} вышло бы \`${maxUsd}\` вместо \`${ownUsd}\`.*`,
    unknownWarning: (list) =>
      `⚠️ **Оценочный тариф:** неизвестные модели \`${list}\` посчитаны по дефолтной ставке.`,
    effHeader: (score) => `**📊 Интегральная эффективность (${score}/100):**`,
    usefulCoding: (files, cmds, perFile) =>
      `**Полезная работа:** изменено файлов: **${files}**, команд: **${cmds}** → **\`${perFile}\` за файл**.`,
    usefulResearch: (outTok, replies, cmds, perReply) =>
      `**Полезный выход:** \`${outTok}\` токенов ответа (${replies} развернутых отв., команд: ${cmds}) → **\`${perReply}\` за ответ**.`,
    penBloat: (p, trunc, spikes) =>
      `**Сырые логи и дампы (\`−${p} б.\`):** обрезок вывода: **${trunc}**, вбросов >14K свежих токенов: **${spikes}**.`,
    penThrash: (p, errs, blocks, reps) =>
      `**Холостые шаги и ошибки (\`−${p} б.\`):** ошибок тулов: **${errs}** (блоков защиты: ${blocks}), повторов правок файла: **${reps}**.`,
    penWindow: (p, win, mult) =>
      `**Налог на размер окна (\`−${p} б.\`):** окно \`${win}\` — каждый новый вопрос стоит как **${mult}x** стартового шага.`,
    topSpikesTitle: '**🔥 Топ-3 скачков токенов:**',
    spikeLine: (idx, tools, fresh, cost) =>
      `Шаг #${idx} · ${tools} · \`+${fresh}\` свежих ток. (\`${cost}\`)`,
    tipLabel: '💡 Совет:',
    tips: {
      red: (redK) => `Красная зона (>${redK}K)! Сохрани итог и открой **новый чат** (или нажми \`/compact\`) — каждый вопрос в 5–6 раз дороже нормы.`,
      yellow: (yellowK) => `Жёлтая зона (>${yellowK}K): перед следующей подзадачей выгодно нажать \`/compact\`.`,
      flagship: 'Флагманская модель сделала 4+ шагов на большом окне — для рутинных правок выгодно переключиться на более лёгкую модель.',
      bloat: 'Основная просадка КПД — чтение крупных файлов/выводов без фильтра (>14K свежих токенов за шаг).',
      approaching: (yellowK, leftK) => `До жёлтого порога (${yellowK}K) осталось ~${leftK}K токенов — при смене темы используй \`/compact\`.`,
      good: 'Чистый темп: кэш работает эффективно, смена чата не требуется.',
    },
    hookFooter: '*(⚡ Мгновенный расчёт перехватчиком — потрачено **0 токенов** модели. Для живого разбора напиши `/цена разбери`)*',
    shareFooter: '*Измерено через [Token HUD](https://github.com/4epexa/token-hud)*',
    noBrainDir: '> 📅 Папка `brain/` не найдена.',
    todayEmpty: (d) => `> 📅 **Расход за сегодня (${d}):** пока 0 активных чатов.`,
    todayHeader: (d, cost, avg) => `> ### 📅 Сводка за сегодня (${d}): \`${cost}\` • Средний КПД: **${avg}/100**`,
    todayMeta: (cnt, steps, tok, sav) =>
      `> Активных сессий: **${cnt}** • Шагов LLM: **${steps}** • Токенов прокачано: **\`${tok}\`**` +
      (sav ? ` • ⚡ Сэкономлено роутингом: **\`${sav}\`**` : ''),
    todayTbl: '> | Топ чатов дня | Шагов | Пик окна | Файлов | КПД | Стоимость |',
  },
  es: {
    locale: 'es-ES',
    quotaTiers: {
      minimal: '🟢 Mínimo',
      low: '🟢 Bajo',
      mid: '🟡 Moderado',
      high: '🟠 Alto',
      max: '🔥 Máximo',
    },
    emptyChat: '> 💰 **Recibo de sesión:** `$0.00` • Aún no hay pasos de modelo completados en este chat (0 tokens).',
    chatTitle: 'Recibo de sesión',
    apiEquiv: 'equiv. API',
    efficiency: 'Eficiencia',
    window: 'Ventana',
    contextTax: 'Impuesto de contexto',
    cache: 'Caché',
    mode: 'Modo',
    quotaUnits: 'Índice de cuota',
    zeroDiffBadge: 'Zero-Diff Waste',
    zeroDiffDesc: '0 archivos editados en 4+ pasos',
    baselineTaxLabel: 'Impuesto Base / MCP',
    baselineTaxDesc: 'del costo dedicado a reenviar el prompt inicial y MCP',
    stockExceeded: 'límite 200K (2x) alcanzado',
    stockSteps: (n) => `~${n} pasos hasta 200K (2x)`,
    modeCoding: (n) => `Código (${n} arch.)`,
    modeResearch: (n) => `Investigación / Q&A (${n} resp.)`,
    tblModel: 'Modelo / Agente',
    tblSteps: 'Pasos LLM',
    tblFresh: 'Entrada nueva',
    tblCache: 'Lectura caché',
    tblOut: 'Salida',
    tblCost: 'Costo est.',
    tblQuota: 'Peso de cuota',
    subagents: (n) => `Subagentes (${n})`,
    childQuota: '🟢 Hijos',
    totalRow: 'Total del chat',
    switches: (n) => ` (${n} cambios)`,
    tokShort: 'tok.',
    routingSavings: (usd, pct, maxLabel, maxUsd, ownUsd) =>
      `⚡ **Ahorro por cambio de modelo:** **\`−${usd}\` (\`−${pct}%\`)** — *usar solo ${maxLabel} habría costado \`${maxUsd}\` en lugar de \`${ownUsd}\`.*`,
    unknownWarning: (list) =>
      `⚠️ **Tarifa estimada:** modelo(s) desconocido(s) \`${list}\` calculados con la tarifa predeterminada.`,
    effHeader: (score) => `**📊 Desglose de eficiencia (${score}/100):**`,
    usefulCoding: (files, cmds, perFile) =>
      `**Trabajo útil:** archivos editados: **${files}**, comandos: **${cmds}** → **\`${perFile}\` / archivo**.`,
    usefulResearch: (outTok, replies, cmds, perReply) =>
      `**Salida útil:** \`${outTok}\` tokens de respuesta (${replies} respuestas detalladas, ${cmds} cmd.) → **\`${perReply}\` / respuesta**.`,
    penBloat: (p, trunc, spikes) =>
      `**Logs crudos y volcados (\`−${p} pts\`):** salidas truncadas: **${trunc}**, picos (>14K tokens nuevos): **${spikes}**.`,
    penThrash: (p, errs, blocks, reps) =>
      `**Pasos vacíos y errores (\`−${p} pts\`):** errores de herramientas: **${errs}** (bloqueos: ${blocks}), ediciones repetidas: **${reps}**.`,
    penWindow: (p, win, mult) =>
      `**Impuesto de ventana (\`−${p} pts\`):** ventana \`${win}\` — cada turno cuesta **${mult}x** un inicio limpio.`,
    topSpikesTitle: '**🔥 Top-3 picos de tokens:**',
    spikeLine: (idx, tools, fresh, cost) =>
      `Paso #${idx} · ${tools} · \`+${fresh}\` tok. nuevos (\`${cost}\`)`,
    tipLabel: '💡 Consejo:',
    tips: {
      red: (redK) => `¡Zona roja (>${redK}K)! Guarda el resumen y abre un **chat nuevo** (o ejecuta \`/compact\`) — cada turno cuesta 5–6x más.`,
      yellow: (yellowK) => `Zona amarilla (>${yellowK}K): conviene ejecutar \`/compact\` antes de la siguiente subtarea.`,
      flagship: 'El modelo insignia hizo 4+ pasos en ventana grande — cambia a un modelo más ligero para ediciones rutinarias.',
      bloat: 'La principal caída de eficiencia es leer archivos/logs enormes sin filtrar (>14K tokens nuevos por paso).',
      approaching: (yellowK, leftK) => `Quedan ~${leftK}K tokens antes del umbral amarillo (${yellowK}K) — usa \`/compact\` al cambiar de tema.`,
      good: 'Buen ritmo: la caché funciona bien, no hace falta reiniciar el chat.',
    },
    hookFooter: '*(⚡ Cálculo instantáneo por hook — **0 tokens** gastados. Para análisis detallado, escribe `/costo analiza`)*',
    shareFooter: '*Medido con [Token HUD](https://github.com/4epexa/token-hud)*',
    noBrainDir: '> 📅 No se encontró el directorio `brain/`.',
    todayEmpty: (d) => `> 📅 **Hoy (${d}):** 0 sesiones activas por ahora.`,
    todayHeader: (d, cost, avg) => `> ### 📅 Resumen de hoy (${d}): \`${cost}\` • Eficiencia media: **${avg}/100**`,
    todayMeta: (cnt, steps, tok, sav) =>
      `> Sesiones activas: **${cnt}** • Pasos LLM: **${steps}** • Tokens procesados: **\`${tok}\`**` +
      (sav ? ` • ⚡ Ahorro por ruteo: **\`${sav}\`**` : ''),
    todayTbl: '> | Top sesiones | Pasos | Ventana máx. | Archivos | Score | Costo |',
  },
};

export function getDict(lang) {
  return DICT[normalizeLang(lang, 'en')] || DICT.en;
}
