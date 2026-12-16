---
name: cena
description: "Antigravity chat cost ($ API-equiv.), tokens, subagents, quota weight & efficiency score (0–100). Triggers: /cost, /cost today, /cost analyze, /cena, /цена, /цена сегодня, /цена разбери, /costo, /costo hoy, /costo analizar."
---

# Chat Cost & Efficiency (`/cost` / `/цена` / `/costo`)

> **Note:** Short invocations (`/cost`, `/cost today`, `/цена`, `/цена сегодня`, `/costo`, `/costo hoy`) are intercepted instantly by the `PreInvocation` hook `calc-chat-cost.mjs` with **0 model tokens**. This skill runs when invoked from the menu or when an AI breakdown is requested (`/cost analyze`, `/цена разбери`, `/costo analizar`).

## Steps (Fast Path — 1 command)

1. Run the built-in analyzer via `run_command` (do NOT read `transcript.jsonl` manually with `read_file` to avoid bloating context). Script path is `hooks/calc-chat-cost.mjs` inside this plugin folder (usually `$HOME/.gemini/config/plugins/chat-cost-hud/hooks/calc-chat-cost.mjs`):
   - Current conversation:
     ```bash
     node "$HOME/.gemini/config/plugins/chat-cost-hud/hooks/calc-chat-cost.mjs" --conv "<Conversation ID from user_information>"
     ```
   - Today's summary:
     ```bash
     node "$HOME/.gemini/config/plugins/chat-cost-hud/hooks/calc-chat-cost.mjs" --today
     ```

2. Output the Markdown card as-is and (if a breakdown was requested) add 2–3 concise actionable lines in the user's language (EN / RU / ES): which step/model burned the most fresh tokens and how to improve efficiency in this chat.
