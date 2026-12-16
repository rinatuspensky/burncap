import fs from 'node:fs';
import path from 'node:path';
import { getLocalDateStr } from '../../core/index.mjs';
import { loadPricing, YELLOW_WINDOW, RED_WINDOW } from './pricing.mjs';
import { BRAIN_DIR, analyzeSingleNoSubagents } from './analyzer.mjs';
import { sliceConversationForDate } from './kpi-and-steps.mjs';

export function fmtTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return `${Math.round(n)}`;
}

export function fmtUsd(n) {
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 0.1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

export function formatChatCard(stats) {
  if (!stats || stats.plannerSteps === 0) {
    return '> 💰 **Чек чата:** `$0.00` • В этом чате ещё нет ответов модели.';
  }

  const winIcon = stats.currentWindow >= RED_WINDOW ? '🔴' : stats.currentWindow >= YELLOW_WINDOW ? '🟡' : '🟢';
  const taxIcon = stats.stepMultiplier >= 7.0 ? '🔴' : stats.stepMultiplier >= 3.6 ? '🟡' : '🟢';
  const winPct = Math.round((stats.currentWindow / RED_WINDOW) * 100);
  const modeLabel = stats.isCodingMode
    ? `Coding (${stats.editedFilesCount} файл.)`
    : `Research / Q&A (${stats.substantialReplies} отв.)`;

  const lines = [];
  const redK = Math.round(RED_WINDOW / 1000);
  const yellowK = Math.round(YELLOW_WINDOW / 1000);
  lines.push(`> ### 💰 Чек чата: \`${fmtUsd(stats.grandCost)}\` (API-экв.) • КПД: **${stats.score} / 100 (${stats.grade})**`);
  lines.push(`> \`${winIcon} Окно: ${fmtTokens(stats.currentWindow)} / ${redK}K (${winPct}%)\` • \`${taxIcon} Рост цены: ${stats.stepMultiplier}x\` • \`Кэш: ${stats.cacheHitRate}%\` • \`Режим: ${modeLabel}\``);
  lines.push('>');
  lines.push('> | Модель / Агент | Шагов LLM | Свежий вход | Чтение кэша | Выход | Стоимость | Вес лимита |');
  lines.push('> | :--- | :---: | :---: | :---: | :---: | :---: | :--- |');

  for (const m of stats.byModel) {
    const sharePct = stats.grandCost > 0 ? Math.round((m.cost / stats.grandCost) * 100) : 0;
    lines.push(
      `> | **${m.label}** | ${m.steps} | \`${fmtTokens(m.inp)}\` | \`${fmtTokens(m.cache)}\` | \`${fmtTokens(m.out)}\` | **\`${fmtUsd(m.cost)}\`** | ${m.quotaLabel} (${sharePct}%) |`,
    );
  }

  if (stats.subByModel && stats.subByModel.length > 0) {
    for (const sm of stats.subByModel) {
      const subShare = stats.grandCost > 0 ? Math.round((sm.cost / stats.grandCost) * 100) : 0;
      const routeEntry = (stats.routingMap || []).find(
        (r) => r.actualModelId === sm.modelId && r.requestedModel && r.requestedModel !== 'unknown' && r.requestedModel !== sm.modelId,
      );
      const routeNote = routeEntry ? ` · *запрос \`${routeEntry.requestedModel}\`*` : '';
      lines.push(
        `> | ↳ Субагент: **${sm.label}** (\`${sm.modelId}\`${routeNote}) | ${sm.steps} | \`${fmtTokens(sm.inp)}\` | \`${fmtTokens(sm.cache)}\` | \`${fmtTokens(sm.out)}\` | **\`${fmtUsd(sm.cost)}\`** | ${sm.quotaLabel || '🟢 Дочерний'} (${subShare}%) |`,
      );
    }
  } else if (stats.subagents.length > 0) {
    const subShare = stats.grandCost > 0 ? Math.round((stats.subCost / stats.grandCost) * 100) : 0;
    const subInp = stats.subagents.reduce((s, a) => s + a.totalInp, 0);
    const subCache = stats.subagents.reduce((s, a) => s + a.totalCache, 0);
    const subOut = stats.subagents.reduce((s, a) => s + a.totalOut, 0);
    const subSteps = stats.subagents.reduce((s, a) => s + a.plannerSteps, 0);
    lines.push(
      `> | **Субагенты (${stats.subagents.length})** | ${subSteps} | \`${fmtTokens(subInp)}\` | \`${fmtTokens(subCache)}\` | \`${fmtTokens(subOut)}\` | **\`${fmtUsd(stats.subCost)}\`** | 🟢 Дочерние (${subShare}%) |`,
    );
  }

  const switchNote = stats.modelSwitches > 0 ? ` (${stats.modelSwitches} перекл.)` : '';
  lines.push(
    `> | **Итого по чату${switchNote}** | **${stats.grandSteps}** | **\`${fmtTokens(stats.grandInp)}\`** | **\`${fmtTokens(stats.grandCache)}\`** | **\`${fmtTokens(stats.grandOut)}\`** | **\`${fmtUsd(stats.grandCost)}\`** | **${fmtTokens(stats.grandTotalTokens)} ток.** |`,
  );

  if (stats.routingSavingsUsd >= 0.01 && stats.byModel.length > 1) {
    const savePct = Math.round((stats.routingSavingsUsd / stats.counterfactualMaxCost) * 100);
    lines.push('>');
    lines.push(
      `> ⚡ **Экономия переключением моделей:** **\`−${fmtUsd(stats.routingSavingsUsd)}\` (\`−${savePct}%\`)** — *на одном ${stats.maxSpecLabel} вышло бы \`${fmtUsd(stats.counterfactualMaxCost)}\` вместо \`${fmtUsd(stats.ownCost)}\`.*`,
    );
  }

  lines.push('>');
  lines.push(`> **📊 КПД чата (${stats.score}/100):**`);

  if (stats.isCodingMode) {
    const perFile = stats.grandCost / Math.max(1, stats.editedFilesCount);
    const locTag =
      stats.grossLinesAdded > 0
        ? `, строк: **+${stats.grossLinesAdded}** (\`${fmtUsd(stats.costPer1kLoc)} / 1K\` строк)`
        : '';
    const qaTag =
      stats.greenChecks > 0 || stats.gitCommits > 0
        ? `, проверок: **${stats.greenChecks}**, коммитов: **${stats.gitCommits}**`
        : '';
    lines.push(
      `> - **Полезная работа:** изменено файлов: **${stats.editedFilesCount}**${locTag}, команд: **${stats.commandsRun}**${qaTag} → **\`${fmtUsd(perFile)}\` за файл**.`,
    );
  } else {
    const perReply = stats.grandCost / Math.max(1, stats.substantialReplies || stats.userTurns || 1);
    lines.push(
      `> - **Полезный выход:** \`${fmtTokens(stats.grandOut)}\` токенов ответа (${stats.substantialReplies} развернутых отв., команд: ${stats.commandsRun}) → **\`${fmtUsd(perReply)}\` за ответ**.`,
    );
  }

  const { pBloat, pThrash, pWindow, pIdle } = stats.penalties;
  lines.push(
    `> - **Сырые логи и дампы (\`−${pBloat} б.\`):** обрезок вывода: **${stats.truncatedToolOutputs}**, резких вбросов >14K свежих токенов: **${stats.largeSpikeSteps}**.`,
  );
  lines.push(
    `> - **Холостые шаги и ошибки (\`−${pThrash + pIdle} б.\`):** ошибок инструментов: **${stats.errorSteps}** (стопов защиты: ${stats.hookBlocks}), повторных правок: **${stats.repeatedFileEdits}**.`,
  );
  lines.push(
    `> - **Рост цены окна (\`−${pWindow} б.\`):** окно \`${fmtTokens(stats.currentWindow)}\` — каждый новый шаг стоит как **${stats.stepMultiplier}x** стартового.`,
  );

  let tip = 'Кэш работает чисто, можно продолжать в этом чате.';
  const sr = stats.sessionReset;
  const processedTok = stats.totalProcessed ?? (stats.totalInp + stats.totalCache + stats.totalOut);
  const compactNote = (stats.compactCount || 0) >= 2 ? `, сжатий: ${stats.compactCount}` : '';
  if (sr?.shouldStartNewChat) {
    if (stats.currentWindow >= RED_WINDOW) {
      tip = `Прошло ${fmtTokens(processedTok)} токенов (окно >${redK}K${compactNote}) — сохрани итог и открой **новый чат** вместо \`/compact\`, иначе модель начнёт терять детали и чаще ошибаться.`;
    } else {
      tip = `Прошло ${fmtTokens(processedTok)} токенов${compactNote ? ` (${compactNote.slice(2)})` : ''} — перед следующей задачей лучше начать **новый чат** вместо \`/compact\`, чтобы сохранить качество.`;
    }
  } else if (stats.currentWindow >= RED_WINDOW) {
    tip = `Красная зона (>${redK}K): сохрани итог и открой **новый чат** или вызови \`/compact\` — каждый шаг в 5–6 раз дороже нормы.`;
  } else if (stats.currentWindow >= YELLOW_WINDOW) {
    tip = `Жёлтая зона (>${yellowK}K): перед следующей подзадачей выгодно сделать \`/compact\`.`;
  } else if (stats.flagshipRoutineSteps >= 4) {
    tip = 'Флагман сделал 4+ шагов на большом окне — для рутинных правок переключись на Hydrogen / Flash.';
  } else if (stats.truncatedToolOutputs >= 2 || stats.largeSpikeSteps >= 1) {
    tip = 'Основная просадка КПД — чтение крупных файлов и логов без фильтра (`>14K` свежих токенов за шаг).';
  } else if (stats.currentWindow >= YELLOW_WINDOW - 15_000) {
    const left = Math.round((YELLOW_WINDOW - stats.currentWindow) / 1000);
    tip = `До жёлтого порога (${yellowK}K) осталось ~${left}K токенов — при смене темы сделай \`/compact\`.`;
  }
  lines.push(`> - **💡 Совет:** ${tip}`);
  if (stats.unpricedModels && stats.unpricedModels.length > 0) {
    lines.push(`> - **⚠️ Нетарифицированные модели (посчитаны по fallback):** \`${stats.unpricedModels.join('`, `')}\``);
  }

  return lines.join('\n');
}

export function formatTodaySummary(pricing = loadPricing()) {
  if (!fs.existsSync(BRAIN_DIR)) {
    return '> 📅 Папка `brain/` не найдена.';
  }
  const now = new Date();
  const todayStr = getLocalDateStr(now);
  const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dirs = fs.readdirSync(BRAIN_DIR, { withFileTypes: true }).filter((d) => d.isDirectory());

  const todayChats = [];
  for (const d of dirs) {
    const tf = path.join(BRAIN_DIR, d.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tf)) continue;
    const stat = fs.statSync(tf);
    if (stat.mtimeMs < todayStartMs) continue;

    const single = analyzeSingleNoSubagents(d.name, tf, pricing);
    const daySlice = sliceConversationForDate(single, todayStr, pricing, stat.mtimeMs);
    if (daySlice && daySlice.steps > 0) {
      todayChats.push({
        convId: single.convId,
        editedFilesCount: single.editedFilesCount,
        score: single.score,
        grade: single.grade,
        ownCost: daySlice.cost,
        plannerSteps: daySlice.steps,
        tokens: daySlice.tokens,
        maxWindow: daySlice.maxWindow,
        routingSavingsUsd: daySlice.routingSavings,
      });
    }
  }

  if (todayChats.length === 0) {
    return `> 📅 **Расход за сегодня (${todayStr}):** пока 0 активных чатов.`;
  }

  todayChats.sort((a, b) => b.ownCost - a.ownCost);
  const totalCost = todayChats.reduce((s, c) => s + c.ownCost, 0);
  const totalSteps = todayChats.reduce((s, c) => s + c.plannerSteps, 0);
  const totalTokens = todayChats.reduce((s, c) => s + c.tokens, 0);
  const totalSavings = todayChats.reduce((s, c) => s + c.routingSavingsUsd, 0);
  const avgScore = Math.round(todayChats.reduce((s, c) => s + c.score, 0) / todayChats.length);

  const lines = [];
  lines.push(
    `> ### 📅 Сводка за сегодня (${todayStr}): \`${fmtUsd(totalCost)}\` • Средний КПД: **${avgScore}/100**`,
  );
  lines.push(
    `> Активных сессий (вкл. сабагентов): **${todayChats.length}** • Шагов LLM: **${totalSteps}** • Токенов прокачано: **\`${fmtTokens(totalTokens)}\`**` +
      (totalSavings >= 0.02 ? ` • ⚡ Сэкономлено переключением моделей: **\`${fmtUsd(totalSavings)}\`**` : ''),
  );
  lines.push('>');
  lines.push('> | Топ чатов дня (ID) | Шагов | Пик окна | Файлов | КПД | Стоимость |');
  lines.push('> | :--- | :---: | :---: | :---: | :---: | :---: |');

  for (const c of todayChats.slice(0, 6)) {
    lines.push(
      `> | \`${c.convId.slice(0, 8)}\` | ${c.plannerSteps} | \`${fmtTokens(c.maxWindow)}\` | ${c.editedFilesCount} | **${c.score} (${c.grade})** | **\`${fmtUsd(c.ownCost)}\`** |`,
    );
  }

  return lines.join('\n');
}
