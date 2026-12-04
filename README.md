# chat-cost-hud — Antigravity Plugin

Единый плагин Antigravity для мониторинга стоимости бесед (`$` API-эквивалент), расхода токенов по моделям, налога на контекст, интегрального КПД (0–100) и исторического графика расхода.

## Структура
- `hooks/calc-chat-cost.mjs` — парсер `transcript.jsonl` (+ сабагенты), расчёт `$`, КПД, `timeline[]`, CLI и `PreInvocation`-хук (0 токенов).
- `hooks/model-pricing.json` — тарифы моделей, пороги `>200K` и веса лимита.
- `sidecars/hud/` — локальный HTTP-сервер (`server.mjs`), UI с графиком (`ui.html`) и конфиг боковой панели (`sidecar.json`).
- `skills/cena/SKILL.md` — slash-команда `/cena` и режим `/цена разбери`.

## Проверка после правок
```powershell
node hooks/calc-chat-cost.mjs --today
```
После изменения `hooks/calc-chat-cost.mjs` или `sidecars/hud/server.mjs` нужно перезапустить сайдкар (выкл/вкл плагин в настройках Antigravity). Изменения только в `sidecars/hud/ui.html` подхватываются сразу по обновлению панели.
