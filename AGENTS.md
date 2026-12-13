# AGENTS.md — BurnCap (chat-cost-hud)

## Модули
- `INVARIANTS.md` — продуктовые и архитектурные инварианты BurnCap (экономия токенов для разработчиков и команд на подписках).
- `core/index.mjs`, `core/settings.mjs`, `core/i18n.mjs`, `core/sync-pricing.mjs`, `core/model-pricing.json` — общее ядро: тарифы, пороги x2, настройки (`uiMode: minimal|detailed`, `lang: ru|en`), локализация и локальные даты.
- `adapters/os/` (`windows.mjs`, `macos.mjs`, `linux.mjs`, `index.mjs`) — слой адаптеров ОС (пути к конфигам/данным, безопасный запуск компактного окна HUD).
- `adapters/agents/` (`antigravity/`, `codex/`, `index.mjs`) — слой адаптеров агентов (парсер сессий Codex `~/.codex/sessions/**/rollout-*.jsonl`, установщик скилла `$cena` и блока `AGENTS.md`).
- `bin/burncap.mjs` — кроссплатформенный CLI (`cost`, `hud`, `setup`, `doctor`).
- `hooks/calc-chat-cost.mjs` — расчёт стоимости и КПД (`analyzeConversation`, CLI `--conv`/`--today`/`--json` и `PreInvocation`-хук).
- `hooks/context-watchdog.mjs` — `PreInvocation`-предохранитель окна контекста и крупных файлов (0 токенов).
- `sidecars/hud/server.mjs` — HTTP-сервер (`createHudServer`) на `127.0.0.1` со строгим локальным CORS, валидацией `convId` и эндпоинтами `/`, `/healthz`, `/api/chat`, `/api/today`, `/api/settings`, `/api/sync-pricing`.
- `sidecars/hud/ui.html` — боковая панель HUD (по умолчанию режим «Минималистичный», расширенная аналитика в режиме «Подробно», русский по умолчанию + EN).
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
