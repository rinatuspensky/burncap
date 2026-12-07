---
name: cost
description: >-
  Calculate AI session token cost (API-equiv. USD), Context Tax, Top-3 token spikes, model routing savings, subscription quota index, and integral efficiency score (0-100). Trigger on /cost, /cost today, /cost analyze, /цена, /cena, /цена разбери, /costo, /coste, or /costo analiza.
---

# Token HUD (`/cost` | `/цена` | `/costo`)

> **Note:** Short commands (`/cost`, `/cost today`, `/цена`, `/cena`, `/цена сегодня`, `/costo`, `/costo hoy`) are intercepted automatically by the `PreInvocation` hook (`hooks/calc-chat-cost.mjs`) with **0 model tokens spent**. This skill activates when the user invokes `/cost` from the menu or asks for a live breakdown (`/cost analyze`, `/цена разбери`, `/costo analiza`).

## Execution Steps (Fast Path — 1 command)

1. Run the bundled analyzer via `run_command` (do **NOT** read `transcript.jsonl` directly with `read_file` to avoid bloating context). Resolve the script relative to the installed `token-hud` plugin directory (`~/.gemini/config/plugins/token-hud/hooks/calc-chat-cost.mjs` or the active workspace if developing the plugin):
   - Current session (set `--lang en`, `ru`, or `es` to match the user's language):
     ```bash
     node hooks/calc-chat-cost.mjs --conv "<Conversation ID from user_information>" --lang en
     ```
   - Today's summary:
     ```bash
     node hooks/calc-chat-cost.mjs --today --lang en
     ```

2. Output the Markdown card as-is. If the user asked for an analysis (`/cost analyze` / `/цена разбери` / `/costo analiza`), add 2–3 concise actionable bullets explaining which step/tool caused the biggest token spike and how to raise the efficiency score in this session.
