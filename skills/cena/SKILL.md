---
name: cena
description: "Расчёт стоимости чата Antigravity ($ API-экв., токены, сабагенты, лимит) и КПД (0–100). Триггеры: /cena, /цена, /cost, цена:, цена сегодня, /цена разбери."
---

# Стоимость и КПД чата (`/цена` / `/cena` / `/cost`)

> **Примечание:** Короткие вызовы `/цена`, `/cena`, `/cost` и `/цена сегодня` перехватываются `PreInvocation`-хуком `calc-chat-cost.mjs` мгновенно с расходом **0 токенов**. Этот скилл срабатывает, когда пользователь вызвал `/cena` из меню или попросил живой разбор (`/цена разбери`).

## Шаги выполнения (Fast Path — 1 команда)

1. Запусти готовый анализатор через `run_command` (НЕ читай `transcript.jsonl` вручную через `read_file`, чтобы не раздувать контекст!). Путь к скрипту — `hooks/calc-chat-cost.mjs` в корне папки этого плагина (обычно `$HOME/.gemini/config/plugins/chat-cost-hud/hooks/calc-chat-cost.mjs`):
   - Для текущей беседы:
     ```bash
     node "$HOME/.gemini/config/plugins/chat-cost-hud/hooks/calc-chat-cost.mjs" --conv "<Conversation ID из user_information>"
     ```
   - Для сводки за весь сегодняшний день:
     ```bash
     node "$HOME/.gemini/config/plugins/chat-cost-hud/hooks/calc-chat-cost.mjs" --today
     ```

2. Выведи полученную Markdown-карточку как есть и (если просили разбор) добавь 2–3 конкретные строчки: какой шаг/модель съел больше всего свежих токенов и как поднять КПД в этом чате.
