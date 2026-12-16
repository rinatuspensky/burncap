import fs from 'node:fs';
import path from 'node:path';
import { getDict, getLocalDateStr, loadBurnCapSettings, aggregateOutcomeMetrics } from '../../core/index.mjs';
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

function resolveLang(lang) {
  return lang || loadBurnCapSettings().lang || 'ru';
}

function formatOutcomeSummaryLine(outcome, langCode) {
  if (!outcome || typeof outcome !== 'object') return '';
  const wasteStr = `${fmtUsd(outcome.waste?.totalUsd || 0)} (${outcome.waste?.pct || 0}%)`;
  if (outcome.mode === 'code') {
    const chk = outcome.checks || {};
    const chkLabel = chk.unverified
      ? (langCode === 'en' ? '⚠️ unverified' : langCode === 'es' ? '⚠️ sin verificar' : '⚠️ без проверки')
      : `✅ ${chk.green || 0}${chk.failed ? ` / ❌ ${chk.failed}` : ''}`;
    const verPrice = outcome.costPerVerified !== null && outcome.costPerVerified !== undefined
      ? (langCode === 'en'
        ? ` • Verified: \`${fmtUsd(outcome.costPerVerified)}\``
        : langCode === 'es'
          ? ` • Verificado: \`${fmtUsd(outcome.costPerVerified)}\``
          : ` • Цена пров.: \`${fmtUsd(outcome.costPerVerified)}\``)
      : '';
    if (langCode === 'en') {
      return `> 📊 **Outcome & waste:** \`+${outcome.linesAdded}/−${outcome.linesDeleted}\` (${outcome.editedFilesCount} files) • Rework: **${outcome.reworkPct}%** • Checks: **${chkLabel}**${verPrice} • Waste: **\`${wasteStr}\`**`;
    }
    if (langCode === 'es') {
      return `> 📊 **Resultado y pérdidas:** \`+${outcome.linesAdded}/−${outcome.linesDeleted}\` (${outcome.editedFilesCount} arch.) • Retrabajo: **${outcome.reworkPct}%** • Pruebas: **${chkLabel}**${verPrice} • Pérdidas: **\`${wasteStr}\`**`;
    }
    return `> 📊 **Результат и потери:** \`+${outcome.linesAdded}/−${outcome.linesDeleted}\` (${outcome.editedFilesCount} ф.) • Переделки: **${outcome.reworkPct}%** • Проверки: **${chkLabel}**${verPrice} • Потери: **\`${wasteStr}\`**`;
  }
  if (langCode === 'en') {
    return `> 📊 **Outcome & waste:** Chat • Interventions: **${outcome.interventions || 0}** • Waste: **\`${wasteStr}\`**`;
  }
  if (langCode === 'es') {
    return `> 📊 **Resultado y pérdidas:** Chat • Turnos: **${outcome.interventions || 0}** • Pérdidas: **\`${wasteStr}\`**`;
  }
  return `> 📊 **Результат и потери:** Чат • Реплик: **${outcome.interventions || 0}** • Потери: **\`${wasteStr}\`**`;
}

export function formatChatCard(stats, lang) {
  const langCode = resolveLang(lang);
  const d = getDict(langCode);
  if (!stats || stats.plannerSteps === 0) {
    return d.emptyChat;
  }

  const winIcon = stats.currentWindow >= RED_WINDOW ? '🔴' : stats.currentWindow >= YELLOW_WINDOW ? '🟡' : '🟢';
  const taxIcon = stats.stepMultiplier >= 7.0 ? '🔴' : stats.stepMultiplier >= 3.6 ? '🟡' : '🟢';
  const winPct = Math.round((stats.currentWindow / RED_WINDOW) * 100);
  const modeLabel = stats.isCodingMode
    ? d.modeCoding(stats.editedFilesCount)
    : d.modeResearch(stats.substantialReplies);

  const lines = [];
  const redK = Math.round(RED_WINDOW / 1000);
  const yellowK = Math.round(YELLOW_WINDOW / 1000);
  const winGrowthLabel = langCode === 'en' ? 'Window growth' : langCode === 'es' ? 'Crecimiento de ventana' : 'Рост окна';
  const winGrowthVal = langCode === 'en' ? `${stats.stepMultiplier}× vs start` : langCode === 'es' ? `${stats.stepMultiplier}× desde inicio` : `${stats.stepMultiplier}× от старта`;
  lines.push(`> ### 💰 ${d.chatTitle}: \`${fmtUsd(stats.grandCost)}\` (${d.apiEquiv}) • ${d.efficiency}: **${stats.score} / 100 (${stats.grade})**`);
  lines.push(`> \`${winIcon} ${d.window}: ${fmtTokens(stats.currentWindow)} / ${redK}K (${winPct}%)\` • \`${taxIcon} ${winGrowthLabel}: ${winGrowthVal}\` • \`${d.cache}: ${stats.cacheHitRate}%\` • \`${d.mode}: ${modeLabel}\``);
  const outcomeLine = formatOutcomeSummaryLine(stats.outcome, langCode);
  if (outcomeLine) lines.push(outcomeLine);
  lines.push('>');
  lines.push(`> | ${d.tblModel} | ${d.tblSteps} | ${d.tblFresh} | ${d.tblCache} | ${d.tblOut} | ${d.tblCost} | ${d.tblQuota} |`);
  lines.push('> | :--- | :---: | :---: | :---: | :---: | :---: | :--- |');

  for (const m of stats.byModel) {
    const sharePct = stats.grandCost > 0 ? Math.round((m.cost / stats.grandCost) * 100) : 0;
    const quotaLbl = m.quotaKey && d.quotaTiers?.[m.quotaKey] ? d.quotaTiers[m.quotaKey] : m.quotaLabel;
    lines.push(
      `> | **${m.label}** | ${m.steps} | \`${fmtTokens(m.inp)}\` | \`${fmtTokens(m.cache)}\` | \`${fmtTokens(m.out)}\` | **\`${fmtUsd(m.cost)}\`** | ${quotaLbl} (${sharePct}%) |`,
    );
  }

  if (stats.subByModel && stats.subByModel.length > 0) {
    for (const sm of stats.subByModel) {
      const subShare = stats.grandCost > 0 ? Math.round((sm.cost / stats.grandCost) * 100) : 0;
      const routeEntry = (stats.routingMap || []).find(
        (r) => r.actualModelId === sm.modelId && r.requestedModel && r.requestedModel !== 'unknown' && r.requestedModel !== sm.modelId,
      );
      const routeNote = routeEntry ? ` · \`${routeEntry.requestedModel}\`` : '';
      const subQuotaLbl = sm.quotaKey && d.quotaTiers?.[sm.quotaKey] ? d.quotaTiers[sm.quotaKey] : (sm.quotaLabel || d.childQuota);
      lines.push(
        `> | ↳ **${sm.label}** (\`${sm.modelId}\`${routeNote}) | ${sm.steps} | \`${fmtTokens(sm.inp)}\` | \`${fmtTokens(sm.cache)}\` | \`${fmtTokens(sm.out)}\` | **\`${fmtUsd(sm.cost)}\`** | ${subQuotaLbl} (${subShare}%) |`,
      );
    }
  } else if (stats.subagents.length > 0) {
    const subShare = stats.grandCost > 0 ? Math.round((stats.subCost / stats.grandCost) * 100) : 0;
    const subInp = stats.subagents.reduce((s, a) => s + a.totalInp, 0);
    const subCache = stats.subagents.reduce((s, a) => s + a.totalCache, 0);
    const subOut = stats.subagents.reduce((s, a) => s + a.totalOut, 0);
    const subSteps = stats.subagents.reduce((s, a) => s + a.plannerSteps, 0);
    lines.push(
      `> | **${d.subagents(stats.subagents.length)}** | ${subSteps} | \`${fmtTokens(subInp)}\` | \`${fmtTokens(subCache)}\` | \`${fmtTokens(subOut)}\` | **\`${fmtUsd(stats.subCost)}\`** | ${d.childQuota} (${subShare}%) |`,
    );
  }

  const switchNote = stats.modelSwitches > 0 ? d.switches(stats.modelSwitches) : '';
  lines.push(
    `> | **${d.totalRow}${switchNote}** | **${stats.grandSteps}** | **\`${fmtTokens(stats.grandInp)}\`** | **\`${fmtTokens(stats.grandCache)}\`** | **\`${fmtTokens(stats.grandOut)}\`** | **\`${fmtUsd(stats.grandCost)}\`** | **${fmtTokens(stats.grandTotalTokens)} ${d.tokShort}** |`,
  );

  if (stats.routingSavingsUsd >= 0.01 && stats.byModel.length > 1) {
    const savePct = Math.round((stats.routingSavingsUsd / stats.counterfactualMaxCost) * 100);
    lines.push('>');
    lines.push(
      `> ${d.routingSavings(fmtUsd(stats.routingSavingsUsd), savePct, stats.maxSpecLabel, fmtUsd(stats.counterfactualMaxCost), fmtUsd(stats.ownCost))}`,
    );
  }

  lines.push('>');
  lines.push(`> ${d.effHeader(stats.score)}`);

  if (stats.isCodingMode) {
    const perFile = stats.grandCost / Math.max(1, stats.editedFilesCount);
    lines.push(`> - ${d.usefulCoding(stats.editedFilesCount, stats.commandsRun, fmtUsd(perFile))}`);
  } else {
    const perReply = stats.grandCost / Math.max(1, stats.substantialReplies || stats.userTurns || 1);
    lines.push(`> - ${d.usefulResearch(fmtTokens(stats.grandOut), stats.substantialReplies, stats.commandsRun, fmtUsd(perReply))}`);
  }

  const { pBloat, pThrash, pWindow, pIdle } = stats.penalties;
  lines.push(`> - ${d.penBloat(pBloat, stats.truncatedToolOutputs, stats.largeSpikeSteps)}`);
  lines.push(`> - ${d.penThrash(pThrash + pIdle, stats.errorSteps, stats.hookBlocks, stats.repeatedFileEdits)}`);
  const penWindowLine = langCode === 'en'
    ? `**Window growth (\`−${pWindow} pts\`):** window \`${fmtTokens(stats.currentWindow)}\` (**${stats.stepMultiplier}× vs start**).`
    : langCode === 'es'
      ? `**Crecimiento de ventana (\`−${pWindow} pts\`):** ventana \`${fmtTokens(stats.currentWindow)}\` (**${stats.stepMultiplier}× desde inicio**).`
      : `**Рост окна (\`−${pWindow} б.\`):** окно \`${fmtTokens(stats.currentWindow)}\` (**${stats.stepMultiplier}× от старта**).`;
  lines.push(`> - ${penWindowLine}`);

  let tip = d.tips.good;
  const sr = stats.sessionReset;
  const processedTok = stats.totalProcessed ?? (stats.totalInp + stats.totalCache + stats.totalOut);
  const compacts = stats.compactCount || 0;
  if (sr?.shouldStartNewChat) {
    tip = stats.currentWindow >= RED_WINDOW
      ? d.tips.newChatUrgent(fmtTokens(processedTok), compacts)
      : d.tips.newChat(fmtTokens(processedTok), compacts);
  } else if (stats.currentWindow >= RED_WINDOW) {
    tip = d.tips.red(redK);
  } else if (stats.currentWindow >= YELLOW_WINDOW) {
    tip = d.tips.yellow(yellowK);
  } else if (stats.flagshipRoutineSteps >= 4) {
    tip = d.tips.flagship;
  } else if (stats.truncatedToolOutputs >= 2 || stats.largeSpikeSteps >= 1) {
    tip = d.tips.bloat;
  } else if (stats.currentWindow >= YELLOW_WINDOW - 15_000) {
    const left = Math.round((YELLOW_WINDOW - stats.currentWindow) / 1000);
    tip = d.tips.approaching(yellowK, left);
  }
  lines.push(`> - **${d.tipLabel}** ${tip}`);
  if (stats.unpricedModels && stats.unpricedModels.length > 0) {
    lines.push(`> - ${d.unknownWarning(stats.unpricedModels.join(', '))}`);
  }

  return lines.join('\n');
}

export function formatTodaySummary(pricing = loadPricing(), lang) {
  const langCode = resolveLang(lang);
  const d = getDict(langCode);
  if (!fs.existsSync(BRAIN_DIR)) {
    return d.noBrainDir;
  }
  const now = new Date();
  const todayStr = getLocalDateStr(now);
  const todayStartMs = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dirs = fs.readdirSync(BRAIN_DIR, { withFileTypes: true }).filter((entry) => entry.isDirectory());

  const todayChats = [];
  for (const dir of dirs) {
    const tf = path.join(BRAIN_DIR, dir.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tf)) continue;
    const stat = fs.statSync(tf);
    if (stat.mtimeMs < todayStartMs) continue;

    const single = analyzeSingleNoSubagents(dir.name, tf, pricing);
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
        outcome: single.outcome || null,
      });
    }
  }

  if (todayChats.length === 0) {
    return d.todayEmpty(todayStr);
  }

  todayChats.sort((a, b) => b.ownCost - a.ownCost);
  const totalCost = todayChats.reduce((s, c) => s + c.ownCost, 0);
  const totalSteps = todayChats.reduce((s, c) => s + c.plannerSteps, 0);
  const totalTokens = todayChats.reduce((s, c) => s + c.tokens, 0);
  const totalSavings = todayChats.reduce((s, c) => s + c.routingSavingsUsd, 0);
  const avgScore = Math.round(todayChats.reduce((s, c) => s + c.score, 0) / todayChats.length);

  const aggOutcome = aggregateOutcomeMetrics(
    todayChats.filter((c) => c.outcome).map((c) => ({ outcome: c.outcome, cost: c.ownCost })),
  );

  const lines = [];
  lines.push(d.todayHeader(todayStr, fmtUsd(totalCost), avgScore));
  lines.push(
    d.todayMeta(
      todayChats.length,
      totalSteps,
      fmtTokens(totalTokens),
      totalSavings >= 0.02 ? fmtUsd(totalSavings) : '',
    ),
  );
  if (aggOutcome.chatCount > 0) {
    const wasteStr = `${fmtUsd(aggOutcome.waste.totalUsd)} (${aggOutcome.waste.pct}%)`;
    const chk = aggOutcome.checks;
    const outcomeTodayLine = langCode === 'en'
      ? `> 📊 **Outcome & waste:** \`+${aggOutcome.linesAdded}/−${aggOutcome.linesDeleted}\` (${aggOutcome.editedFilesCount} files) • Rework: **${aggOutcome.reworkPct}%** • Checks: **✅ ${chk.green}**${chk.failed ? ` / ❌ ${chk.failed}` : ''} • Waste: **\`${wasteStr}\`**`
      : langCode === 'es'
        ? `> 📊 **Resultado y pérdidas:** \`+${aggOutcome.linesAdded}/−${aggOutcome.linesDeleted}\` (${aggOutcome.editedFilesCount} arch.) • Retrabajo: **${aggOutcome.reworkPct}%** • Pruebas: **✅ ${chk.green}**${chk.failed ? ` / ❌ ${chk.failed}` : ''} • Pérdidas: **\`${wasteStr}\`**`
        : `> 📊 **Результат и потери:** \`+${aggOutcome.linesAdded}/−${aggOutcome.linesDeleted}\` (${aggOutcome.editedFilesCount} ф.) • Переделки: **${aggOutcome.reworkPct}%** • Проверки: **✅ ${chk.green}**${chk.failed ? ` / ❌ ${chk.failed}` : ''} • Потери: **\`${wasteStr}\`**`;
    lines.push(outcomeTodayLine);
  }
  lines.push('>');
  lines.push(d.todayTbl);
  lines.push('> | :--- | :---: | :---: | :---: | :---: | :---: |');

  for (const c of todayChats.slice(0, 6)) {
    lines.push(
      `> | \`${c.convId.slice(0, 8)}\` | ${c.plannerSteps} | \`${fmtTokens(c.maxWindow)}\` | ${c.editedFilesCount} | **${c.score} (${c.grade})** | **\`${fmtUsd(c.ownCost)}\`** |`,
    );
  }

  return lines.join('\n');
}
