/**
 * Antigravity Chat Cost & Integral Efficiency Analyzer (/цена | /cost)
 *
 * Works in 2 modes:
 *  1. PreInvocation Hook (stdin JSON): intercepts `/цена` / `/cost` / `цена:` with 0 model tokens!
 *  2. CLI (`node calc-chat-cost.mjs [--conv <id>] [--today] [--json]`): standalone report.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PRICING_FILE = path.join(__dirname, 'model-pricing.json');
const BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');

const YELLOW_WINDOW = 80_000;
const RED_WINDOW = 140_000;
const START_BASELINE_WINDOW = 22_000;

const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

function loadPricing() {
  try {
    return JSON.parse(fs.readFileSync(PRICING_FILE, 'utf8'));
  } catch {
    return {
      tieredThreshold: 200_000,
      defaultModel: {
        label: 'Default Model',
        tier: 'light',
        input: 0.5,
        cacheRead: 0.05,
        output: 3.0,
        tieredMultiplier: 1.5,
        quotaWeight: 0.5,
        quotaLabel: '🟢 Низкий',
      },
      models: {},
    };
  }
}

function getModelSpec(pricing, modelId) {
  if (modelId && pricing.models?.[modelId]) {
    return pricing.models[modelId];
  }
  const id = String(modelId || '').toLowerCase();
  if (id.includes('opus')) return pricing.models['claude-opus-5-5-low'] || pricing.defaultModel;
  if (id.includes('sonnet')) return pricing.models['claude-sonnet-5-5-low'] || pricing.defaultModel;
  if (id.includes('xhigh')) return pricing.models['gemini-4-hydrogen-tiered-xhigh'] || pricing.defaultModel;
  if (id.includes('high')) return pricing.models['gemini-4-hydrogen-tiered-high'] || pricing.defaultModel;
  if (id.includes('hydrogen')) return pricing.models['gemini-4-hydrogen-medium'] || pricing.defaultModel;
  if (id.includes('neon')) return pricing.models['gemini-4-neon-medium'] || pricing.defaultModel;
  if (id.includes('flash')) return pricing.models['gemini-3.8-flash-medium'] || pricing.defaultModel;
  return {
    ...pricing.defaultModel,
    label: modelId || pricing.defaultModel.label,
  };
}

function calcStepCost(spec, tieredThreshold, inp, cache, out) {
  const win = inp + cache;
  const mult = win > tieredThreshold ? (spec.tieredMultiplier || 2.0) : 1.0;
  const costIn = (inp / 1_000_000) * spec.input * mult;
  const costCache = (cache / 1_000_000) * spec.cacheRead * mult;
  const costOut = (out / 1_000_000) * spec.output * mult;
  return costIn + costCache + costOut;
}

function fmtTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(2)}K`;
  return `${Math.round(n)}`;
}

function fmtUsd(n) {
  if (n === 0) return '$0.00';
  if (n < 0.01) return `$${n.toFixed(4)}`;
  if (n < 0.1) return `$${n.toFixed(3)}`;
  return `$${n.toFixed(2)}`;
}

function resolveTranscript(convId, explicitPath = '') {
  if (explicitPath && fs.existsSync(explicitPath)) return explicitPath;
  if (!convId || convId === 'unknown') return '';
  const candidate = path.join(BRAIN_DIR, convId, '.system_generated', 'logs', 'transcript.jsonl');
  return fs.existsSync(candidate) ? candidate : '';
}

/**
 * Analyzes a conversation transcript (+ discovered child subagent transcripts up to depth 1).
 */
export function analyzeConversation(convId, explicitTranscriptPath = '', pricing = loadPricing(), visited = new Set()) {
  if (visited.has(convId)) return null;
  visited.add(convId);

  const transcriptPath = resolveTranscript(convId, explicitTranscriptPath);
  if (!transcriptPath) return null;

  const raw = fs.readFileSync(transcriptPath, 'utf8');
  const lines = raw.split('\n').filter(Boolean);

  const byModel = new Map();
  const stepTokens = []; // { modelId, inp, cache, out, win }
  const timeline = []; // time-series for HUD chart
  const editedFiles = new Set();
  const fileEditCounts = new Map();
  const subagentIds = new Set();

  let plannerSteps = 0;
  let userTurns = 0;
  let modelSwitches = 0;
  let prevModel = '';

  let totalInp = 0;
  let totalCache = 0;
  let totalOut = 0;
  let currentWindow = 0;
  let startWindow = 0;
  let maxWindow = 0;
  let windowSum = 0;

  let truncatedToolOutputs = 0;
  let largeSpikeSteps = 0;
  let errorSteps = 0;
  let hookBlocks = 0;
  let commandsRun = 0;
  let substantialReplies = 0;
  let subagentCallsPending = 0;

  let prevWin = 0;
  let pendingToolKinds = [];
  let pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };

  function classifyToolCall(tc) {
    const name = String(tc?.name || '');
    const args = tc?.args || {};
    if (name === 'run_command' || name === 'manage_task') return 'terminal';
    if (name === 'read_file' || name === 'edit_file' || name === 'write_file') {
      const p = String(args.Path || '').toLowerCase().replace(/\\/g, '/');
      if (
        p.includes('skill.md') ||
        p.includes('agents.md') ||
        p.includes('readme.md') ||
        p.includes('implementation_plan') ||
        p.includes('north_star') ||
        p.includes('walkthrough.md') ||
        p.includes('instructions.md') ||
        p.includes('/skills/') ||
        p.includes('/rules/') ||
        p.includes('/builtin/') ||
        p.includes('/brain/') ||
        p.includes('/mcp/') ||
        (p.includes('/.gemini/') && p.endsWith('.md'))
      ) {
        return 'docs';
      }
      return 'code';
    }
    if (name === 'call_mcp_tool') {
      const srv = String(args.ServerName || '').toLowerCase();
      if (srv === 'context7' || srv === 'memory') return 'docs';
      return 'code';
    }
    if (name === 'search_web' || name === 'read_resource' || name === 'list_resources') return 'docs';
    return 'docs';
  }

  for (const line of lines) {
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      continue;
    }

    if (obj.type === 'USER_INPUT') {
      userTurns += 1;
      const txt = String(obj.content || '');
      const hasImg =
        txt.includes('.user_uploaded') ||
        txt.includes('image/') ||
        /\.(png|jpe?g|webp|gif)\b/i.test(txt) ||
        Array.isArray(obj.attachments) && obj.attachments.length > 0;
      pendingWeights.user += Math.max(120, txt.length) + (hasImg ? 4000 : 0);
      continue;
    }

    if (obj.type === 'PLANNER_RESPONSE') {
      plannerSteps += 1;
      const modelId = obj.model || 'unknown';
      const switchedHere = Boolean(prevModel && prevModel !== modelId);
      if (switchedHere) {
        modelSwitches += 1;
      }
      prevModel = modelId;

      const inp = Number(obj.input_tokens || 0);
      const cache = Number(obj.cache_read_tokens || 0);
      const rawOut = Number(obj.output_tokens || 0);
      const explicitThink = Number(obj.thinking_tokens || 0);
      const out = rawOut + explicitThink;
      const win = inp + cache;

      // Separate visible answer/tool_calls from reasoning (thinking) tokens
      let outThink = 0;
      let outAnswer = out;
      if (explicitThink > 0) {
        outThink = explicitThink;
        outAnswer = rawOut;
      } else if (out > 0) {
        const thinkChars = typeof obj.thinking === 'string' ? obj.thinking.length : 0;
        const ansChars =
          (typeof obj.content === 'string' ? obj.content.length : 0) +
          (Array.isArray(obj.tool_calls) && obj.tool_calls.length > 0 ? JSON.stringify(obj.tool_calls).length : 0);
        const estAns = Math.round(ansChars / 3.2);
        const estThink = Math.round(thinkChars / 3.2);
        const residual = Math.max(0, out - estAns);
        if (thinkChars > 0) {
          if (estAns + estThink > out && estAns + estThink > 0) {
            outThink = Math.round(out * (estThink / (estAns + estThink)));
          } else {
            outThink = Math.min(out, Math.max(residual, estThink));
          }
        } else if (residual > 0 && out > estAns * 1.15) {
          outThink = Math.min(out, residual);
        }
        outAnswer = Math.max(0, out - outThink);
      }

      if (plannerSteps === 1 && win > 0) startWindow = win;
      if (win > 0) {
        currentWindow = win;
        windowSum += win;
        if (win > maxWindow) maxWindow = win;
      }
      if (plannerSteps > 1 && inp >= 14_000) {
        largeSpikeSteps += 1;
      }

      const compactedHere = plannerSteps > 1 && prevWin >= 40_000 && win > 0 && win < prevWin * 0.55;

      let inpCacheRebuild = 0;
      let inpCode = 0;
      let inpDocs = 0;
      let inpTerm = 0;
      let inpUser = 0;

      if (plannerSteps === 1) {
        // Step 1: baseline system prompt/rules (docs) + first user input
        const uEst = Math.min(Math.round(inp * 0.4), Math.round(pendingWeights.user / 3.5));
        inpUser = uEst;
        inpDocs = Math.max(0, inp - uEst);
      } else {
        if (!compactedHere && prevWin > 0 && cache < prevWin * 0.75 && inp > 5_000) {
          const dropped = Math.max(0, prevWin - cache);
          inpCacheRebuild = Math.min(inp, dropped);
        }
        const netFresh = Math.max(0, inp - inpCacheRebuild);
        if (compactedHere) {
          // Compact summary + system prompt goes to docs; user turn if any to user
          const wSum = pendingWeights.user + 12000;
          inpUser = Math.round(netFresh * (pendingWeights.user / wSum));
          inpDocs = Math.max(0, netFresh - inpUser);
        } else {
          const wTotal = pendingWeights.code + pendingWeights.docs + pendingWeights.terminal + pendingWeights.user;
          if (wTotal > 0) {
            inpCode = Math.round(netFresh * (pendingWeights.code / wTotal));
            inpDocs = Math.round(netFresh * (pendingWeights.docs / wTotal));
            inpTerm = Math.round(netFresh * (pendingWeights.terminal / wTotal));
            inpUser = Math.max(0, netFresh - inpCode - inpDocs - inpTerm);
          } else {
            inpDocs = netFresh;
          }
        }
      }

      if (win > 0) prevWin = win;
      pendingWeights = { code: 0, docs: 0, terminal: 0, user: 0 };
      pendingToolKinds = [];

      totalInp += inp;
      totalCache += cache;
      totalOut += out;
      stepTokens.push({ modelId, inp, cache, out, win });

      const spec = getModelSpec(pricing, modelId);
      const stepCost = calcStepCost(spec, pricing.tieredThreshold || 200_000, inp, cache, out);
      const prevCumCost = timeline.length > 0 ? timeline[timeline.length - 1].cumCost : 0;
      timeline.push({
        idx: plannerSteps,
        ts: obj.created_at || '',
        model: spec.label,
        win,
        inp,
        inpCacheRebuild,
        inpCode,
        inpDocs,
        inpTerm,
        inpUser,
        cache,
        out,
        outAnswer,
        outThink,
        stepCost,
        cumCost: prevCumCost + stepCost,
        switched: switchedHere,
        compacted: compactedHere,
      });
      const prevAgg = byModel.get(modelId) || {
        modelId,
        label: spec.label,
        quotaLabel: spec.quotaLabel,
        quotaWeight: spec.quotaWeight,
        steps: 0,
        inp: 0,
        cache: 0,
        out: 0,
        cost: 0,
      };
      prevAgg.steps += 1;
      prevAgg.inp += inp;
      prevAgg.cache += cache;
      prevAgg.out += out;
      prevAgg.cost += stepCost;
      byModel.set(modelId, prevAgg);

      if (typeof obj.content === 'string' && obj.content.trim().length >= 220) {
        substantialReplies += 1;
      }

      if (Array.isArray(obj.tool_calls)) {
        for (const tc of obj.tool_calls) {
          pendingToolKinds.push(classifyToolCall(tc));
          const name = tc?.name || '';
          const args = tc?.args || {};
          if (name === 'edit_file' || name === 'write_file') {
            const p = String(args.Path || '').replace(/^"+|"+$/g, '');
            if (p && !p.includes('\\scratch\\inspect-')) {
              editedFiles.add(p);
              fileEditCounts.set(p, (fileEditCounts.get(p) || 0) + 1);
            }
          } else if (name === 'run_command') {
            commandsRun += 1;
          } else if (name === 'invoke_subagent') {
            subagentCallsPending += 1;
          } else if (name === 'send_message' && args.Recipient) {
            const rec = String(args.Recipient).replace(/^"+|"+$/g, '');
            if (UUID_RE.test(rec) && rec !== convId) subagentIds.add(rec);
            UUID_RE.lastIndex = 0;
          }
        }
      }
      continue;
    }

    if (obj.type === 'GENERIC' || obj.type === 'ERROR_MESSAGE') {
      const content = String(obj.content || '');
      const errText = String(obj.error || '');

      const kind = pendingToolKinds.length > 0 ? pendingToolKinds.shift() : 'docs';
      const weight = Math.max(80, content.length + errText.length);
      pendingWeights[kind] = (pendingWeights[kind] || 0) + weight;

      if (subagentCallsPending > 0) {
        const matches = content.match(UUID_RE) || [];
        for (const m of matches) {
          if (m !== convId && fs.existsSync(path.join(BRAIN_DIR, m))) {
            subagentIds.add(m);
          }
        }
        subagentCallsPending = Math.max(0, subagentCallsPending - 1);
      }

      if (obj.status === 'ERROR' || obj.type === 'ERROR_MESSAGE') {
        errorSteps += 1;
        if (errText.includes('hook') || content.includes('anti-bloat-guard') || content.includes('thrashing-watchdog')) {
          hookBlocks += 1;
        }
      }

      const isRealToolTruncation =
        content.includes("The tool's output was truncated") ||
        content.includes('Partial read (lines');

      if (isRealToolTruncation) {
        truncatedToolOutputs += 1;
      }
    }
  }

  // Analyze child subagents (depth 1)
  const subagents = [];
  for (const subId of subagentIds) {
    if (visited.size > 15) break;
    const subStats = analyzeConversation(subId, '', pricing, visited);
    if (subStats && subStats.plannerSteps > 0) {
      subagents.push(subStats);
    }
  }

  const subCost = subagents.reduce((s, a) => s + a.ownCost, 0);
  const subInp = subagents.reduce((s, a) => s + a.totalInp, 0);
  const subCache = subagents.reduce((s, a) => s + a.totalCache, 0);
  const subOut = subagents.reduce((s, a) => s + a.totalOut, 0);
  const subSteps = subagents.reduce((s, a) => s + a.plannerSteps, 0);

  const ownCost = [...byModel.values()].reduce((s, m) => s + m.cost, 0);
  const grandCost = ownCost + subCost;
  const grandInp = totalInp + subInp;
  const grandCache = totalCache + subCache;
  const grandOut = totalOut + subOut;
  const grandSteps = plannerSteps + subSteps;
  const grandTotalTokens = grandInp + grandCache + grandOut;

  // Counterfactual savings from switching models (compared to running all steps on the pricier model used in chat)
  let maxSpec = null;
  for (const mId of byModel.keys()) {
    const sp = getModelSpec(pricing, mId);
    if (!maxSpec || sp.output > maxSpec.output) maxSpec = sp;
  }
  let counterfactualMaxCost = ownCost;
  if (maxSpec && byModel.size > 1) {
    counterfactualMaxCost = stepTokens.reduce(
      (sum, st) => sum + calcStepCost(maxSpec, pricing.tieredThreshold || 200_000, st.inp, st.cache, st.out),
      0,
    );
  }
  const routingSavingsUsd = Math.max(0, counterfactualMaxCost - ownCost);

  // Check if flagship model is doing too many routine steps on large window without edits
  let flagshipRoutineSteps = 0;
  for (const st of stepTokens) {
    const sp = getModelSpec(pricing, st.modelId);
    if (sp.tier === 'flagship' && st.win >= 80_000) {
      flagshipRoutineSteps += 1;
    }
  }

  // Repeated edits on same file (>3 times = thrashing indicator)
  let repeatedFileEdits = 0;
  for (const count of fileEditCounts.values()) {
    if (count > 3) repeatedFileEdits += count - 3;
  }

  // Integral Efficiency Score (0..100)
  // 1. Bloat Penalty (0..35): truncated tool outputs + huge uncached token spikes (>14K fresh tokens in 1 step)
  const pBloat = Math.min(35, truncatedToolOutputs * 4 + largeSpikeSteps * 5);

  // 2. Thrash Penalty (0..25): tool errors, hook blocks, repeated edits on the same file
  const pThrash = Math.min(25, errorSteps * 4 + repeatedFileEdits * 3);

  // 3. Window Tax Penalty (0..20): average context window bloat
  const avgWindow = plannerSteps > 0 ? windowSum / plannerSteps : 0;
  const pWindow = avgWindow <= 35_000
    ? 0
    : Math.min(20, Math.round(((avgWindow - 35_000) / 105_000) * 20));

  // 4. Output / Idle Ratio Penalty (0..20)
  const isCodingMode = editedFiles.size > 0;
  const usefulUnits = isCodingMode
    ? editedFiles.size + substantialReplies * 0.4
    : Math.max(1, substantialReplies + userTurns * 0.5);
  const stepsPerUnit = plannerSteps / Math.max(1, usefulUnits);
  const pIdle = stepsPerUnit <= 4.5
    ? 0
    : Math.min(20, Math.round((stepsPerUnit - 4.5) * 2.5));

  // Bonus (+0..5) for smart model routing savings
  const routingBonus = routingSavingsUsd >= 0.05 ? Math.min(5, Math.round((routingSavingsUsd / Math.max(0.01, counterfactualMaxCost)) * 8)) : 0;

  const score = Math.max(0, Math.min(100, Math.round(100 - pBloat - pThrash - pWindow - pIdle + routingBonus)));

  const grade =
    score >= 92 ? 'S' :
    score >= 85 ? 'A' :
    score >= 78 ? 'B+' :
    score >= 70 ? 'B' :
    score >= 58 ? 'C' : 'D';

  const cacheHitRate = (grandInp + grandCache) > 0
    ? Math.round((grandCache / (grandInp + grandCache)) * 100)
    : 0;

  const stepMultiplier = currentWindow > 0
    ? Number((currentWindow / Math.max(15_000, startWindow || START_BASELINE_WINDOW)).toFixed(1))
    : 1.0;

  return {
    convId,
    plannerSteps,
    grandSteps,
    userTurns,
    modelSwitches,
    byModel: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    subagents,
    totalInp,
    totalCache,
    totalOut,
    grandInp,
    grandCache,
    grandOut,
    grandTotalTokens,
    ownCost,
    subCost,
    grandCost,
    currentWindow,
    maxWindow,
    avgWindow,
    startWindow: startWindow || START_BASELINE_WINDOW,
    stepMultiplier,
    cacheHitRate,
    isCodingMode,
    editedFilesCount: editedFiles.size,
    commandsRun,
    substantialReplies,
    truncatedToolOutputs,
    largeSpikeSteps,
    errorSteps,
    hookBlocks,
    repeatedFileEdits,
    flagshipRoutineSteps,
    routingSavingsUsd,
    counterfactualMaxCost,
    maxSpecLabel: maxSpec?.label || '',
    penalties: { pBloat, pThrash, pWindow, pIdle, routingBonus },
    score,
    grade,
    timeline,
  };
}

export function formatChatCard(stats) {
  if (!stats || stats.plannerSteps === 0) {
    return '> 💰 **Чек беседы:** `$0.00` • В этом чате ещё нет завершённых шагов модели (0 токенов).';
  }

  const winIcon = stats.currentWindow >= RED_WINDOW ? '🔴' : stats.currentWindow >= YELLOW_WINDOW ? '🟡' : '🟢';
  const taxIcon = stats.stepMultiplier >= 7.0 ? '🔴' : stats.stepMultiplier >= 3.6 ? '🟡' : '🟢';
  const winPct = Math.round((stats.currentWindow / RED_WINDOW) * 100);
  const modeLabel = stats.isCodingMode
    ? `Coding (${stats.editedFilesCount} файл.)`
    : `Research / Q&A (${stats.substantialReplies} отв.)`;

  const lines = [];
  lines.push(`> ### 💰 Чек беседы: \`${fmtUsd(stats.grandCost)}\` (API-экв.) • КПД: **${stats.score} / 100 (${stats.grade})**`);
  lines.push(`> \`${winIcon} Окно: ${fmtTokens(stats.currentWindow)} / 140K (${winPct}%)\` • \`${taxIcon} Налог на контекст: ${stats.stepMultiplier}x\` • \`Кэш: ${stats.cacheHitRate}%\` • \`Режим: ${modeLabel}\``);
  lines.push('>');
  lines.push('> | Модель / Агент | Шагов LLM | Свежий вход | Чтение кэша | Выход | Стоимость | Вес лимита |');
  lines.push('> | :--- | :---: | :---: | :---: | :---: | :---: | :--- |');

  for (const m of stats.byModel) {
    const sharePct = stats.grandCost > 0 ? Math.round((m.cost / stats.grandCost) * 100) : 0;
    lines.push(
      `> | **${m.label}** | ${m.steps} | \`${fmtTokens(m.inp)}\` | \`${fmtTokens(m.cache)}\` | \`${fmtTokens(m.out)}\` | **\`${fmtUsd(m.cost)}\`** | ${m.quotaLabel} (${sharePct}%) |`,
    );
  }

  if (stats.subagents.length > 0) {
    const subShare = stats.grandCost > 0 ? Math.round((stats.subCost / stats.grandCost) * 100) : 0;
    const subInp = stats.subagents.reduce((s, a) => s + a.totalInp, 0);
    const subCache = stats.subagents.reduce((s, a) => s + a.totalCache, 0);
    const subOut = stats.subagents.reduce((s, a) => s + a.totalOut, 0);
    const subSteps = stats.subagents.reduce((s, a) => s + a.plannerSteps, 0);
    lines.push(
      `> | **Сабагенты (${stats.subagents.length} шт.)** | ${subSteps} | \`${fmtTokens(subInp)}\` | \`${fmtTokens(subCache)}\` | \`${fmtTokens(subOut)}\` | **\`${fmtUsd(stats.subCost)}\`** | 🟢 Дочерние (${subShare}%) |`,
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
  lines.push(`> **📊 Интегральная эффективность (${stats.score}/100):**`);

  if (stats.isCodingMode) {
    const perFile = stats.grandCost / Math.max(1, stats.editedFilesCount);
    lines.push(
      `> - **Полезная работа:** изменено файлов: **${stats.editedFilesCount}**, команд: **${stats.commandsRun}** → **\`${fmtUsd(perFile)}\` за файл**.`,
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
    `> - **Холостые шаги и ошибки (\`−${pThrash + pIdle} б.\`):** ошибок тулов: **${stats.errorSteps}** (блоков защиты: ${stats.hookBlocks}), повторов правок одного файла: **${stats.repeatedFileEdits}**.`,
  );
  lines.push(
    `> - **Налог на размер окна (\`−${pWindow} б.\`):** окно \`${fmtTokens(stats.currentWindow)}\` — каждый новый вопрос сейчас стоит как **${stats.stepMultiplier}x** стартового шага.`,
  );

  // Actionable tip
  let tip = 'Чистый темп: кэш работает эффективно, смена чата не требуется.';
  if (stats.currentWindow >= RED_WINDOW) {
    tip = 'Красная зона (>140K)! Сохрани итог в файл и открой **новый чат** (или нажми `/compact`) — сейчас каждый вопрос в 5–6 раз дороже нормы.';
  } else if (stats.currentWindow >= YELLOW_WINDOW) {
    tip = 'Жёлтая зона (>80K): перед следующей подзадачей выгодно нажать `/compact`.';
  } else if (stats.flagshipRoutineSteps >= 4) {
    tip = 'Флагманская модель сделала 4+ шагов на большом окне — для рутинных правок выгодно переключить на Carbon / Neon.';
  } else if (stats.truncatedToolOutputs >= 2 || stats.largeSpikeSteps >= 1) {
    tip = 'Основная просадка КПД — чтение крупных файлов/выводов без фильтра (`>14K` свежих токенов за шаг).';
  } else if (stats.currentWindow >= 65_000) {
    const left = Math.round((YELLOW_WINDOW - stats.currentWindow) / 1000);
    tip = `До жёлтого порога (80K) осталось ~${left}K токенов — при смене темы используй \`/compact\`.`;
  }
  lines.push(`> - **💡 Совет:** ${tip}`);

  return lines.join('\n');
}

function getMoscowDateStr(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Moscow',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const m = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${m.year}-${m.month}-${m.day}`;
}

export function formatTodaySummary(pricing = loadPricing()) {
  if (!fs.existsSync(BRAIN_DIR)) {
    return '> 📅 Папка `brain/` не найдена.';
  }
  const todayStr = getMoscowDateStr();
  const dirs = fs.readdirSync(BRAIN_DIR, { withFileTypes: true }).filter((d) => d.isDirectory());

  const todayChats = [];
  for (const d of dirs) {
    const tf = path.join(BRAIN_DIR, d.name, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tf)) continue;
    const stat = fs.statSync(tf);
    if (getMoscowDateStr(stat.mtime) !== todayStr) continue;

    // Skip subagent-only conversations by checking only top-level or counting each brain dir once without recursion
    const s = analyzeConversation(d.name, tf, pricing, new Set(['__no_recurse__']));
    // Wait: passing new Set() without d.name lets it analyze d.name; to avoid double-counting subagents across today's dirs,
    // we pass a custom flag or compute ownCost only.
    const single = analyzeSingleNoSubagents(d.name, tf, pricing);
    if (single && single.plannerSteps > 0) {
      todayChats.push(single);
    }
  }

  if (todayChats.length === 0) {
    return `> 📅 **Расход за сегодня (${todayStr}):** пока 0 активных чатов.`;
  }

  todayChats.sort((a, b) => b.ownCost - a.ownCost);
  const totalCost = todayChats.reduce((s, c) => s + c.ownCost, 0);
  const totalSteps = todayChats.reduce((s, c) => s + c.plannerSteps, 0);
  const totalTokens = todayChats.reduce((s, c) => s + c.totalInp + c.totalCache + c.totalOut, 0);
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

function analyzeSingleNoSubagents(convId, tf, pricing) {
  // Pre-seed visited with a dummy limit of 15 so subagents aren't traversed during full-day scan (they have their own brain folders)
  const visited = new Set();
  for (let i = 0; i < 16; i += 1) visited.add(`skip-${i}`);
  return analyzeConversation(convId, tf, pricing, visited);
}

// Entrypoint detection: CLI vs PreInvocation Hook
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectRun) {
  const args = process.argv.slice(2);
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

  // Otherwise: PreInvocation Hook mode (reads JSON from stdin)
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

    // Extract clean user text (strip <USER_REQUEST> wrapper if present)
    let userText = String(input?.lastUserInput || '').trim();
    const matchReq = userText.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
    if (matchReq) userText = matchReq[1].trim();
    const norm = userText.toLowerCase();

    // Match exact zero-token commands: /цена, /cena, /cost, цена, /цена сегодня, /cena сегодня
    const isTodayCmd = /^(\/)?(цена|cena|cost)\s+(сегодня|день|today)\s*[?!.]*$/i.test(norm);
    const isChatCmd = /^(\/)?(цена|cena|cost)\s*:?\s*[?!.]*$/i.test(norm);

    if (!isTodayCmd && !isChatCmd) {
      process.stdout.write('{}');
      process.exit(0);
    }

    const pricing = loadPricing();
    const convId = String(input?.conversationId || 'unknown');
    const card = isTodayCmd
      ? formatTodaySummary(pricing)
      : formatChatCard(analyzeConversation(convId, input?.transcriptPath || '', pricing));

    // Render card in user_markdown and terminate BEFORE calling the LLM (0 tokens spent!)
    process.stdout.write(
      JSON.stringify({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: '',
              metadata: {
                user_markdown: `${card}\n>\n> *(⚡ Мгновенный расчёт перехватчиком — потрачено **0 токенов** модели. Для живого разбора с советами напиши \`/цена разбери\`)*`,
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
