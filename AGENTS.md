# AGENTS.md — chat-cost-hud

## Модули
- `hooks/calc-chat-cost.mjs` — ядро расчёта (экспортирует `analyzeConversation`, также CLI `--conv`/`--today`/`--json` и `PreInvocation`-хук).
- `hooks/model-pricing.json` — цены за 1M токенов, `tieredThreshold: 200000`, `quotaWeight`.
- `sidecars/hud/server.mjs` — HTTP-сервер на `127.0.0.1` (`ANTIGRAVITY_SIDECAR_WEB_PORT`, `ANTIGRAVITY_SIDECAR_UI_TOKEN`), эндпоинты `/`, `/healthz`, `/api/chat`, `/api/today`.
- `sidecars/hud/ui.html` — дашборд + интерактивный SVG-график истории чата.
- `skills/cena/SKILL.md` — скилл для `/cena` и `/цена разбери`.

## Проверка и смоук
- CLI: `node hooks/calc-chat-cost.mjs --today`
- Smoke сайдкара: `$env:ANTIGRAVITY_SIDECAR_WEB_PORT="18765"; node sidecars/hud/server.mjs` → `GET /healthz`, `GET /api/chat`

## Инварианты
- `server.mjs` читает `ui.html` на каждый запрос, но импортирует `calc-chat-cost.mjs` один раз при старте (после правок `.mjs` нужен рестарт сайдкара).
- Не читать `transcript_full.jsonl` целиком; парсить только компактный `transcript.jsonl`.
- Ссылка на панель плагина: `[💰 Цена и КПД](sidecar://chat-cost-hud/hud/)`.
