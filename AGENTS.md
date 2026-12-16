# AGENTS.md — BurnCap (chat-cost-hud)

## Модули
- `INVARIANTS.md` — продуктовые и архитектурные инварианты BurnCap (экономия токенов для разработчиков и команд на подписках).
- `core/index.mjs`, `core/outcome-metrics.mjs`, `core/settings.mjs`, `core/i18n.mjs`, `core/sync-pricing.mjs`, `core/model-pricing.json` — общее ядро: тарифы, пороги x2, метрики результата и потерь, настройки (`uiMode: minimal|detailed`, `lang: ru|en|es`), локализация и локальные даты.
- `adapters/os/` (`windows.mjs`, `macos.mjs`, `linux.mjs`, `index.mjs`) — слой адаптеров ОС (пути к конфигам/данным, безопасный запуск компактного окна HUD).
- `adapters/agents/` (`antigravity/`, `codex/{parser,helpers,handoff}.mjs`, `index.mjs`) — слой адаптеров агентов (парсер сессий Codex `~/.codex/sessions/**/rollout-*.jsonl`, установщик скилла `$cena` и блока `AGENTS.md`).
- `bin/burncap.mjs` — кроссплатформенный CLI (`cost`, `hud`, `setup`, `doctor`).
- `hooks/calc-chat-cost.mjs` + `hooks/cost/{triggers,pricing,kpi-and-steps,analyzer,subagents,formatter}.mjs` — расчёт стоимости и КПД (`analyzeConversation`, CLI `--conv`/`--today`/`--json` и `PreInvocation`-хук).
- `hooks/context-watchdog.mjs` + `hooks/watchdog/{transcript-stats,payload-guard,messages}.mjs` — `PreInvocation`-предохранитель окна контекста и крупных файлов (0 токенов).
- `sidecars/hud/server.mjs` + `{theme,conversations,today,period-aggregator,handoff,assets-handler}.mjs` — HTTP-сервер (`createHudServer`) на `127.0.0.1` со строгим локальным CORS, валидацией `convId`, защищённой раздачей `/assets/*` и эндпоинтами `/`, `/healthz`, `/api/*`.
- `sidecars/hud/ui.html` + `sidecars/hud/assets/{styles,js}/` — боковая панель HUD (нативные CSS и ES-модули без сборщиков; режимы «Минималистичный» и «Подробно», RU/EN).
- `skills/cena/SKILL.md` — скилл для `/цена` и `/цена разбери`.

## Проверка и смоук
- Тесты: `node --test tests/calc-chat-cost.test.mjs tests/server.smoke.test.mjs`
- CLI: `node hooks/calc-chat-cost.mjs --today`
- Smoke сайдкара: `$env:ANTIGRAVITY_SIDECAR_WEB_PORT="18765"; node sidecars/hud/server.mjs` → `GET /healthz`, `GET /api/chat`

## Инварианты
- Перед изменениями сверяйся с [INVARIANTS.md](INVARIANTS.md).
- `server.mjs` читает `ui.html` на каждый запрос, но модули `.mjs` импортирует при старте (после правок `.mjs` нужен рестарт сайдкара).
- Не читать `transcript_full.jsonl` целиком; парсить только компактный `transcript.jsonl`.
- Ссылка на панель плагина: `[🔥 BurnCap](sidecar://chat-cost-hud/hud/)`.
