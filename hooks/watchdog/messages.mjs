import { fmtTokens } from './payload-guard.mjs';

/**
 * Builds the hard-stop banner shown directly to the user (0 LLM tokens spent).
 * @param {object} opts
 * @returns {string}
 */
export function buildHardStopBanner(opts) {
  const {
    currentWindow,
    effectiveSteps,
    totalProcessed,
    compactCount,
    hardStopWindow,
    redWindow,
    tieredMultiplier,
    snoozeWindowDelta,
    isHeavyModel,
    isCarbon,
    preferNewChat,
    sessionReset,
  } = opts;

  const multiplier = Math.max(2, Math.round((currentWindow || redWindow) / 20_000));
  const modelHint = isCarbon
    ? ' Переключи модель на Hydrogen (Med) или Neon (Low) для рутинных шагов.'
    : isHeavyModel
      ? ' Для рутинных правок/тестов можно переключиться на Hydrogen (Med).'
      : '';

  const thresholdLabel = fmtTokens(hardStopWindow);
  const snoozeK = Math.round(snoozeWindowDelta / 1000);
  const isSevereFatigue = totalProcessed >= 10_000_000;
  const compactOrd = compactCount === 0 ? '1-й ' : '';
  const winShort = currentWindow > 0 ? fmtTokens(currentWindow) : `${effectiveSteps} шагов`;
  const totalShort = totalProcessed > 0 ? fmtTokens(totalProcessed) : '';
  const stopRateLabel = tieredMultiplier > 1 ? `x${tieredMultiplier}` : thresholdLabel;
  const stopRateParen = tieredMultiplier > 1 ? ` (x${tieredMultiplier})` : '';

  const stopSaveReason =
    tieredMultiplier > 1 ? 'вернёт обычный тариф' : `снизит расход (~${multiplier}× от старта)`;
  const totalParen = totalShort ? ` (${totalShort} токенов)` : '';

  if (preferNewChat) {
    return isSevereFatigue
      ? `🛑 Пауза (0 токенов): ${totalShort || `${compactCount} сжатия`} за чат, окно ${winShort}${stopRateParen} — нужен новый чат\n` +
          `После 10M КПД падает до ~26, модель ошибается в 6–7 раз чаще.\n` +
          `• Нажми «Новый чат» в BurnCap — промпт скопируется сам.\n` +
          `• Или отправь сообщение ещё раз (+${snoozeK}K к лимиту).${modelHint}`
      : `🛑 Пауза (0 токенов): ${totalShort || `${compactCount} сжатия`} за чат, окно ${winShort}${stopRateParen} — нужен новый чат\n` +
          `После ${sessionReset.thresholdM}M КПД падает вдвое (~42), ошибок в 5× больше. Повторный /compact уже не поможет.\n` +
          `• Нажми «Новый чат» в BurnCap — промпт скопируется сам.\n` +
          `• Или отправь сообщение ещё раз (+${snoozeK}K к лимиту).${modelHint}`;
  }

  return (
    `🛑 Пауза (0 токенов): окно ${winShort} — тариф вырос до ${stopRateLabel}\n` +
    `Чат свежий${totalParen}: ${compactOrd}/compact ${stopSaveReason} без потери качества.\n` +
    `• Напиши /compact, чтобы сжать историю.\n` +
    `• Или отправь сообщение ещё раз (+${snoozeK}K к лимиту).${modelHint}`
  );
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
    compactCount,
    hardStopWindow,
    redWindow,
    tieredMultiplier,
    isHeavyModel,
    isCarbon,
    preferNewChat,
    sessionReset,
  } = opts;

  const winLabel = currentWindow > 0 ? `${fmtTokens(currentWindow)} токенов` : `${effectiveSteps} шагов`;
  const statsSuffix =
    totalProcessed > 0
      ? `шаг ${effectiveSteps} • накоплено за чат: ${fmtTokens(totalProcessed)}`
      : `шаг ${effectiveSteps}`;
  const multiplier = Math.max(2, Math.round((currentWindow || redWindow) / 20_000));
  const thresholdLabel = fmtTokens(hardStopWindow);
  const isSevereFatigue = totalProcessed >= 10_000_000;
  const compactOrd = compactCount === 0 ? '1-й ' : '';
  const winShort = currentWindow > 0 ? fmtTokens(currentWindow) : `${effectiveSteps} шагов`;
  const totalShort = totalProcessed > 0 ? fmtTokens(totalProcessed) : '';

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
  return targetTier === 'red'
    ? `[BurnCap — 🔥🔥 95%+ порога модели: ${winLabel} (${pctLabel}), ${statsSuffix}] ${oneShotRule}\n\n${alertBlock}`
    : `[BurnCap — 🔥 70%+ порога модели: ${winLabel} (${pctLabel}), ${statsSuffix}] ${oneShotRule}\n\n${alertBlock}`;
}
