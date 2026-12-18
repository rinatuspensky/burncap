import fs from 'node:fs';
import path from 'node:path';
import { resolveSubagentTrigger } from './triggers.mjs';
import { summarizeSubagentTask } from './kpi-and-steps.mjs';

export function parseSubagentToolCall(name, args, callerModel, currentTurnTriggers) {
  const unquote = (v) => String(v || '').replace(/^"+|"+$/g, '').trim();
  if (name === 'invoke_subagent') {
    const typeName = unquote(args.TypeName);
    return {
      role: unquote(args.Role) || typeName || 'subagent',
      requestedModel: unquote(args.Model) || 'inherit',
      typeName,
      task: summarizeSubagentTask(args.Prompt || ''),
      callerModel,
      trigger: resolveSubagentTrigger(name, typeName, currentTurnTriggers),
    };
  }
  if (name === 'swarm' && unquote(args.action) === 'add') {
    return {
      role: unquote(args.name) || 'swarm-worker',
      requestedModel: unquote(args.model) || 'inherit',
      typeName: 'swarm',
      task: summarizeSubagentTask(args.brief || ''),
      callerModel,
      trigger: resolveSubagentTrigger(name, 'swarm', currentTurnTriggers),
    };
  }
  if (name === 'run_workflow') {
    return {
      role: 'workflow',
      requestedModel: 'inherit',
      typeName: 'run_workflow',
      task: summarizeSubagentTask(args.Description || ''),
      callerModel,
      trigger: resolveSubagentTrigger(name, 'run_workflow', currentTurnTriggers),
    };
  }
  return null;
}

const STRUCTURED_SUBAGENT_ID_RE =
  /"(?:conversationId|conversation_id|childConversationId|taskConversationId|subagentConversationId)"\s*:\s*"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})"/gi;
const RAW_UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SUBAGENT_OUTPUT_MARKER_RE =
  /Created the following subagent:|"conversationId"\s*:|"conversation_id"\s*:|spawned\s+(?:worker|subagent)|workflow\s+started/i;

/**
 * Checks whether a conversation transcript was started explicitly by a human user (root chat)
 * rather than spawned as a system/subagent conversation.
 * @param {string} brainDir
 * @param {string} candidateId
 * @returns {boolean}
 */
export function isUserRootConversation(brainDir, candidateId) {
  try {
    const tf = path.join(brainDir, candidateId, '.system_generated', 'logs', 'transcript.jsonl');
    if (!fs.existsSync(tf)) return false;
    const fd = fs.openSync(tf, 'r');
    const buf = Buffer.alloc(512);
    const bytes = fs.readSync(fd, buf, 0, 512, 0);
    fs.closeSync(fd);
    const firstLine = buf.toString('utf8', 0, bytes).split('\n')[0] || '';
    return /"source"\s*:\s*"USER(?:_EXPLICIT)?"/.test(firstLine);
  } catch {
    return false;
  }
}

export function collectSubagentIdsFromOutput({ content, convId, brainDir, subagentCallsPending, pendingSubagentCalls, subagentIds, subagentMeta }) {
  const text = String(content || '');
  const hasExplicitSpawnHeader = text.includes('Created the following subagent:');
  if (subagentCallsPending <= 0 && !hasExplicitSpawnHeader) {
    return subagentCallsPending;
  }
  if (!SUBAGENT_OUTPUT_MARKER_RE.test(text)) {
    return subagentCallsPending;
  }

  const extracted = [];
  let match;
  STRUCTURED_SUBAGENT_ID_RE.lastIndex = 0;
  while ((match = STRUCTURED_SUBAGENT_ID_RE.exec(text)) !== null) {
    extracted.push(match[1]);
  }
  if (extracted.length === 0 && subagentCallsPending > 0 && text.length <= 2000) {
    extracted.push(...(text.match(RAW_UUID_RE) || []));
  }

  const validIds = [...new Set(extracted)].filter(
    (m) => m !== convId && fs.existsSync(path.join(brainDir, m)) && !isUserRootConversation(brainDir, m),
  );
  if (validIds.length > 0) {
    const meta = pendingSubagentCalls.length > 0 ? pendingSubagentCalls.shift() : null;
    for (const m of validIds) {
      subagentIds.add(m);
      if (meta && !subagentMeta.has(m)) subagentMeta.set(m, meta);
    }
    if (subagentCallsPending > 0) return Math.max(0, subagentCallsPending - 1);
  }
  return subagentCallsPending;
}

export function analyzeChildSubagents({
  depth,
  subagentIds,
  subagentMeta,
  visited,
  pricing,
  analyzeConversationFn,
  ensureTriggerBucket,
  unpricedModels,
}) {
  const subagents = [];
  const routingMap = [];
  if (depth >= 3) return { subagents, routingMap };

  for (const subId of subagentIds) {
    if (visited.size > 30) break;
    const subStats = analyzeConversationFn(subId, '', pricing, visited, depth + 1);
    if (!subStats || subStats.plannerSteps <= 0) continue;

    const meta = subagentMeta.get(subId);
    if (meta) {
      Object.assign(subStats, {
        requestedModel: meta.requestedModel,
        role: meta.role,
        typeName: meta.typeName,
        task: meta.task || '',
        callerModel: meta.callerModel || '',
        trigger: meta.trigger || { key: 'model:subagent', label: 'model', kind: 'model', mode: 'auto' },
      });
    } else {
      subStats.trigger = { key: 'model:subagent', label: 'model', kind: 'model', mode: 'auto' };
    }

function flattenChildSummaries(children, out = []) {
  for (const c of children || []) {
    out.push({
      convId: c.convId,
      typeName: c.typeName || '',
      role: c.role || '',
      model: c.byModel?.[0]?.label || '',
      steps: c.ownCost !== undefined ? c.plannerSteps : (c.grandSteps || 0),
      cost: c.ownCost ?? (c.grandCost || 0),
      maxWindow: c.maxWindow || 0,
      webSearchHits: c.webSearch?.ownHits ?? (c.webSearch?.hits || 0),
    });
    if (Array.isArray(c.subagents) && c.subagents.length > 0) flattenChildSummaries(c.subagents, out);
  }
  return out;
}

    const trBucket = ensureTriggerBucket(subStats.trigger);
    if (trBucket) {
      if (subStats.trigger.kind === 'model') trBucket.hits += 1;
      trBucket.subagentCount += 1;
      trBucket.subagentSteps += subStats.grandSteps || 0;
      trBucket.subagentCost += subStats.grandCost || 0;
      if (Array.isArray(trBucket.subagents)) {
        trBucket.subagents.push({
          convId: subId,
          typeName: subStats.typeName || '',
          role: subStats.role || '',
          model: subStats.byModel?.[0]?.label || '',
          steps: subStats.grandSteps || 0,
          cost: subStats.grandCost || 0,
          maxWindow: subStats.maxWindow || 0,
          webSearchHits: subStats.webSearch?.hits || 0,
          children: flattenChildSummaries(subStats.subagents),
        });
      }
    }

    subStats.spawnedBy = depth === 0 ? '__main__' : '';
    for (const u of subStats.unpricedModels || []) unpricedModels.add(u);
    for (const bm of subStats.byModel || []) {
      routingMap.push({
        convId: subId,
        role: meta?.role || 'subagent',
        requestedModel: meta?.requestedModel || 'unknown',
        actualModelId: bm.modelId,
        actualLabel: bm.label,
      });
    }
    for (const rm of subStats.routingMap || []) routingMap.push(rm);
    subagents.push(subStats);
  }
  return { subagents, routingMap };
}
