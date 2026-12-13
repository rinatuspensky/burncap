#!/usr/bin/env node
/**
 * BurnCap Universal CLI (Windows / macOS / Linux • Antigravity & OpenAI Codex).
 *
 * Commands:
 *   node bin/burncap.mjs cost   [--agent auto|codex|antigravity] [--session <id>] [--today] [--json]
 *   node bin/burncap.mjs hud    [--agent auto|codex|antigravity] [--port 8765] [--open]
 *   node bin/burncap.mjs setup  [--agent codex] [--codex-home <dir>] [--no-agents-md] [--dry-run]
 *   node bin/burncap.mjs doctor [--codex-home <dir>]
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

const { getOsAdapter, openLocalHudUrl } = await import(
  pathToFileURL(path.join(ROOT_DIR, 'adapters', 'os', 'index.mjs')).href
);
const { resolveAgentAdapter, detectAvailableAgents } = await import(
  pathToFileURL(path.join(ROOT_DIR, 'adapters', 'agents', 'index.mjs')).href
);
const { installCodexLayer } = await import(
  pathToFileURL(path.join(ROOT_DIR, 'adapters', 'agents', 'codex', 'installer.mjs')).href
);
const { runCodexHookFromStdin } = await import(
  pathToFileURL(path.join(ROOT_DIR, 'adapters', 'agents', 'codex', 'hook-watchdog.mjs')).href
);
const { loadPricing, getLocalDateStr } = await import(
  pathToFileURL(path.join(ROOT_DIR, 'core', 'index.mjs')).href
);
const { formatChatCard } = await import(
  pathToFileURL(path.join(ROOT_DIR, 'hooks', 'calc-chat-cost.mjs')).href
);

function parseArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] && !args[0].startsWith('-') ? args.shift().toLowerCase() : 'cost';
  const flags = {
    agent: 'auto',
    session: '',
    today: false,
    json: false,
    open: false,
    detach: false,
    port: 8765,
    codexHome: '',
    withAgentsMd: true,
    withHooks: true,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--help' || a === '-h') flags.help = true;
    else if (a === '--today') flags.today = true;
    else if (a === '--json') flags.json = true;
    else if (a === '--open') flags.open = true;
    else if (a === '--detach' || a === '-d') flags.detach = true;
    else if (a === '--dry-run') flags.dryRun = true;
    else if (a === '--no-agents-md') flags.withAgentsMd = false;
    else if (a === '--no-hooks') flags.withHooks = false;
    else if (a === '--agent' && args[i + 1]) flags.agent = args[++i];
    else if ((a === '--session' || a === '--conv') && args[i + 1]) flags.session = args[++i];
    else if (a === '--port' && args[i + 1]) flags.port = Number(args[++i]) || 8765;
    else if (a === '--codex-home' && args[i + 1]) flags.codexHome = args[++i];
  }
  return { cmd, flags };
}

function printHelp() {
  console.log(`BurnCap CLI — кроссплатформенный контроль стоимости и КПД (Windows / macOS / Linux)

Команды:
  cost   [--agent auto|codex|antigravity] [--session <id>] [--today] [--json]
         Показать стоимость и КПД текущей сессии (или сводку за сегодня).

  hud    [--agent auto|codex|antigravity] [--port 8765] [--open]
         Запустить локальный живой HUD (127.0.0.1) и при --open открыть его в компактном окне.

  setup  [--agent codex] [--codex-home <путь>] [--no-agents-md] [--dry-run]
         Установить скилл $cena и блок правил BurnCap в ~/.codex/ (для Codex App / CLI).

  doctor [--codex-home <путь>]
         Проверить ОС, найденных агентов, количество сессий и статус установки.`);
}

function fmtUsd(v) {
  return `$${Number(v || 0).toFixed(2)}`;
}

function fmtTokens(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
  if (num >= 1_000) return `${Math.round(num / 1_000)}K`;
  return String(Math.round(num));
}

function runCostCommand(flags, osAdapter) {
  const adapter = resolveAgentAdapter(flags.agent, {
    osAdapter,
    fallbackAgent: 'codex',
    codexHome: flags.codexHome || undefined,
  });
  const pricing = loadPricing();

  if (flags.today) {
    const todayStr = getLocalDateStr();
    const recent = adapter.listRecentSessions({ limit: 200 });
    const rows = [];
    for (const s of recent) {
      if (getLocalDateStr(new Date(s.mtimeMs)) !== todayStr) continue;
      const stats = adapter.analyzeSession(s.id, pricing, s.filePath);
      if (!stats || stats.plannerSteps === 0) continue;
      rows.push({
        id: s.id,
        title: adapter.getSessionTitle(s.id, s.filePath),
        cost: stats.grandCost,
        steps: stats.plannerSteps,
        tokens: stats.totalProcessed,
        score: stats.score,
        grade: stats.grade,
        savings: stats.totalSavingsUsd || 0,
        rateLimits: stats.codexRateLimits || null,
      });
    }
    rows.sort((a, b) => b.cost - a.cost);
    const totalCost = rows.reduce((s, r) => s + r.cost, 0);
    const totalTokens = rows.reduce((s, r) => s + r.tokens, 0);
    const totalSavings = rows.reduce((s, r) => s + r.savings, 0);
    const avgScore = rows.length ? Math.round(rows.reduce((s, r) => s + r.score, 0) / rows.length) : 0;

    if (flags.json) {
      console.log(JSON.stringify({ agent: adapter.id, date: todayStr, count: rows.length, totalCost, totalTokens, totalSavings, avgScore, chats: rows }, null, 2));
      return;
    }

    if (rows.length === 0) {
      console.log(`> 💰 **BurnCap (${adapter.label}) за ${todayStr}:** сессий пока нет.`);
      return;
    }

    console.log(`> ### 💰 BurnCap (${adapter.label}) за ${todayStr}: \`${fmtUsd(totalCost)}\` • Сессий: **${rows.length}** • Средний КПД: **${avgScore}/100**`);
    console.log(`> Токены: \`${fmtTokens(totalTokens)}\` • Экономия кэша: \`${fmtUsd(totalSavings)}\``);
    const rl = rows.find((r) => r.rateLimits)?.rateLimits;
    if (rl?.window5h) {
      const part5 = `5ч: ${Math.round(rl.window5h.usedPct)}%`;
      const part7 = rl.window7d ? ` • 7д: ${Math.round(rl.window7d.usedPct)}%` : '';
      console.log(`> Лимит Codex: \`${part5}${part7}\``);
    }
    console.log('>');
    console.log('> | Сессия | Шагов | Токены | КПД | Стоимость |');
    console.log('> | :--- | :---: | :---: | :---: | :---: |');
    for (const r of rows.slice(0, 10)) {
      console.log(`> | ${r.title.replace(/\|/g, '/')} | ${r.steps} | ${fmtTokens(r.tokens)} | ${r.score} (${r.grade}) | ${fmtUsd(r.cost)} |`);
    }
    return;
  }

  const sessionId = flags.session || adapter.getLatestSessionId();
  if (!sessionId) {
    if (flags.json) {
      console.log(JSON.stringify({ agent: adapter.id, error: 'no_sessions_found', sessionsRoot: adapter.getSessionsRoot() }));
    } else {
      console.log(`> 💰 **BurnCap (${adapter.label}):** активных сессий не найдено в \`${adapter.getSessionsRoot()}\`.`);
    }
    return;
  }

  const stats = adapter.analyzeSession(sessionId, pricing);
  if (flags.json) {
    console.log(JSON.stringify(stats, null, 2));
    return;
  }

  console.log(formatChatCard(stats));
  if (stats?.codexRateLimits?.window5h) {
    const rl = stats.codexRateLimits;
    const p5 = `5ч: ${Math.round(rl.window5h.usedPct)}%`;
    const p7 = rl.window7d ? ` • 7д: ${Math.round(rl.window7d.usedPct)}%` : '';
    console.log(`> 📊 **Лимит Codex:** \`${p5}${p7}\``);
  }
}

async function runHudCommand(flags, osAdapter) {
  if (flags.detach) {
    const childArgs = [path.join(ROOT_DIR, 'bin', 'burncap.mjs'), 'hud', '--agent', flags.agent, '--port', String(flags.port)];
    if (flags.open) childArgs.push('--open');
    if (flags.codexHome) childArgs.push('--codex-home', flags.codexHome);
    const child = spawn(process.execPath, childArgs, {
      detached: true,
      stdio: 'ignore',
      shell: false,
      windowsHide: true,
    });
    child.unref();
    console.log(`[BurnCap HUD] Запущен в фоне -> http://127.0.0.1:${flags.port}/`);
    return;
  }

  const { createHudServer } = await import(
    pathToFileURL(path.join(ROOT_DIR, 'sidecars', 'hud', 'server.mjs')).href
  );
  const adapter = resolveAgentAdapter(flags.agent, {
    osAdapter,
    fallbackAgent: 'codex',
    codexHome: flags.codexHome || undefined,
  });

  const server = createHudServer({
    port: flags.port,
    agent: adapter.id,
    osAdapter,
    codexHome: flags.codexHome || undefined,
    settingsPath: adapter.id === 'codex' ? path.join(adapter.getHomeDir(), 'burncap-settings.json') : undefined,
    allowNoAuth: true,
  });

  server.listen(flags.port, '127.0.0.1', () => {
    const url = `http://127.0.0.1:${flags.port}/`;
    console.log(`[BurnCap HUD] ${adapter.label} (${osAdapter.label}) -> ${url}`);
    if (flags.open) {
      const opened = openLocalHudUrl(url, { appWindow: true, osAdapter });
      if (!opened.ok) {
        console.warn(`[BurnCap HUD] Не удалось открыть окно автоматически: ${opened.error}`);
      }
    }
  });

  function shutdown() {
    server.close(() => process.exit(0));
  }
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
}

function runSetupCommand(flags, osAdapter) {
  const res = installCodexLayer({
    codexHome: flags.codexHome || undefined,
    burncapRoot: ROOT_DIR,
    withAgentsMd: flags.withAgentsMd,
    withHooks: flags.withHooks,
    dryRun: flags.dryRun,
    osAdapter,
  });

  if (flags.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const modeTag = res.dryRun ? ' (пробный прогон --dry-run)' : '';
  console.log(`BurnCap → Codex setup [${res.os}]${modeTag}`);
  console.log(`Папка Codex: ${res.codexHome}`);
  for (const a of res.actions) {
    console.log(`  - [${a.action}] ${a.file}`);
  }
  console.log('\nГотово! В Codex теперь можно писать `$cena`, а для живого окна запустить:');
  console.log(`  ${osAdapter.formatNodeCommand(path.join(ROOT_DIR, 'bin', 'burncap.mjs'), ['hud', '--agent', 'codex', '--open'])}`);
}

function runDoctorCommand(flags, osAdapter) {
  const available = detectAvailableAgents({
    osAdapter,
    codexHome: flags.codexHome || undefined,
  });
  const codexHome = flags.codexHome ? path.resolve(flags.codexHome) : osAdapter.getCodexHome();
  const codexSkillInstalled = fs.existsSync(path.join(codexHome, 'skills', 'cena', 'SKILL.md'));

  const report = {
    os: { id: osAdapter.id, platform: osAdapter.platform, label: osAdapter.label },
    node: process.version,
    agents: available.map((a) => ({
      id: a.id,
      label: a.label,
      sessionsRoot: a.getSessionsRoot(),
      sessionsCount: a.listRecentSessions({ limit: 500 }).length,
      latestSessionId: a.getLatestSessionId(),
    })),
    codexSkillInstalled,
  };

  if (flags.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`BurnCap Doctor — ${report.os.label} (${report.os.platform}), Node ${report.node}`);
  if (report.agents.length === 0) {
    console.log('  Агенты не обнаружены (проверь ~/.codex/sessions или ~/.gemini/antigravity/brain).');
  } else {
    for (const a of report.agents) {
      console.log(`  ✔ ${a.label}: ${a.sessionsCount} сессий (${a.sessionsRoot})`);
    }
  }
  console.log(`  Скилл Codex ($cena): ${codexSkillInstalled ? '✔ установлен' : '✖ не установлен (запусти setup)'}`);
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv);
  if (flags.help) {
    printHelp();
    return;
  }
  const osAdapter = getOsAdapter();

  if (cmd === 'cost' || cmd === 'cena') {
    runCostCommand(flags, osAdapter);
  } else if (cmd === 'hud') {
    await runHudCommand(flags, osAdapter);
  } else if (cmd === 'setup' || cmd === 'install') {
    runSetupCommand(flags, osAdapter);
  } else if (cmd === 'hook-codex') {
    process.exitCode = await runCodexHookFromStdin();
  } else if (cmd === 'doctor' || cmd === 'status') {
    runDoctorCommand(flags, osAdapter);
  } else {
    console.error(`Неизвестная команда: ${cmd}`);
    printHelp();
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error('[BurnCap] Error:', err?.message || err);
  process.exitCode = 1;
});
