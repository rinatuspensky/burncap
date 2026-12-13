/**
 * Antigravity PreInvocation hook (chat-cost-hud plugin):
 * Smart Model-Aware BurnCap Watchdog with Hybrid Hard-Stop.
 *
 * Thresholds are calculated per model from model-pricing.json (`tieredThreshold`, default 200K):
 * - 70%  (🔥 BurnCap): soft reminder appended to agent reply
 * - 95%  (🔥🔥 BurnCap): urgent reminder before x2 cliff
 * - 100% (🔥🔥🔥 BurnCap): hard-stop before LLM call (0 tokens spent); any next user message snoozes +45K
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadBurnCapSettings, getModelPricingInfo, evaluateSessionReset } from '../core/index.mjs';

const YELLOW_RATIO = 0.7;
const RED_RATIO = 0.95;
const DEFAULT_TIERED_THRESHOLD = 200_000;
const FLAT_RATE_THRESHOLD = 300_000;

// Fallback step thresholds used only when transcript has no token counts yet
const YELLOW_STEPS = 45;
const RED_STEPS = 80;
const HARD_STOP_STEPS_HEAVY = 90;
const HARD_STOP_STEPS_LIGHT = 95;

const MID_TURN_CHECK_INTERVAL = 8;
const RED_CHECK_INTERVAL = 2;

// Cooldowns before repeating the same tier inside one chat (unless /compact reset the window)
const REPEAT_STEP_DELTA = 60;
const REPEAT_WINDOW_DELTA = 50_000;
const REPEAT_MIN_MS = 10 * 60 * 1000;
const SNOOZE_WINDOW_DELTA = 45_000;
const SNOOZE_STEP_DELTA = 25;

const STATE_FILE = path.join(os.tmpdir(), 'agy_context_watchdog_state.json');

const PASS_THROUGH_CMD_RE = /^(\/)?(compact|new|clear|цена|cena|cost)(?=$|[\s?!.,:])/i;
const OVERRIDE_RE = /(?<![\p{L}\p{N}_])(продолжай|дальше|без\s+пауз|игнорируй|continue|proceed|keep\s+going|ignore|override)(?![\p{L}\p{N}_])/iu;

const PDF_DOC_EXT_RE = /\.(pdf|docx?|xlsx?|pptx?)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|tiff?|heic)$/i;
const TEXT_EXT_RE = /\.(txt|log|json|jsonl|csv|tsv|md|xml|ya?ml|sql|html?|css|js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|cs|cpp|c|h|sh|ps1|bat|ini|cfg|conf|env|toml)$/i;

function loadModelPricingInfo(modelId) {
  return getModelPricingInfo(modelId, {
    defaultThreshold: DEFAULT_TIERED_THRESHOLD,
    flatRateThreshold: FLAT_RATE_THRESHOLD,
  });
}

function respond(payload) {
  process.stdout.write(JSON.stringify(payload));
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8').replace(/^\uFEFF/, ''));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveState(state) {
  const tmpFile = `${STATE_FILE}.${process.pid}.${Date.now()}.tmp`;
  try {
    const entries = Object.entries(state).slice(-120);
    fs.writeFileSync(tmpFile, JSON.stringify(Object.fromEntries(entries)), 'utf8');
    fs.renameSync(tmpFile, STATE_FILE);
  } catch {
    try {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    } catch {
      // Non-critical
    }
  }
}

function extractUserText(input) {
  let text = String(input?.lastUserInput || '').trim();
  const m = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (m) text = m[1].trim();
  return text;
}

function resolveTranscriptPath(input, convId) {
  if (typeof input?.transcriptPath === 'string' && fs.existsSync(input.transcriptPath)) {
    return input.transcriptPath;
  }
  if (convId && convId !== 'unknown') {
    const fallback = path.join(
      os.homedir(),
      '.gemini',
      'antigravity',
      'brain',
      convId,
      '.system_generated',
      'logs',
      'transcript.jsonl',
    );
    if (fs.existsSync(fallback)) return fallback;
  }
  return '';
}

function readTranscriptStats(transcriptPath) {
  const empty = {
    currentWindow: 0,
    totalProcessed: 0,
    compactCount: 0,
    plannerCallsSinceCompact: 0,
    stepsSinceCompact: 0,
    lastCheckpointStep: -1,
    lastUserStep: -1,
    endedWithBurnCapError: false,
    isFreshUserTurn: false,
    predictedTurnDelta: 0,
    lastModel: '',
  };
  if (!transcriptPath) return empty;
  try {
    const raw = fs.readFileSync(transcriptPath, 'utf8');
    const lines = raw.split('\n');
    let currentWindow = 0;
    let totalProcessed = 0;
    let compactCount = 0;
    let plannerCallsSinceCompact = 0;
    let lastCheckpointStep = -1;
    let lastUserStep = -1;
    let firstStepIndex = -1;
    let lastStepIndex = 0;
    let lastModel = '';
    let lastType = '';
    let lastError = '';
    let turnStartWin = null;
    const turnDeltas = [];

    for (const line of lines) {
      if (!line) continue;
      try {
        const obj = JSON.parse(line);
        if (!obj || typeof obj !== 'object') continue;
        const idx = Number(obj.step_index);
        if (Number.isFinite(idx)) {
          if (firstStepIndex < 0) firstStepIndex = idx;
          lastStepIndex = idx;
        }
        lastType = String(obj.type || '');
        lastError = String(obj.error || obj.message || obj.text || obj.system_message || '');

        if (obj.type === 'USER_INPUT' && Number.isFinite(idx)) {
          if (turnStartWin !== null && turnStartWin > 0 && currentWindow > turnStartWin) {
            turnDeltas.push(currentWindow - turnStartWin);
          }
          turnStartWin = currentWindow;
          lastUserStep = idx;
        } else if (obj.type === 'CHECKPOINT') {
          if (Number.isFinite(idx)) lastCheckpointStep = idx;
          compactCount += 1;
          // /compact resets the active context window and step counter
          currentWindow = 0;
          plannerCallsSinceCompact = 0;
          turnStartWin = null;
          turnDeltas.length = 0;
        } else if (obj.type === 'PLANNER_RESPONSE') {
          const inp = Number(obj.input_tokens || 0);
          const cache = Number(obj.cache_read_tokens || 0);
          const out = Number(obj.output_tokens || 0);
          const think = Number(obj.thinking_tokens || 0);
          const win = inp + cache;
          if (win > 0) currentWindow = win;
          if (obj.model) lastModel = String(obj.model);
          totalProcessed += win + out + think;
          plannerCallsSinceCompact += 1;
        }
      } catch {
        // Ignore malformed line
      }
    }

    const stepsSinceCompact =
      lastCheckpointStep >= 0
        ? Math.max(0, lastStepIndex - lastCheckpointStep)
        : firstStepIndex >= 0
          ? Math.max(0, lastStepIndex - firstStepIndex)
          : 0;
    const endedWithBurnCapError =
      (lastType === 'ERROR_MESSAGE' || lastType === 'SYSTEM_MESSAGE') && lastError.includes('BurnCap');
    // True only when the conversation's latest step is a fresh USER_INPUT (not a background task / subagent wakeup)
    const isFreshUserTurn = lastType === 'USER_INPUT';
    const recentDeltas = turnDeltas.slice(-3).sort((a, b) => a - b);
    const predictedTurnDelta = recentDeltas.length > 0 ? recentDeltas[Math.floor(recentDeltas.length / 2)] : 0;

    return {
      currentWindow,
      totalProcessed,
      compactCount,
      plannerCallsSinceCompact,
      stepsSinceCompact,
      lastCheckpointStep,
      lastUserStep,
      endedWithBurnCapError,
      isFreshUserTurn,
      predictedTurnDelta,
      lastModel,
    };
  } catch {
    return empty;
  }
}

function fmtTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  return `${Math.round(n / 1_000)}K`;
}

function fmtBytes(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
  return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

function extractAttachedFilePaths(rawLastInput) {
  const found = new Set();
  if (!rawLastInput) return [];

  const metaMatch = rawLastInput.match(/<ADDITIONAL_METADATA>([\s\S]*?)<\/ADDITIONAL_METADATA>/i);
  const metaText = metaMatch ? metaMatch[1] : '';

  for (const line of metaText.split(/\r?\n/)) {
    const bullet = line.match(/^\s*-\s+((?:[A-Za-z]:[\\/]|\/)[^\r\n]+?)\s*$/);
    if (bullet) {
      const candidate = bullet[1].replace(/^["']|["']$/g, '').trim();
      if (candidate) found.add(candidate);
    }
  }

  // Fallback: catch any .user_uploaded/ path anywhere in lastUserInput
  const uploadMatches = rawLastInput.matchAll(/(?:[A-Za-z]:[\\/]|\/)[^\s"'<>|]+?[\\/]\.user_uploaded[\\/][^\s"'<>|]+/gi);
  for (const m of uploadMatches) {
    found.add(m[0]);
  }

  return [...found];
}

function checkLargeUserPayload(rawLastInput, userText, settings) {
  if (!settings?.fileGuardEnabled) return null;

  const maxTextBytes = Math.round((settings.maxTextKb || 40) * 1024);
  const maxPdfBytes = Math.round((settings.maxPdfMb || 2) * 1024 * 1024);
  const maxMediaBytes = Math.round((settings.maxMediaMb || 5) * 1024 * 1024);
  const maxImageCount = Math.round(settings.maxImageCount || 4);

  const reasons = [];

  const textBytes = Buffer.byteLength(userText || '', 'utf8');
  if (textBytes > maxTextBytes) {
    reasons.push(`вставленный текст (${fmtBytes(textBytes)}, ~${fmtTokens(Math.round(textBytes / 3.5))} токенов)`);
  }

  const paths = extractAttachedFilePaths(rawLastInput);
  let totalBytes = 0;
  let imageCount = 0;
  let fileCount = 0;
  let hasIndividualSizeReason = false;

  for (const fp of paths) {
    try {
      if (!fs.existsSync(fp)) continue;
      const stat = fs.statSync(fp);
      if (!stat.isFile()) continue;
      fileCount += 1;
      totalBytes += stat.size;
      const base = path.basename(fp);
      if (IMAGE_EXT_RE.test(base)) imageCount += 1;

      if (TEXT_EXT_RE.test(base) && stat.size > maxTextBytes) {
        reasons.push(`файл ${base} (${fmtBytes(stat.size)}, ~${fmtTokens(Math.round(stat.size / 3.5))} токенов)`);
        hasIndividualSizeReason = true;
      } else if (PDF_DOC_EXT_RE.test(base) && stat.size > maxPdfBytes) {
        reasons.push(`документ ${base} (${fmtBytes(stat.size)})`);
        hasIndividualSizeReason = true;
      } else if (stat.size > maxMediaBytes) {
        reasons.push(`файл ${base} (${fmtBytes(stat.size)})`);
        hasIndividualSizeReason = true;
      }
    } catch {
      // Ignore unreadable paths
    }
  }

  if (imageCount > maxImageCount) {
    reasons.push(`${imageCount} изображений за раз (лимит ${maxImageCount})`);
  }

  if (fileCount > 1 && totalBytes > maxMediaBytes && !hasIndividualSizeReason) {
    reasons.push(`суммарно ${fileCount} файлов (${fmtBytes(totalBytes)})`);
  }

  if (reasons.length === 0) return null;

  return (
    `⛔ BurnCap остановил отправку (0 токенов): слишком большой файл — ${reasons.join('; ')}.\n` +
    `Он раздует контекст и сделает дороже каждый следующий шаг.\n` +
    `• Удали сообщение и передай путь к файлу — агент прочитает нужные части.\n` +
    `• Или напиши «продолжай», чтобы отправить целиком.`
  );
}

try {
  const raw = fs.readFileSync(0, 'utf8').trim();
  if (!raw) {
    respond({});
    process.exit(0);
  }
  const input = JSON.parse(raw);
  const convId = String(input?.conversationId || 'unknown');
  const invocationNum = Number(input?.invocationNum || 0);
  const steps = Number(input?.initialNumSteps || 0);
  const userText = extractUserText(input);

  // Never block /compact, /cost, /new, /clear on user turn start (invocationNum === 0; also allow 1 for legacy callers)
  if (invocationNum <= 1 && PASS_THROUGH_CMD_RE.test(userText)) {
    respond({});
    process.exit(0);
  }

  const state = loadState();
  const prevRaw = state[convId];
  let prev =
    prevRaw && typeof prevRaw === 'object'
      ? prevRaw
      : {
          tier: 'none',
          steps: Number(prevRaw || 0),
          window: 0,
          snoozeWin: 0,
          snoozeSteps: 0,
          lastCheckpointStep: -1,
          lastHardStopUserStep: -1,
          lastHardStopAt: 0,
        };

  const interval = prev.tier === 'red' || prev.tier === 'hard_stop' ? RED_CHECK_INTERVAL : MID_TURN_CHECK_INTERVAL;
  if (invocationNum > 0 && invocationNum % interval !== 0) {
    respond({});
    process.exit(0);
  }

  const transcriptPath = resolveTranscriptPath(input, convId);
  const {
    currentWindow,
    totalProcessed,
    compactCount,
    plannerCallsSinceCompact,
    stepsSinceCompact,
    lastCheckpointStep,
    lastUserStep,
    endedWithBurnCapError,
    isFreshUserTurn,
    predictedTurnDelta,
    lastModel,
  } = readTranscriptStats(transcriptPath);

  // Use steps since last /compact checkpoint so /compact actually resets the step budget
  const effectiveSteps = transcriptPath ? stepsSinceCompact : steps;

  // If a new /compact CHECKPOINT happened since our last state, reset tier, snooze and hard-stop guards
  if (lastCheckpointStep > (prev.lastCheckpointStep ?? -1)) {
    prev = {
      tier: 'none',
      steps: effectiveSteps,
      window: currentWindow,
      snoozeWin: 0,
      snoozeSteps: 0,
      lastCheckpointStep,
      lastHardStopUserStep: -1,
      lastHardStopAt: 0,
    };
    state[convId] = prev;
    saveState(state);
  }

  // Anti-loop guard: if the previous step was already a BurnCap hard-stop without a new USER_INPUT
  // (e.g. background task / subagent wakeup re-entering PreInvocation), never terminate in a loop.
  const sameUserTurnAsLastHardStop =
    lastUserStep >= 0 && prev.lastHardStopUserStep >= 0 && lastUserStep <= prev.lastHardStopUserStep;
  const recentHardStop = prev.lastHardStopAt > 0 && Date.now() - prev.lastHardStopAt < 30_000;
  if (endedWithBurnCapError || (sameUserTurnAsLastHardStop && recentHardStop)) {
    respond({});
    process.exit(0);
  }

  const burncapSettings = loadBurnCapSettings();

  // Large user file upload / paste guard: fires on turn start (invocationNum === 0) even in a fresh chat
  if (invocationNum === 0 && !OVERRIDE_RE.test(userText)) {
    const payloadBanner = checkLargeUserPayload(String(input?.lastUserInput || ''), userText, burncapSettings);
    if (payloadBanner) {
      state[convId] = {
        ...prev,
        lastCheckpointStep,
        lastHardStopUserStep: lastUserStep,
        lastHardStopAt: Date.now(),
      };
      saveState(state);

      respond({
        injectSteps: [
          {
            errorMessage: {
              userMessage: payloadBanner,
            },
          },
        ],
        terminationBehavior: 'terminate',
      });
      process.exit(0);
    }
  }

  const isHeavyModel = /carbon|argon|neon|opus/i.test(lastModel);
  const isCarbon = /carbon|opus/i.test(lastModel);
  const { tieredThreshold: modelThreshold, tieredMultiplier } = loadModelPricingInfo(lastModel);
  const hardStopWindow = tieredMultiplier > 1 ? modelThreshold : FLAT_RATE_THRESHOLD;
  const yellowWindow = Math.round(hardStopWindow * YELLOW_RATIO);
  const redWindow = Math.round(hardStopWindow * RED_RATIO);
  const hardStopSteps = isHeavyModel ? HARD_STOP_STEPS_HEAVY : HARD_STOP_STEPS_LIGHT;

  // Soft brake: if the previous user turn hit hard_stop, any next fresh user message
  // automatically snoozes hard-stop for +45K tokens / +25 steps (no magic keyword needed).
  if (invocationNum === 0 && isFreshUserTurn && prev.tier === 'hard_stop') {
    state[convId] = {
      ...prev,
      tier: 'red',
      snoozeWin: Math.max(prev.snoozeWin || 0, currentWindow + SNOOZE_WINDOW_DELTA),
      snoozeSteps: Math.max(prev.snoozeSteps || 0, effectiveSteps + SNOOZE_STEP_DELTA),
      lastCheckpointStep,
    };
    saveState(state);
    respond({});
    process.exit(0);
  }

  const snoozed =
    (prev.snoozeWin > 0 && currentWindow > 0 && currentWindow < prev.snoozeWin) ||
    (currentWindow === 0 && prev.snoozeSteps > 0 && effectiveSteps < prev.snoozeSteps);

  const sessionReset = evaluateSessionReset({ totalProcessed, compactCount, settings: burncapSettings });
  const preferNewChat = sessionReset.shouldStartNewChat;
  const compactNote = compactCount >= 2 ? `, сжатий: ${compactCount}` : '';

  // Hard-stop only on a fresh user message (invocationNum === 0 && isFreshUserTurn) and never twice on the same user turn.
  // Trigger strictly after currentWindow actually crosses the model's price-tier threshold (or 300K default for flat-rate models).
  // Never trigger step-based fallback before any PLANNER_RESPONSE exists (e.g. Side Question / btw forked at parent step_index >= 95).
  const allowStepFallback = currentWindow === 0 && (!transcriptPath || plannerCallsSinceCompact > 0);
  const canHardStop = invocationNum === 0 && isFreshUserTurn && !sameUserTurnAsLastHardStop;
  const overHardCap =
    currentWindow > 0 ? currentWindow >= hardStopWindow : allowStepFallback && effectiveSteps >= hardStopSteps;
  const isHardStop = canHardStop && !snoozed && overHardCap;
  const isRed =
    !isHardStop &&
    (overHardCap || (currentWindow > 0 ? currentWindow >= redWindow : allowStepFallback && effectiveSteps >= RED_STEPS));
  const fatiguedYellow =
    preferNewChat &&
    (currentWindow >= Math.round(hardStopWindow * 0.5) ||
      (totalProcessed >= Math.round(sessionReset.thresholdTokens * 1.5) && currentWindow >= 50_000));
  const isYellow =
    !isHardStop &&
    !isRed &&
    (fatiguedYellow ||
      (currentWindow > 0 ? currentWindow >= yellowWindow : allowStepFallback && effectiveSteps >= YELLOW_STEPS));

  // If user ran /compact and window shrank below Yellow, reset tier & snooze
  if (!isHardStop && !isRed && !isYellow) {
    if (prev.tier !== 'none' && currentWindow < yellowWindow * 0.75) {
      state[convId] = {
        tier: 'none',
        steps: effectiveSteps,
        window: currentWindow,
        snoozeWin: 0,
        snoozeSteps: 0,
        lastCheckpointStep,
        lastHardStopUserStep: -1,
        lastHardStopAt: 0,
      };
      saveState(state);
    }
    respond({});
    process.exit(0);
  }

  const winLabel = currentWindow > 0 ? `${fmtTokens(currentWindow)} токенов` : `${effectiveSteps} шагов`;
  const statsSuffix =
    totalProcessed > 0
      ? `шаг ${effectiveSteps} • накоплено за чат: ${fmtTokens(totalProcessed)}`
      : `шаг ${effectiveSteps}`;
  const multiplier = Math.max(2, Math.round((currentWindow || redWindow) / 20_000));
  const modelHint = isCarbon
    ? ' Переключи модель на Hydrogen (Med) или Neon (Low) для рутинных шагов.'
    : isHeavyModel
      ? ' Для рутинных правок/тестов можно переключиться на Hydrogen (Med).'
      : '';

  const thresholdLabel = fmtTokens(hardStopWindow);
  const snoozeK = Math.round(SNOOZE_WINDOW_DELTA / 1000);
  const isSevereFatigue = totalProcessed >= 10_000_000;
  const compactOrd = compactCount === 0 ? '1-й ' : '';
  const winShort = currentWindow > 0 ? fmtTokens(currentWindow) : `${effectiveSteps} шагов`;
  const totalShort = totalProcessed > 0 ? fmtTokens(totalProcessed) : '';
  const compactPrefix = compactCount >= 2 ? `сжатий: ${compactCount}, ` : '';
  const stopRateLabel = tieredMultiplier > 1 ? `x${tieredMultiplier}` : thresholdLabel;
  const stopRateParen = tieredMultiplier > 1 ? ` (x${tieredMultiplier})` : '';

  // Hard-stop terminates immediately on turn start (with 0 LLM tokens spent)
  // NOTE: Uses errorMessage (no metadata map) to avoid Antigravity ScrubInternalFields protojson panic on metadata.user_markdown.
  if (isHardStop) {
    state[convId] = {
      ...prev,
      tier: 'hard_stop',
      steps: effectiveSteps,
      window: currentWindow,
      lastCheckpointStep,
      lastHardStopUserStep: lastUserStep,
      lastHardStopAt: Date.now(),
    };
    saveState(state);

    const stopSaveReason =
      tieredMultiplier > 1 ? 'вернёт обычный тариф' : `снизит расход (~${multiplier}× от старта)`;
    const totalParen = totalShort ? ` (${totalShort} токенов)` : '';
    const totalHeadlinePart = totalShort ? ` и ${totalShort} за чат` : compactCount >= 2 ? ` (${compactCount} сжатия)` : '';

    const stopBanner = preferNewChat
      ? isSevereFatigue
        ? `🛑 Пауза (0 токенов): ${totalShort || `${compactCount} сжатия`} за чат, окно ${winShort}${stopRateParen} — нужен новый чат\n` +
          `После 10M КПД падает до ~26, модель ошибается в 6–7 раз чаще.\n` +
          `• Нажми «Новый чат» в BurnCap — промпт скопируется сам.\n` +
          `• Или отправь сообщение ещё раз (+${snoozeK}K к лимиту).${modelHint}`
        : `🛑 Пауза (0 токенов): ${totalShort || `${compactCount} сжатия`} за чат, окно ${winShort}${stopRateParen} — нужен новый чат\n` +
          `После ${sessionReset.thresholdM}M КПД падает вдвое (~42), ошибок в 5× больше. Повторный /compact уже не поможет.\n` +
          `• Нажми «Новый чат» в BurnCap — промпт скопируется сам.\n` +
          `• Или отправь сообщение ещё раз (+${snoozeK}K к лимиту).${modelHint}`
      : `🛑 Пауза (0 токенов): окно ${winShort} — тариф вырос до ${stopRateLabel}\n` +
        `Чат свежий${totalParen}: ${compactOrd}/compact ${stopSaveReason} без потери качества.\n` +
        `• Напиши /compact, чтобы сжать историю.\n` +
        `• Или отправь сообщение ещё раз (+${snoozeK}K к лимиту).${modelHint}`;

    respond({
      injectSteps: [
        {
          errorMessage: {
            userMessage: stopBanner,
          },
        },
      ],
      terminationBehavior: 'terminate',
    });
    process.exit(0);
  }

  // Never nag on subagent / background task wakeups (not a fresh user message)
  if (invocationNum === 0 && !isFreshUserTurn) {
    respond({});
    process.exit(0);
  }

  const targetTier = isRed ? 'red' : 'yellow';
  const escalated = prev.tier !== targetTier && !(prev.tier === 'red' && targetTier === 'yellow');
  const cooldownElapsed = !prev.lastNoticeAt || Date.now() - prev.lastNoticeAt >= REPEAT_MIN_MS;
  const grewEnough =
    cooldownElapsed &&
    (effectiveSteps - (prev.steps || 0) >= REPEAT_STEP_DELTA ||
      (currentWindow > 0 && currentWindow - (prev.window || 0) >= REPEAT_WINDOW_DELTA));

  if (!escalated && !grewEnough) {
    respond({});
    process.exit(0);
  }

  state[convId] = {
    ...prev,
    tier: targetTier,
    steps: effectiveSteps,
    window: currentWindow,
    lastCheckpointStep,
    lastNoticeAt: Date.now(),
  };
  saveState(state);

  const pct = currentWindow > 0 ? Math.round((currentWindow / hardStopWindow) * 100) : 0;
  const pctLabel = pct > 0 ? `${pct}% от ${thresholdLabel}` : `${effectiveSteps} шагов`;
  const rateBadge = tieredMultiplier > 1 ? `\`до x${tieredMultiplier}\`` : `\`~${multiplier}× старта\``;
  const redRateTitle = tieredMultiplier > 1 ? `тарифа \`x${tieredMultiplier}\`` : `лимита \`${thresholdLabel}\``;
  const redSaveText =
    tieredMultiplier > 1 ? 'спасёт от двойного тарифа' : `уберёт перерасход (\`~${multiplier}×\` от старта)`;
  const totalBadge = totalShort ? `\`${totalShort} за чат\`` : `\`${compactCount} сжатия\``;
  const winBadge = `\`окно ${winShort}\``;
  const winOfBadge = `\`окно ${winShort} / ${thresholdLabel}\``;

  const modelBullet = isCarbon
    ? '- **Экономия:** для рутинных шагов переключись на `Hydrogen (Med)` или `Neon (Low)`.'
    : isHeavyModel
      ? '- **Экономия:** для рутинных правок и тестов переключись на `Hydrogen (Med)`.'
      : '';

  const handoffBullet =
    '- **Что сделать:** нажми **«Новый чат»** в [BurnCap](sidecar://chat-cost-hud/hud/) — промпт скопируется сам, просто вставь в новый чат.';

  let alertHeadline = '';
  const alertBullets = [];

  if (preferNewChat) {
    const actionTitle = isSevereFatigue
      ? 'Срочно открой новый чат'
      : targetTier === 'red'
        ? 'Нужен новый чат вместо `/compact`'
        : 'Пора открыть новый чат';
    alertHeadline = `**BurnCap · ${actionTitle}** · ${totalBadge} · ${winBadge}`;
    alertBullets.push(
      isSevereFatigue
        ? '- **Почему:** после `10M` `/compact` уже не помогает — КПД падает до `~26`, модель ошибается в `6–7` раз чаще.'
        : `- **Почему:** после \`${sessionReset.thresholdM}M\` КПД падает вдвое (\`~42\`), а ошибок в \`5×\` больше.`,
    );
    alertBullets.push(handoffBullet);
  } else if (targetTier === 'red') {
    alertHeadline = `**BurnCap · На грани ${redRateTitle}** · ${winOfBadge}`;
    alertBullets.push(
      `- **Что сделать:** запусти \`/compact\` перед следующим шагом — чат свежий, сжатие ${redSaveText} без потери качества.`,
    );
  } else {
    alertHeadline = `**BurnCap · Выгодно сделать \`/compact\`** · ${winOfBadge} · ${rateBadge}`;
    const cleanLead = totalShort ? `прошло \`${totalShort}\` — ` : '';
    alertBullets.push(
      `- **Почему:** ${cleanLead}чат свежий (КПД \`61–83\`), ${compactOrd}\`/compact\` снизит цену шагов без потери качества.`,
    );
  }

  if (modelBullet) alertBullets.push(modelBullet);

  const alertType = targetTier === 'red' || isSevereFatigue ? 'CAUTION' : 'WARNING';
  const alertBlock = [
    `> [!${alertType}]`,
    `> ${alertHeadline}`,
    '>',
    ...alertBullets.map((b) => `> ${b}`),
  ].join('\n');

  const oneShotRule =
    'ОДНОКРАТНО (только в этом одном ответе; в следующих ответах и после сообщений субагентов НЕ повторяй этот блок, пока не придёт новое системное сообщение BurnCap): в самом конце ответа (после пустой строки) добавь дословно этот Markdown-блок без изменений (сохрани пустую строку ">" и список):';
  const agentInstruction =
    targetTier === 'red'
      ? `[BurnCap — 🔥🔥 95%+ порога модели: ${winLabel} (${pctLabel}), ${statsSuffix}] ${oneShotRule}\n\n${alertBlock}`
      : `[BurnCap — 🔥 70%+ порога модели: ${winLabel} (${pctLabel}), ${statsSuffix}] ${oneShotRule}\n\n${alertBlock}`;

  respond({
    injectSteps: [
      {
        systemMessage: {
          systemMessage: agentInstruction,
        },
      },
    ],
  });
} catch {
  respond({});
}
