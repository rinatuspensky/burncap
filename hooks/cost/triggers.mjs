const SLASH_CMD_ALIASES = new Map([
  ['boost', { key: 'cmd:/boost', label: '/boost', kind: 'command' }],
  ['сложно', { key: 'cmd:/boost', label: '/boost', kind: 'command' }],
  ['plan', { key: 'cmd:/plan', label: '/plan', kind: 'command' }],
  ['план', { key: 'cmd:/plan', label: '/plan', kind: 'command' }],
  ['teamwork', { key: 'cmd:/teamwork', label: '/teamwork', kind: 'command' }],
  ['goal', { key: 'cmd:/goal', label: '/goal', kind: 'command' }],
  ['цель', { key: 'cmd:/goal', label: '/goal', kind: 'command' }],
  ['grill-me', { key: 'cmd:/grill-me', label: '/grill-me', kind: 'command' }],
  ['интервью', { key: 'cmd:/grill-me', label: '/grill-me', kind: 'command' }],
  ['swarm', { key: 'cmd:/swarm', label: '/swarm', kind: 'command' }],
  ['compact', { key: 'cmd:/compact', label: '/compact', kind: 'command' }],
  ['learn', { key: 'cmd:/learn', label: '/learn', kind: 'command' }],
  ['browser', { key: 'cmd:/browser', label: '/browser', kind: 'command' }],
  ['schedule', { key: 'cmd:/schedule', label: '/schedule', kind: 'command' }],
  ['wave', { key: 'skill:wave', label: 'wave', kind: 'skill' }],
  ['flow', { key: 'skill:flow', label: 'flow', kind: 'skill' }],
  ['поток', { key: 'skill:flow', label: 'flow', kind: 'skill' }],
  ['brain', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['мозг', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['brainux', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['ux', { key: 'skill:ux', label: 'ux', kind: 'skill' }],
  ['diag', { key: 'skill:diag', label: 'diag', kind: 'skill' }],
  ['диаг', { key: 'skill:diag', label: 'diag', kind: 'skill' }],
  ['drift', { key: 'skill:drift-guard', label: 'drift-guard', kind: 'skill' }],
  ['дрейф', { key: 'skill:drift-guard', label: 'drift-guard', kind: 'skill' }],
  ['phoenix', { key: 'skill:phoenix', label: 'phoenix', kind: 'skill' }],
  ['феникс', { key: 'skill:phoenix', label: 'phoenix', kind: 'skill' }],
  ['zvezda', { key: 'skill:zvezda', label: 'zvezda', kind: 'skill' }],
  ['звезда', { key: 'skill:zvezda', label: 'zvezda', kind: 'skill' }],
  ['north-star', { key: 'skill:zvezda', label: 'zvezda', kind: 'skill' }],
  ['plandnya', { key: 'skill:plandnya', label: 'plandnya', kind: 'skill' }],
  ['план-дня', { key: 'skill:plandnya', label: 'plandnya', kind: 'skill' }],
  ['close-day', { key: 'skill:close-day', label: 'close-day', kind: 'skill' }],
  ['закрытие', { key: 'skill:close-day', label: 'close-day', kind: 'skill' }],
  ['rediska', { key: 'skill:rediska', label: 'rediska', kind: 'skill' }],
  ['редиска', { key: 'skill:rediska', label: 'rediska', kind: 'skill' }],
  ['cena', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['цена', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['cost', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['costo', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['coste', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['финал', { key: 'skill:verification-loop', label: 'verification-loop', kind: 'skill' }],
  ['article-critic', { key: 'skill:article-idea-critic', label: 'article-idea-critic', kind: 'skill' }],
  ['идея', { key: 'skill:article-idea-critic', label: 'article-idea-critic', kind: 'skill' }],
  ['generate-fresh-ideas', { key: 'skill:generate-fresh-ideas', label: 'generate-fresh-ideas', kind: 'skill' }],
  ['идеи', { key: 'skill:generate-fresh-ideas', label: 'generate-fresh-ideas', kind: 'skill' }],
]);

const COLON_PREFIX_ALIASES = new Map([
  ['план', { key: 'cmd:/plan', label: '/plan', kind: 'command' }],
  ['сложно', { key: 'cmd:/boost', label: '/boost', kind: 'command' }],
  ['цель', { key: 'cmd:/goal', label: '/goal', kind: 'command' }],
  ['интервью', { key: 'cmd:/grill-me', label: '/grill-me', kind: 'command' }],
  ['финал', { key: 'skill:verification-loop', label: 'verification-loop', kind: 'skill' }],
  ['мозг', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['brain', { key: 'skill:brain', label: 'brain', kind: 'skill' }],
  ['ux', { key: 'skill:ux', label: 'ux', kind: 'skill' }],
  ['диаг', { key: 'skill:diag', label: 'diag', kind: 'skill' }],
  ['дрейф', { key: 'skill:drift-guard', label: 'drift-guard', kind: 'skill' }],
  ['drift', { key: 'skill:drift-guard', label: 'drift-guard', kind: 'skill' }],
  ['феникс', { key: 'skill:phoenix', label: 'phoenix', kind: 'skill' }],
  ['phoenix', { key: 'skill:phoenix', label: 'phoenix', kind: 'skill' }],
  ['звезда', { key: 'skill:zvezda', label: 'zvezda', kind: 'skill' }],
  ['редиска', { key: 'skill:rediska', label: 'rediska', kind: 'skill' }],
  ['цена', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['cost', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['costo', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['coste', { key: 'skill:cena', label: 'cena', kind: 'skill' }],
  ['flow', { key: 'skill:flow', label: 'flow', kind: 'skill' }],
  ['поток', { key: 'skill:flow', label: 'flow', kind: 'skill' }],
  ['идеи', { key: 'skill:generate-fresh-ideas', label: 'generate-fresh-ideas', kind: 'skill' }],
]);

function addTriggerUnique(list, item) {
  if (!item || !item.key) return;
  const existing = list.find((x) => x.key === item.key);
  if (existing) {
    if (existing.mode !== 'manual' && item.mode === 'manual') existing.mode = 'manual';
    return;
  }
  list.push({ ...item });
}

export function detectUserTurnTriggers(rawContent) {
  const txt = String(rawContent || '');
  const found = [];
  const reqMatch = txt.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  const req = (reqMatch ? reqMatch[1] : txt).trim();
  const isBurnCapNotice = /^🔥/u.test(req);

  if (!isBurnCapNotice && req) {
    const slashRe = /(?:^|[\s(])\/([a-zа-яё][a-zа-яё0-9_-]{1,28})(?=$|[\s.,!?;:)])/giu;
    let m;
    while ((m = slashRe.exec(req)) !== null) {
      const token = m[1].toLowerCase();
      const spec = SLASH_CMD_ALIASES.get(token);
      if (spec) {
        const key = spec.kind === 'skill' ? `${spec.key}:manual` : spec.key;
        addTriggerUnique(found, { ...spec, key, mode: 'manual' });
      }
    }
    const colonM = req.match(/^([a-zа-яё-]+)\s*:/iu);
    if (colonM) {
      const spec = COLON_PREFIX_ALIASES.get(colonM[1].toLowerCase());
      if (spec) {
        const key = spec.kind === 'skill' ? `${spec.key}:manual` : spec.key;
        addTriggerUnique(found, { ...spec, key, mode: 'manual' });
      }
    }
  }

  if (/<ORCHESTRATOR>/i.test(txt)) {
    const hasExplicitTeamwork = found.some((x) => x.key === 'cmd:/teamwork');
    const hasExplicitBoost = found.some((x) => x.key === 'cmd:/boost');
    if (!hasExplicitTeamwork && !hasExplicitBoost) {
      addTriggerUnique(found, { key: 'cmd:/boost', label: '/boost', kind: 'command', mode: 'auto' });
    }
  }
  if (/<GRILL_ME>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/grill-me', label: '/grill-me', kind: 'command', mode: 'manual' });
  }
  if (/<LEARN>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/learn', label: '/learn', kind: 'command', mode: 'manual' });
  }
  if (/<PLAN>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/plan', label: '/plan', kind: 'command', mode: 'manual' });
  }
  if (/<GOAL>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/goal', label: '/goal', kind: 'command', mode: 'manual' });
  }
  if (/<TEAMWORK>/i.test(txt)) {
    addTriggerUnique(found, { key: 'cmd:/teamwork', label: '/teamwork', kind: 'command', mode: 'manual' });
  }

  const skillTagRe = /<SKILL>([\s\S]*?)<\/SKILL>/gi;
  let sm;
  while ((sm = skillTagRe.exec(txt)) !== null) {
    const body = sm[1] || '';
    const nameM =
      body.match(/use the "([^"]+)" skill/i) ||
      body.match(/(?:^|[\\/])skills[\\/]([^\\/]+)[\\/]SKILL\.md/i);
    const skillName = nameM ? nameM[1].trim().toLowerCase() : '';
    if (skillName) {
      addTriggerUnique(found, { key: `skill:${skillName}:manual`, label: skillName, kind: 'skill', mode: 'manual' });
    }
  }

  return found;
}

export function extractSkillNameFromPath(rawPath) {
  const clean = String(rawPath || '').replace(/^"+|"+$/g, '').trim();
  const m = clean.match(/(?:^|[\\/])skills[\\/]([^\\/]+)[\\/]SKILL\.md$/i);
  return m ? m[1].trim().toLowerCase() : '';
}

export function resolveSubagentTrigger(callToolName, typeName, currentTurnTriggers) {
  const cleanType = String(typeName || '').replace(/^"+|"+$/g, '').trim();
  if (/^DeepInvestigator/i.test(cleanType)) {
    const explicitBoost = currentTurnTriggers.find((t) => t.key === 'cmd:/boost');
    return {
      key: 'cmd:/boost',
      label: '/boost',
      kind: 'command',
      mode: explicitBoost?.mode || 'auto',
    };
  }
  if (callToolName === 'swarm') {
    const explicit = currentTurnTriggers.find((t) => t.key === 'cmd:/swarm' || t.key === 'cmd:/teamwork');
    if (explicit) return { ...explicit };
    return { key: 'cmd:/swarm', label: '/swarm', kind: 'command', mode: 'auto' };
  }
  const active = currentTurnTriggers.filter((t) => t.key !== 'cmd:/compact');
  if (active.length > 0) {
    const rank = (t) =>
      (t.kind === 'command' && t.mode === 'manual' ? 4 :
       t.kind === 'skill' && t.mode === 'manual' ? 3 :
       t.kind === 'skill' && t.mode === 'auto' ? 2 : 1);
    const sorted = [...active].sort((a, b) => rank(b) - rank(a));
    const primary = sorted[0];
    const extra = sorted.slice(1).map((x) => x.label);
    return extra.length > 0 ? { ...primary, secondary: extra } : { ...primary };
  }
  const subKindRaw = cleanType || (callToolName === 'run_workflow' ? 'workflow' : 'subagent');
  const subKindSlug = subKindRaw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'subagent';
  return { key: `model:${subKindSlug}`, label: subKindRaw, kind: 'model', mode: 'auto' };
}
