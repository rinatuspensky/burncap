/**
 * BurnCap Codex Layer Installer.
 * Installs the `$cena` skill into ~/.codex/skills/cena/SKILL.md and idempotently
 * merges the BurnCap rules block into ~/.codex/AGENTS.md without overwriting user rules.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getOsAdapter } from '../../os/index.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES_DIR = path.join(__dirname, 'templates');
const DEFAULT_BURNCAP_ROOT = path.resolve(__dirname, '..', '..', '..');

const START_MARKER = '<!-- BURNCAP:START -->';
const END_MARKER = '<!-- BURNCAP:END -->';

const PACKAGE_NAME = 'burncap';

/**
 * Resolves how Codex skills/AGENTS.md should invoke BurnCap CLI:
 * - 'npx' when executed from a temporary npx cache (_npx), so paths never go stale;
 * - 'global' when installed globally in node_modules;
 * - 'local' when running from a local repository clone.
 * @param {string} burncapRoot
 * @param {'auto' | 'npx' | 'global' | 'local'} [mode]
 * @returns {'npx' | 'global' | 'local'}
 */
export function resolveInvocationMode(burncapRoot, mode = 'auto') {
  if (mode === 'npx' || mode === 'global' || mode === 'local') return mode;
  const norm = String(burncapRoot || '').replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/_npx/') || norm.includes('/npm-cache/_npx/')) return 'npx';
  if (norm.includes(`/node_modules/${PACKAGE_NAME}`)) return 'global';
  return 'local';
}

/**
 * Renders template placeholders with OS-appropriate BurnCap CLI commands.
 * @param {string} template
 * @param {string} burncapBinPath
 * @param {ReturnType<typeof getOsAdapter>} osAdapter
 * @param {'npx' | 'global' | 'local'} invocationMode
 */
function renderTemplate(template, burncapBinPath, osAdapter, invocationMode) {
  const buildCmd = (args) => {
    if (invocationMode === 'npx') return `npx -y ${PACKAGE_NAME} ${args.join(' ')}`;
    if (invocationMode === 'global') return `burncap ${args.join(' ')}`;
    return osAdapter.formatNodeCommand(burncapBinPath, args);
  };

  const cmdChat = buildCmd(['cost', '--agent', 'codex']);
  const cmdToday = buildCmd(['cost', '--agent', 'codex', '--today']);
  const cmdHud = buildCmd(['hud', '--agent', 'codex', '--open', '--detach']);

  return template
    .replaceAll('{{BURNCAP_CMD_CHAT}}', cmdChat)
    .replaceAll('{{BURNCAP_CMD_TODAY}}', cmdToday)
    .replaceAll('{{BURNCAP_CMD_HUD}}', cmdHud);
}

/**
 * Builds the CLI command string for Codex hooks.json.
 * @param {string} burncapBinPath
 * @param {ReturnType<typeof getOsAdapter>} osAdapter
 * @param {'npx' | 'global' | 'local'} invocationMode
 */
function buildHookCommand(burncapBinPath, osAdapter, invocationMode) {
  if (invocationMode === 'npx') return `npx -y ${PACKAGE_NAME} hook-codex`;
  if (invocationMode === 'global') return 'burncap hook-codex';
  return osAdapter.formatNodeCommand(burncapBinPath, ['hook-codex']);
}

/**
 * Idempotently merges BurnCap UserPromptSubmit + PreToolUse entries into ~/.codex/hooks.json
 * without overwriting unrelated user hooks.
 * @param {string} existingRaw
 * @param {string} hookCommand
 * @returns {{ content: string, action: 'created' | 'updated' | 'unchanged' }}
 */
export function mergeCodexHooksJson(existingRaw, hookCommand) {
  let root = {};
  const isNew = !existingRaw || !existingRaw.trim();
  if (!isNew) {
    try {
      const parsed = JSON.parse(existingRaw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        root = parsed;
      }
    } catch {
      root = {};
    }
  }

  const hooksContainer =
    root.hooks && typeof root.hooks === 'object' && !Array.isArray(root.hooks)
      ? root.hooks
      : root;

  const isBurnCapEntry = (entry) => {
    if (!entry || typeof entry !== 'object') return false;
    if (String(entry.command || '').includes('hook-codex')) return true;
    if (Array.isArray(entry.hooks)) {
      return entry.hooks.some((h) => String(h?.command || '').includes('hook-codex'));
    }
    return false;
  };

  const desiredPromptEntry = {
    matcher: '',
    hooks: [{ type: 'command', command: hookCommand }],
  };
  const desiredPreToolEntry = {
    matcher: 'Bash|shell|exec_command|local_shell',
    hooks: [{ type: 'command', command: hookCommand }],
  };

  const upsertEvent = (eventKey, desiredEntry) => {
    const prevList = Array.isArray(hooksContainer[eventKey]) ? hooksContainer[eventKey] : [];
    const filtered = prevList.filter((e) => !isBurnCapEntry(e));
    hooksContainer[eventKey] = [...filtered, desiredEntry];
  };

  upsertEvent('UserPromptSubmit', desiredPromptEntry);
  upsertEvent('PreToolUse', desiredPreToolEntry);

  const nextContent = `${JSON.stringify(root, null, 2)}\n`;
  if (!isNew && nextContent === existingRaw) {
    return { content: existingRaw, action: 'unchanged' };
  }
  return { content: nextContent, action: isNew ? 'created' : 'updated' };
}

/**
 * Idempotently inserts or replaces the marked BurnCap block inside AGENTS.md content.
 * @param {string} existingContent
 * @param {string} blockContent
 * @returns {{ content: string, action: 'created' | 'updated' | 'unchanged' }}
 */
export function mergeBurnCapAgentsBlock(existingContent, blockContent) {
  const trimmedBlock = blockContent.trim();
  if (!existingContent || !existingContent.trim()) {
    return { content: `${trimmedBlock}\n`, action: 'created' };
  }

  const startIdx = existingContent.indexOf(START_MARKER);
  const endIdx = existingContent.indexOf(END_MARKER);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existingContent.slice(0, startIdx);
    const after = existingContent.slice(endIdx + END_MARKER.length);
    const next = `${before}${trimmedBlock}${after}`;
    if (next === existingContent) {
      return { content: existingContent, action: 'unchanged' };
    }
    return { content: next, action: 'updated' };
  }

  const sep = existingContent.endsWith('\n\n')
    ? ''
    : existingContent.endsWith('\n')
      ? '\n'
      : '\n\n';
  return {
    content: `${existingContent}${sep}${trimmedBlock}\n`,
    action: 'updated',
  };
}

/**
 * Installs the BurnCap Codex skill and optional AGENTS.md block.
 * @param {{
 *   codexHome?: string,
 *   burncapRoot?: string,
 *   withAgentsMd?: boolean,
 *   dryRun?: boolean,
 *   osAdapter?: ReturnType<typeof getOsAdapter>,
 * }} [opts]
 */
export function installCodexLayer(opts = {}) {
  const osAdapter = opts.osAdapter || getOsAdapter();
  const codexHome = opts.codexHome ? path.resolve(opts.codexHome) : osAdapter.getCodexHome();
  const burncapRoot = opts.burncapRoot ? path.resolve(opts.burncapRoot) : DEFAULT_BURNCAP_ROOT;
  const withAgentsMd = opts.withAgentsMd !== false;
  const withHooks = opts.withHooks !== false;
  const dryRun = Boolean(opts.dryRun);

  const burncapBinPath = path.join(burncapRoot, 'bin', 'burncap.mjs');
  const invocationMode = resolveInvocationMode(burncapRoot, opts.commandMode || 'auto');
  const skillDir = path.join(codexHome, 'skills', 'cena');
  const skillTarget = path.join(skillDir, 'SKILL.md');
  const agentsTarget = path.join(codexHome, 'AGENTS.md');
  const hooksTarget = path.join(codexHome, 'hooks.json');

  const skillTpl = fs.readFileSync(path.join(TEMPLATES_DIR, 'SKILL.md'), 'utf8');
  const renderedSkill = renderTemplate(skillTpl, burncapBinPath, osAdapter, invocationMode);

  const result = {
    os: osAdapter.id,
    codexHome,
    invocationMode,
    dryRun,
    actions: [],
  };

  // 1. Install/update ~/.codex/skills/cena/SKILL.md
  const existingSkill = fs.existsSync(skillTarget) ? fs.readFileSync(skillTarget, 'utf8') : null;
  if (existingSkill === renderedSkill) {
    result.actions.push({ file: skillTarget, action: 'unchanged' });
  } else {
    const action = existingSkill === null ? 'created' : 'updated';
    if (!dryRun) {
      fs.mkdirSync(skillDir, { recursive: true });
      fs.writeFileSync(skillTarget, renderedSkill, 'utf8');
    }
    result.actions.push({ file: skillTarget, action });
  }

  // 2. Install/update BurnCap block in ~/.codex/AGENTS.md
  if (withAgentsMd) {
    const agentsTpl = fs.readFileSync(path.join(TEMPLATES_DIR, 'AGENTS.md'), 'utf8');
    const renderedBlock = renderTemplate(agentsTpl, burncapBinPath, osAdapter, invocationMode);
    const existingAgents = fs.existsSync(agentsTarget) ? fs.readFileSync(agentsTarget, 'utf8') : '';
    const merged = mergeBurnCapAgentsBlock(existingAgents, renderedBlock);
    if (!dryRun && merged.action !== 'unchanged') {
      fs.mkdirSync(codexHome, { recursive: true });
      fs.writeFileSync(agentsTarget, merged.content, 'utf8');
    }
    result.actions.push({ file: agentsTarget, action: merged.action });
  }

  // 3. Install/update BurnCap watchdog hooks in ~/.codex/hooks.json
  if (withHooks) {
    const hookCmd = buildHookCommand(burncapBinPath, osAdapter, invocationMode);
    const existingHooks = fs.existsSync(hooksTarget) ? fs.readFileSync(hooksTarget, 'utf8') : '';
    const mergedHooks = mergeCodexHooksJson(existingHooks, hookCmd);
    if (!dryRun && mergedHooks.action !== 'unchanged') {
      fs.mkdirSync(codexHome, { recursive: true });
      fs.writeFileSync(hooksTarget, mergedHooks.content, 'utf8');
    }
    result.actions.push({ file: hooksTarget, action: mergedHooks.action });
  }

  return result;
}
