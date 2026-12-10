/**
 * Antigravity PreInvocation hook (chat-cost-hud plugin):
 * Smart Traffic-Light Token & Step Watchdog with Hybrid Hard-Stop.
 *
 * - Yellow (70K heavy / 80K light): banner + systemMessage hint
 * - Red (110K heavy / 115K light): urgent banner + CONTEXT BUDGET ALERT
 * - Hard-Stop (130K heavy / 140K light, or 90/95 steps): terminates turn BEFORE LLM call
 *   with 0 tokens spent, unless user ran /compact, /cost, or explicitly said "продолжай".
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const YELLOW_WINDOW_LIGHT = 80_000;
const RED_WINDOW_LIGHT = 115_000;
const HARD_STOP_WINDOW_LIGHT = 140_000;

const YELLOW_WINDOW_HEAVY = 70_000;
const RED_WINDOW_HEAVY = 110_000;
const HARD_STOP_WINDOW_HEAVY = 130_000;

const YELLOW_STEPS = 45;
const RED_STEPS = 80;
const HARD_STOP_STEPS_HEAVY = 90;
const HARD_STOP_STEPS_LIGHT = 95;

const MID_TURN_CHECK_INTERVAL = 8;
const RED_CHECK_INTERVAL = 2;

// Cooldowns before repeating the same tier inside one chat (unless /compact reset the window)
const REPEAT_STEP_DELTA = 30;
const REPEAT_WINDOW_DELTA = 35_000;
const SNOOZE_WINDOW_DELTA = 45_000;
const SNOOZE_STEP_DELTA = 25;

const STATE_FILE = path.join(os.tmpdir(), 'agy_context_watchdog_state.json');

const PASS_THROUGH_CMD_RE = /^(\/)?(compact|new|clear|цена|cena|cost)(?=$|[\s?!.,:])/i;
const OVERRIDE_RE = /(?<![\p{L}\p{N}_])(продолжай|дальше|без\s+пауз|игнорируй|continue|proceed|keep\s+going|ignore|override)(?![\p{L}\p{N}_])/iu;

function respond(payload) {
  process.stdout.write(JSON.stringify(payload));
}

function loadState() {
  try {
    if (!fs.existsSync(STATE_FILE)) return {};
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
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
    plannerCallsSinceCompact: 0,
    stepsSinceCompact: 0,
    lastCheckpointStep: -1,
    lastUserStep: -1,
    endedWithBurnCapError: false,
    lastModel: '',
  };
  if (!transcriptPath) return empty;
  try {
    const raw = fs.readFileSync(transcriptPath, 'utf8');
    const lines = raw.split('\n');
    let currentWindow = 0;
    let totalProcessed = 0;
    let plannerCallsSinceCompact = 0;
    let lastCheckpointStep = -1;
    let lastUserStep = -1;
    let lastStepIndex = 0;
    let lastModel = '';
    let lastType = '';
    let lastError = '';

    for (const line of lines) {
      if (!line) continue;
      try {
        const obj = JSON.parse(line);
        if (!obj || typeof obj !== 'object') continue;
        const idx = Number(obj.step_index);
        if (Number.isFinite(idx)) lastStepIndex = idx;
        lastType = String(obj.type || '');
        lastError = String(obj.error || '');

        if (obj.type === 'USER_INPUT' && Number.isFinite(idx)) {
          lastUserStep = idx;
        } else if (obj.type === 'CHECKPOINT') {
          if (Number.isFinite(idx)) lastCheckpointStep = idx;
          // /compact resets the active context window and step counter
          currentWindow = 0;
          plannerCallsSinceCompact = 0;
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
      lastCheckpointStep >= 0 ? Math.max(0, lastStepIndex - lastCheckpointStep) : lastStepIndex;
    const endedWithBurnCapError = lastType === 'ERROR_MESSAGE' && lastError.includes('BurnCap');
    // True only when the conversation's latest step is a fresh USER_INPUT (not a background task / subagent wakeup)
    const isFreshUserTurn = lastType === 'USER_INPUT';

    return {
      currentWindow,
      totalProcessed,
      plannerCallsSinceCompact,
      stepsSinceCompact,
      lastCheckpointStep,
      lastUserStep,
      endedWithBurnCapError,
      isFreshUserTurn,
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
    stepsSinceCompact,
    lastCheckpointStep,
    lastUserStep,
    endedWithBurnCapError,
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

  const isHeavyModel = /carbon|argon|neon|opus/i.test(lastModel);
  const isCarbon = /carbon|opus/i.test(lastModel);
  const yellowWindow = isHeavyModel ? YELLOW_WINDOW_HEAVY : YELLOW_WINDOW_LIGHT;
  const redWindow = isHeavyModel ? RED_WINDOW_HEAVY : RED_WINDOW_LIGHT;
  const hardStopWindow = isHeavyModel ? HARD_STOP_WINDOW_HEAVY : HARD_STOP_WINDOW_LIGHT;
  const hardStopSteps = isHeavyModel ? HARD_STOP_STEPS_HEAVY : HARD_STOP_STEPS_LIGHT;

  // Explicit user override ("продолжай" / "continue") snoozes hard-stop for +45K tokens / +25 steps
  if (invocationNum <= 1 && OVERRIDE_RE.test(userText)) {
    state[convId] = {
      ...prev,
      tier: prev.tier === 'hard_stop' ? 'red' : prev.tier,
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
    (prev.snoozeSteps > 0 && effectiveSteps < prev.snoozeSteps);

  // Hard-stop only on turn start (invocationNum === 0) and only if we haven't already hard-stopped this user turn.
  // Mid-turn (invocationNum > 0) falls back to Red systemMessage so the agent can finish cleanly instead of aborting mid-edit.
  const canHardStop = invocationNum === 0 && !sameUserTurnAsLastHardStop;
  const overHardCap = currentWindow >= hardStopWindow || effectiveSteps >= hardStopSteps;
  const isHardStop = canHardStop && !snoozed && overHardCap;
  const isRed = !isHardStop && (overHardCap || currentWindow >= redWindow || effectiveSteps >= RED_STEPS);
  const isYellow = !isHardStop && !isRed && (currentWindow >= yellowWindow || effectiveSteps >= YELLOW_STEPS);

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
  const multiplier = Math.max(2, Math.round((currentWindow || redWindow) / 22_000));
  const modelHint = isCarbon
    ? ' Переключи модель на Hydrogen (Med) или Neon (Low) для рутинных шагов.'
    : isHeavyModel
      ? ' Для рутинных правок/тестов можно переключиться на Hydrogen (Med).'
      : '';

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

    const stopBanner =
      `⛔️ BurnCap — пауза по контексту: окно ${winLabel} (${statsSuffix}). ` +
      `Каждый шаг уже стоит как ~${multiplier}x старта. Выполнение остановлено до вызова модели (0 токенов потрачено).\n` +
      `Нажми /compact, открой новый чат или напиши «продолжай» (даст запас ещё +${Math.round(SNOOZE_WINDOW_DELTA / 1000)}K).${modelHint}`;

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

  const targetTier = isRed ? 'red' : 'yellow';
  const escalated = prev.tier !== targetTier && !(prev.tier === 'red' && targetTier === 'yellow');
  const grewEnough =
    effectiveSteps - (prev.steps || 0) >= REPEAT_STEP_DELTA ||
    (currentWindow > 0 && currentWindow - (prev.window || 0) >= REPEAT_WINDOW_DELTA);

  if (!escalated && !grewEnough) {
    respond({});
    process.exit(0);
  }

  state[convId] = { ...prev, tier: targetTier, steps: effectiveSteps, window: currentWindow, lastCheckpointStep };
  saveState(state);

  const agentInstruction =
    targetTier === 'red'
      ? `[BurnCap — 🔴 Красная зона контекста: ${winLabel}, ${statsSuffix}] Каждый следующий шаг стоит как ~${multiplier}x старта (жёсткая остановка на ${fmtTokens(hardStopWindow)}). Заверши текущий атомарный шаг чисто, коротко сообщи пользователю в конце ответа про размер окна и предложи /compact или новый чат.${modelHint}`
      : `[BurnCap — 🟡 Жёлтая зона контекста: ${winLabel}, ${statsSuffix}] В конце ответа одной короткой строкой напомни пользователю, что перед следующей задачей выгодно сделать /compact.${modelHint}`;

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
