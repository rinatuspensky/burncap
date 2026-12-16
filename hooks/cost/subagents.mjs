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

export function collectSubagentIdsFromOutput({ content, convId, brainDir, subagentCallsPending, pendingSubagentCalls, subagentIds, subagentMeta }) {
  if (subagentCallsPending > 0 || content.includes('Created the following subagent:')) {
    const uuidRe = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
    const validIds = (content.match(uuidRe) || []).filter((m) => m !== convId && fs.existsSync(path.join(brainDir, m)));
    if (validIds.length > 0) {
      const meta = pendingSubagentCalls.length > 0 ? pendingSubagentCalls.shift() : null;
      for (const m of validIds) {
        subagentIds.add(m);
        if (meta && !subagentMeta.has(m)) subagentMeta.set(m, meta);
      }
      if (subagentCallsPending > 0) return Math.max(0, subagentCallsPending - 1);
    }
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
