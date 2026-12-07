# Token HUD

**100% local AI token cost, Context Tax, Zero-Diff Waste, and efficiency HUD for Antigravity & Claude Code.**  
Zero dependencies · Zero telemetry · Multilingual (**EN / RU / ES**) · Zero-token `/cost` hook.

![Token HUD — Live Local Dashboard](assets/hud-preview.png)

## Quickstart (1 command, `< 60s`)

```bash
# Today's summary across Antigravity & Claude Code
npx token-hud

# Open live local HUD in your browser (binds 127.0.0.1 with random session token)
npx token-hud --ui

# 1-line status bar for Claude Code / terminal prompt
npx token-hud --statusline
```

---

## Why Token HUD?

Most developers and engineering teams unknowingly waste **30–60% of their AI token budget and subscription quota** on three invisible leaks:

1. **Context Tax:** When a session grows from 22K to 140K tokens, every new prompt costs **5–6x** more than a fresh chat.
2. **Unfiltered Dumps:** One `read_file` on a lockfile or an unfiltered test log can inject 20K+ fresh tokens into every subsequent turn.
3. **Model Overkill:** Running flagship reasoning models on routine edits on a bloated context window.

Token HUD puts live telemetry right beside your agent so you can spot leaks immediately and know **exactly when to run `/compact` or switch models**.

---

## Key Features

- **⚡ Zero-Token Slash Commands (`PreInvocation` Hook):**
  - **English:** `/cost`, `/cost today`
  - **Русский:** `/цена`, `/cena`, `/цена сегодня`
  - **Español:** `/costo`, `/coste`, `/costo hoy`
  - Instant Markdown receipt injected into chat with **0 model tokens spent**.
- **📊 Live Sidecar HUD:**
  - Interactive SVG context timeline (Window & `$`, Token Breakdown by category, Cache vs Cache Rebuild).
  - **🔥 Top-3 Token Spikes:** pinpoints the exact step, file, or shell command that caused the biggest token jump.
  - **Efficiency Score (0–100, Grade S–D):** balances useful output against raw dumps, tool errors, repeated edits, and Context Tax.
  - **Subscription Quota Index (`Quota idx`)** alongside API-equivalent `$` estimates.
- **📅 Today / 7d / 30d History & Project Breakdown:**
  - Daily spend bar chart, average efficiency trend, and automatic spend grouping by project.
- **⚙️ Local Settings & Shareable Reports:**
  - Custom daily budget (`$/day`) with progress bar, customizable Yellow/Red window thresholds, and one-click **Copy Markdown** export.
- **🔒 100% Local & Private ([SECURITY.md](./SECURITY.md)):**
  - Pure Node.js (`>= 18`), zero npm dependencies, zero network calls, zero third-party OAuth token reads. Strict loopback CORS + mandatory per-session token on `127.0.0.1`.
- **🧭 Agent FinOps Metrics (beyond raw token counters):**
  - **Zero-Diff Waste:** flags expensive sessions (`>=4` steps, `>=$0.50`) that produced `0` edited files.
  - **Baseline / MCP Tax:** measures how much `$` and `%` of your chat goes to re-sending static system prompt & MCP tool definitions on every turn.
  - **Context Stock & Quota Pacing:** estimates `~N steps to 200K (2x tier)` and compares daily spend against time-of-day pace.

## Comparison: Token HUD vs `ccusage` vs API Gateways

| Capability | Token HUD | `ccusage` | API Gateways (LiteLLM / OpenRouter) |
| :--- | :---: | :---: | :---: |
| Works on subscriptions ($20–$200) & API | ✅ | ✅ | ❌ (API only) |
| Zero code / prompt exfiltration (100% local) | ✅ | ✅ | ⚠️ (proxy sees traffic) |
| **Efficiency Score (0–100) & Zero-Diff Waste** | ✅ | ❌ | ❌ |
| **Top-3 Spikes, Thrashing & Baseline/MCP Tax** | ✅ | ❌ | ❌ |
| **Context Stock (`~N steps to 200K`) & Quota Pacing** | ✅ | ❌ | ❌ |
| Live SVG HUD + 0-token `/cost` hook | ✅ | ❌ | ⚠️ (web console only) |

---

## Installation (Antigravity)

Clone the repository into your Antigravity plugins directory:

**macOS / Linux:**
```bash
git clone https://github.com/4epexa/token-hud.git ~/.gemini/config/plugins/token-hud
```

**Windows (PowerShell):**
```powershell
git clone https://github.com/4epexa/token-hud.git "$env:USERPROFILE\.gemini\config\plugins\token-hud"
```

Reload or enable **Token HUD** in Antigravity Customizations.  
Type `/cost` (or `/цена` / `/costo`) in any chat, or open the **💰 Token HUD** sidecar pane.

---

## CLI Usage

```bash
# Today's summary (local timezone)
node hooks/calc-chat-cost.mjs --today --lang en

# Specific session (en | ru | es)
node hooks/calc-chat-cost.mjs --conv <conversationId> --lang es

# Raw JSON output
node hooks/calc-chat-cost.mjs --conv <conversationId> --json
```

---

## Roadmap

- [x] **v1.2** — Cross-platform Antigravity plugin, EN/RU/ES localization, Top-3 Token Spikes, 7d/30d history by project, local budget settings, `core + adapters` architecture.
- [ ] **v1.3** — Standalone CLI & web dashboard adapter for **Claude Code** (`~/.claude/projects`) and **OpenAI Codex CLI** (`~/.codex/sessions`).
- [ ] **v1.4** — Team anonymized report aggregator.

Missing a model? Open a 1-minute PR to [`hooks/model-pricing.json`](hooks/model-pricing.json) — see [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Want Automated Guardrails?

Token HUD shows *where* tokens leak. If you want a ready-to-install pack of automated guardrails, anti-bloat hooks, and team `AGENTS.md` / `CLAUDE.md` rules to cut token waste by 30–60% without manual policing — check out **Token Diet Kit** *(coming soon)*.

---

## License

[MIT](LICENSE) © 2026 Rinat
