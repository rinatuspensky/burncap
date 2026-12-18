import { fmtTokens } from './payload-guard.mjs';

/**
 * Builds the hard-stop banner shown directly to the user (0 LLM tokens spent).
 * @param {object} opts
 * @returns {string}
 */
export function buildHardStopBanner(opts) {
  const { tieredMultiplier, preferNewChat } = opts;

  const costPart =
    tieredMultiplier === 2
      ? 'дальше в 2 раза дороже'
      : tieredMultiplier > 1
        ? `дальше в ${tieredMultiplier} раза дороже`
        : 'контекст раздулся';

  if (preferNewChat) {
    return `🛑 Чат переполнен — ${costPart}. Нажми «Новый чат» в BurnCap, напиши /compact или отправь сообщение ещё раз, чтобы продолжить.`;
  }

  return `🛑 Чат переполнен — ${costPart}. Напиши /compact, чтобы сжать, или отправь сообщение ещё раз.`;
}

/**
 * Builds the one-shot systemMessage instruction for yellow/red watchdog alerts.
 * @param {object} opts
 * @returns {string}
 */
export function buildAlertInstruction(opts) {
  const {
    targetTier,
    currentWindow,
    effectiveSteps,
    totalProcessed,
    compactCount = 0,
    hardStopWindow,
    tieredMultiplier,
    isHeavyModel,
    isCarbon,
    preferNewChat,
    earlyCompactMode,
  } = opts;

  const isSevereFatigue = totalProcessed >= 10_000_000;
  const overThreshold = currentWindow > 0 && currentWindow >= hardStopWindow;
  const pricePhrase =
    tieredMultiplier === 2
      ? 'в 2 раза дороже'
      : tieredMultiplier > 1
        ? `в ${tieredMultiplier} раза дороже`
        : '';

  const modelHint = isCarbon
    ? 'Для простых правок хватит `Hydrogen (Med)` или `Neon (Low)`.'
    : isHeavyModel
      ? 'Для простых правок и тестов хватит `Hydrogen (Med)`.'
      : '';

  let alertHeadline = '';
  const alertLines = [];

  if (preferNewChat) {
    alertHeadline = isSevereFatigue ? '**BurnCap · Чат устал — пора в новый**' : '**BurnCap · Пора в новый чат**';
    alertLines.push(
      isSevereFatigue
        ? 'История разрослась, агент начнёт ошибаться чаще, а `/compact` уже не поможет. Нажми **«Новый чат»** в [BurnCap](sidecar://chat-cost-hud/hud/) — контекст скопируется сам.'
        : 'Чат уже длинный — в новом ответы будут чище и дешевле, чем после `/compact`. Нажми **«Новый чат»** в [BurnCap](sidecar://chat-cost-hud/hud/) — контекст скопируется сам.',
    );
  } else if (targetTier === 'red') {
    if (overThreshold) {
      alertHeadline = pricePhrase ? `**BurnCap · Дальше ${pricePhrase}**` : '**BurnCap · Чат переполнен**';
      alertLines.push(
        pricePhrase
          ? 'Напиши `/compact`, чтобы вернуть обычную цену шага.'
          : 'Напиши `/compact`, чтобы сжать чат и не переплачивать.',
      );
    } else {
      alertHeadline = pricePhrase ? `**BurnCap · Скоро станет ${pricePhrase}**` : '**BurnCap · Чат почти переполнен**';
      alertLines.push(
        pricePhrase
          ? 'Напиши `/compact` перед следующим шагом — это спасёт от двойной цены.'
          : 'Напиши `/compact` перед следующим шагом, чтобы сжать контекст.',
      );
    }
  } else {
    alertHeadline = '**BurnCap · Пора сжать чат**';
    alertLines.push(
      earlyCompactMode === 'strict'
        ? 'После 110K качество ответов начинает падать и растёт число переделок. Напиши `/compact`, чтобы сжать историю.'
        : 'Напиши `/compact` — история сожмётся, а шаги станут дешевле без потери качества.',
    );
  }

  const statsParts = [
    currentWindow > 0 ? `Контекст: **${fmtTokens(currentWindow)}**` : `Шагов: **${effectiveSteps || 0}**`,
  ];
  if (totalProcessed > 0) {
    statsParts.push(`Прогнано: **${fmtTokens(totalProcessed)}**`);
  }
  statsParts.push(`Сжатий: **${Number(compactCount) || 0}**`);
  alertLines.push('', statsParts.join(' · '));

  if (modelHint) alertLines.push(modelHint);

  const alertType = targetTier === 'red' || isSevereFatigue ? 'CAUTION' : 'WARNING';
  const alertBlock = [
    `> [!${alertType}]`,
    `> ${alertHeadline}`,
    '>',
    ...alertLines.map((line) => (line ? `> ${line}` : '>')),
  ].join('\n');

  const winLabel = currentWindow > 0 ? `${fmtTokens(currentWindow)} токенов` : `${effectiveSteps} шагов`;
  const oneShotRule =
    'ОДНОКРАТНО (только в этом одном ответе; в следующих ответах и после сообщений субагентов НЕ повторяй этот блок, пока не придёт новое системное сообщение BurnCap): в самом конце ответа (после пустой строки) добавь дословно этот Markdown-блок без изменений (сохрани пустую строку ">"):';
  return `[BurnCap: ${winLabel}] ${oneShotRule}\n\n${alertBlock}`;
}

/**
 * Builds the one-shot systemMessage warning when repeated model switches
 * inside a long window keep invalidating the prompt cache.
 * @param {{ currentWindow: number, count: number }} opts
 * @returns {string}
 */
export function buildModelSwitchWarning({ currentWindow = 0, count = 0 }) {
  const alertBlock = [
    '> [!WARNING]',
    '> **BurnCap · Смена модели сжигает кэш**',
    '>',
    `> В этом длинном чате модель менялась уже **${count}** раз со сбросом кэша — каждый раз история пересчитывается заново и растёт число переделок. Лучше вынести задачу в субагента или открыть новый чат.`,
    '>',
    `> Контекст: **${fmtTokens(currentWindow)}** · Сбросов кэша: **${count}**`,
  ].join('\n');

  const winLabel = currentWindow > 0 ? `${fmtTokens(currentWindow)} токенов` : `${count} смен модели`;
  const oneShotRule =
    'ОДНОКРАТНО (только в этом одном ответе; в следующих ответах и после сообщений субагентов НЕ повторяй этот блок, пока не придёт новое системное сообщение BurnCap): в самом конце ответа (после пустой строки) добавь дословно этот Markdown-блок без изменений (сохрани пустую строку ">"):';
  return `[BurnCap: ${winLabel}] ${oneShotRule}\n\n${alertBlock}`;
}
