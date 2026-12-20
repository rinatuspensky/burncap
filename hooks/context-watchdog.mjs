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
import {
  loadBurnCapSettings,
  getModelPricingInfo,
  evaluateSessionReset,
  resolveGuardMode,
  recordGuardEvent,
} from '../core/index.mjs';
import { resolveTranscriptPath, readTranscriptStats } from './watchdog/transcript-stats.mjs';
import { checkLargeUserPayload } from './watchdog/payload-guard.mjs';
import { buildHardStopBanner, buildAlertInstruction, buildModelSwitchWarning } from './watchdog/messages.mjs';

const YELLOW_RATIO = 0.7;
const STRICT_YELLOW_RATIO = 0.55;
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

  const interval =
    prev.tier === 'yellow' || prev.tier === 'red' || prev.tier === 'hard_stop'
      ? RED_CHECK_INTERVAL
      : MID_TURN_CHECK_INTERVAL;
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
    lastModel,
    modelSwitchCacheRebuildsSinceCompact,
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
      modelSwitchWarnedCount: 0,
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
  const fileGuardMode = resolveGuardMode(burncapSettings, 'fileGuard');
  if (invocationNum === 0 && fileGuardMode !== 'off' && !OVERRIDE_RE.test(userText)) {
    const payloadBanner = checkLargeUserPayload(String(input?.lastUserInput || ''), userText, burncapSettings);
    if (payloadBanner) {
      if (fileGuardMode === 'warn') {
        recordGuardEvent({ guard: 'fileGuard', mode: 'warn', action: 'warn', rule: 'large_user_payload' });
        if (burncapSettings.chatWarningsEnabled) {
          respond({
            injectSteps: [{ systemMessage: { systemMessage: payloadBanner } }],
          });
        } else {
          respond({});
        }
        process.exit(0);
      }
      recordGuardEvent({ guard: 'fileGuard', mode: 'block', action: 'block', rule: 'large_user_payload' });
      state[convId] = {
        ...prev,
        lastCheckpointStep,
        lastHardStopUserStep: lastUserStep,
        lastHardStopAt: Date.now(),
      };
      saveState(state);

      respond({
        injectSteps: [{ errorMessage: { userMessage: payloadBanner } }],
        terminationBehavior: 'terminate',
      });
      process.exit(0);
    }
  }

  const isHeavyModel = /carbon|argon|neon|opus/i.test(lastModel);
  const isCarbon = /carbon|opus/i.test(lastModel);
  const { tieredThreshold: modelThreshold, tieredMultiplier } = loadModelPricingInfo(lastModel);
  const hardStopWindow = tieredMultiplier > 1 ? modelThreshold : FLAT_RATE_THRESHOLD;
  const earlyCompactMode = burncapSettings.earlyCompactMode === 'standard' ? 'standard' : 'strict';
  const yellowRatio = earlyCompactMode === 'standard' ? YELLOW_RATIO : STRICT_YELLOW_RATIO;
  const yellowWindow = Math.round(hardStopWindow * yellowRatio);
  const redWindow = Math.round(hardStopWindow * RED_RATIO);
  const hardStopSteps = isHeavyModel ? HARD_STOP_STEPS_HEAVY : HARD_STOP_STEPS_LIGHT;

  // One-time soft reminder on heavy models (opt-in only via burncapSettings.enableModelDiet === true)
  if (burncapSettings.enableModelDiet === true && invocationNum === 0 && isHeavyModel && !prev.heavyModelWarned) {
    state[convId] = { ...prev, heavyModelWarned: true };
    saveState(state);
    const dietLang = burncapSettings.lang === 'en' ? 'en' : burncapSettings.lang === 'es' ? 'es' : 'ru';
    const dietMessage =
      dietLang === 'en'
        ? '[Model Diet] A heavy model is active. If this task is a routine edit, UI tweak, git command, test run, or summary (not architecture or a complex bug), add one short reminder to switch to a lighter model.'
        : dietLang === 'es'
          ? '[Model Diet] Hay un modelo pesado activo. Si la tarea es una edición rutinaria, ajuste de UI, git, pruebas o resumen (no arquitectura ni un bug complejo), añade una breve línea recordando cambiar a un modelo más ligero.'
          : '[Model Diet] Активна тяжёлая модель. Если текущая задача — обычная правка, UI, git, тесты или сводка (а не архитектура или сложный баг), добавь 1 короткую строку-напоминание переключиться на более лёгкую модель.';
    respond({
      injectSteps: [
        {
          systemMessage: {
            systemMessage: dietMessage,
          },
        },
      ],
    });
    process.exit(0);
  }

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

  // Hard-stop triggers on turn start (fresh user message) AND mid-turn as soon as currentWindow crosses the threshold.
  // Never fire on background/subagent wakeups (invocationNum === 0 && !isFreshUserTurn) or twice on the same user turn.
  // Never trigger step-based fallback before any PLANNER_RESPONSE exists (e.g. Side Question / btw forked at parent step_index >= 95).
  const allowStepFallback = currentWindow === 0 && (!transcriptPath || plannerCallsSinceCompact > 0);
  const isBackgroundWakeup = invocationNum === 0 && !isFreshUserTurn;
  const canHardStop = !isBackgroundWakeup && !sameUserTurnAsLastHardStop;
  const contextGuardMode = resolveGuardMode(burncapSettings, 'contextGuard');
  const overHardCap =
    currentWindow > 0 ? currentWindow >= hardStopWindow : allowStepFallback && effectiveSteps >= hardStopSteps;
  const rawHardStop = canHardStop && !snoozed && overHardCap;
  const isHardStop = contextGuardMode === 'block' && rawHardStop;
  const isHardStopWarn = contextGuardMode === 'warn' && rawHardStop;
  const isRed =
    !isHardStop &&
    (isHardStopWarn ||
      overHardCap ||
      (currentWindow > 0 ? currentWindow >= redWindow : allowStepFallback && effectiveSteps >= RED_STEPS));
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
      prev = {
        tier: 'none',
        steps: effectiveSteps,
        window: currentWindow,
        snoozeWin: 0,
        snoozeSteps: 0,
        lastCheckpointStep,
        lastHardStopUserStep: -1,
        lastHardStopAt: 0,
        modelSwitchWarnedCount: prev.modelSwitchWarnedCount || 0,
      };
      state[convId] = prev;
      saveState(state);
    }

    // One-shot cache-rebuild guard when repeated model switches in a long window keep invalidating cache
    const isBackgroundWakeupEarly = invocationNum === 0 && !isFreshUserTurn;
    if (
      !isBackgroundWakeupEarly &&
      burncapSettings.modelSwitchGuardEnabled &&
      burncapSettings.chatWarningsEnabled &&
      modelSwitchCacheRebuildsSinceCompact >= 2 &&
      (prev.modelSwitchWarnedCount || 0) < 2
    ) {
      state[convId] = {
        ...prev,
        lastCheckpointStep,
        modelSwitchWarnedCount: modelSwitchCacheRebuildsSinceCompact,
      };
      saveState(state);
      respond({
        injectSteps: [
          {
            systemMessage: {
              systemMessage: buildModelSwitchWarning({
                currentWindow,
                count: modelSwitchCacheRebuildsSinceCompact,
              }),
            },
          },
        ],
      });
      process.exit(0);
    }

    respond({});
    process.exit(0);
  }

  const msgOpts = {
    currentWindow,
    effectiveSteps,
    totalProcessed,
    compactCount,
    hardStopWindow,
    redWindow,
    tieredMultiplier,
    snoozeWindowDelta: SNOOZE_WINDOW_DELTA,
    isHeavyModel,
    isCarbon,
    preferNewChat,
    earlyCompactMode,
    sessionReset,
  };

  // Hard-stop terminates immediately on turn start (with 0 LLM tokens spent)
  // NOTE: Uses errorMessage (no metadata map) to avoid Antigravity ScrubInternalFields protojson panic on metadata.user_markdown.
  if (isHardStop) {
    recordGuardEvent({ guard: 'contextGuard', mode: 'block', action: 'block', rule: 'context_hard_stop' });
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

    respond({
      injectSteps: [{ errorMessage: { userMessage: buildHardStopBanner(msgOpts) } }],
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

  if (isHardStopWarn) {
    recordGuardEvent({ guard: 'contextGuard', mode: 'warn', action: 'warn', rule: 'context_hard_stop' });
  }

  // User disabled WARNING/CAUTION chat callouts in BurnCap settings
  if (!burncapSettings.chatWarningsEnabled) {
    if (isHardStopWarn) {
      state[convId] = {
        ...prev,
        tier: targetTier,
        steps: effectiveSteps,
        window: currentWindow,
        lastCheckpointStep,
        lastNoticeAt: Date.now(),
      };
      saveState(state);
    }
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

  const agentInstruction = buildAlertInstruction({ ...msgOpts, targetTier });
  respond({
    injectSteps: [{ systemMessage: { systemMessage: agentInstruction } }],
  });
} catch {
  respond({});
}
