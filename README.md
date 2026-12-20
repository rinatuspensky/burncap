# 🔥 BurnCap — Live Token, Quota & Cost HUD for Antigravity & OpenAI Codex

> **Stop burning your AI coding quota blindly.** A 100% local, zero-dependency live HUD and 0-token runtime watchdog that shows where your tokens actually go — and stops leaks *before* they hit your context window.

[![GitHub stars](https://img.shields.io/github/stars/rinatuspensky/burncap?style=social)](https://github.com/rinatuspensky/burncap)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](package.json)
[![100% Local-First](https://img.shields.io/badge/privacy-100%25%20local-2563eb.svg)](SECURITY.md)
[![Node.js >= 18](https://img.shields.io/badge/node-%3E%3D18-339933.svg)](package.json)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](https://github.com/rinatuspensky/burncap/pulls)

**English** | [Русский](README.ru.md) | [Español](README.es.md)

<!-- TODO: Replace with a real HUD screenshot or 10s GIF (put file in assets/hud-preview.png) -->
<!-- ![BurnCap Live HUD](assets/hud-preview.png) -->

---

## 🚀 Why BurnCap?

Built after hitting 5h/7d quotas blindly and auditing a full month of real agent sessions — where **subagents running in the background, cold prompt-cache rebuilds, oversized file dumps, and SQL without `LIMIT`** quietly ate more than half the budget.

- **📊 Live Side-Panel HUD:** Real-time chat cost (`$` API-equivalent), separate 5h / 7d quota pace, prompt cache hit rate, subagent cost tree, and live Efficiency Score (`0–100`) — Minimal mode by default, Detailed analytics one toggle away.
- **🛡️ 0-Token Runtime Guards:** Catches oversized file reads (`>20 KB`), minified JSON/logs, SQL without `LIMIT`, doom-loops, and `2x` window tier bloat (`>200K`) *before* spending model tokens.
- **⚡ Instant Chat Receipts (`0 tokens`):** Type `/cost` (or `/cost today`) in Antigravity — or `$cena` in Codex — for an instant breakdown by subagents, commands, and cache efficiency.
- **🧹 AI-Ignore Scanner:** Finds lockfiles, bundles, dumps, and huge SVGs and hides them from AI tools without touching `.gitignore`.
- **🌍 Trilingual UI:** Switch between **English**, **Русский**, and **Español** anytime in HUD settings (`⚙`).

---

## 🔍 What Leaks BurnCap Catches

| Leak / Pain Point | Real-World Pattern | How BurnCap Stops It (`0 tokens`) |
| :--- | :--- | :--- |
| **🤖 Shadow Subagents** | Background subagents quietly eating 90%+ of a session's cost | Live subagent tree + role cost bar in HUD & `/cost` |
| **📦 Oversized File & Log Dumps** | Whole-file reads (`package-lock.json`, `.diff`, `output.txt`, minified JSON) jumping +50K–100K in 1 step | `token-guard` warns/blocks reads `>20 KB` + `ai-ignore` scanner |
| **📈 200K `2x` Pricing Cliff** | Multi-task marathon chats crossing the double-rate window threshold | `context-watchdog` alerts at `70% / 95%` and prompts `/compact` |
| **🗄️ Raw SQL & Schema Guessing** | `SELECT *` and queries without `LIMIT` flooding context with raw rows | SQL guard enforces explicit columns & `LIMIT <= 50` |
| **🔁 Error Doom-Loops** | Agent retrying the same failing test/build 5–10 times with full logs | `thrashing-guard` halts repetitive loops early |
| **❄️ Prompt Cache Drops** | Long pauses, model switches, or forking 300K chats cold | Live cache hit-rate indicator + efficiency penalty alerts |

---

## ⚡ Quick Start (30 Seconds)

**Requirements:** Node.js `>= 18` and Git (Windows, macOS, Linux).

### Option 1: Google Antigravity (Recommended)

**Windows (PowerShell):**
```powershell
git clone https://github.com/rinatuspensky/burncap.git "$env:USERPROFILE\.gemini\config\plugins\chat-cost-hud"
```

**macOS / Linux:**
```bash
git clone https://github.com/rinatuspensky/burncap.git "$HOME/.gemini/config/plugins/chat-cost-hud"
```

Then:
1. Restart Antigravity (or refresh **Plugins / Customizations**).
2. Enable **BurnCap** in your Plugins list.
3. Open the **BurnCap** side panel, or type `/cost` in any chat.

### Option 2: OpenAI Codex (App & CLI)

```bash
git clone https://github.com/rinatuspensky/burncap.git ~/burncap
cd ~/burncap

# Install $cena skill and BurnCap rules into ~/.codex/
node ./bin/burncap.mjs setup --agent codex

# Launch live local HUD in a compact window
node ./bin/burncap.mjs hud --agent codex --open
```

### Option 3: Quick CLI Diagnostics

```bash
# Check OS, detected agents, sessions, and install status
node ./bin/burncap.mjs doctor

# Print cost & efficiency receipt for today
node ./bin/burncap.mjs cost --today
```

### Update Later

```bash
git -C "$HOME/.gemini/config/plugins/chat-cost-hud" pull
```
*(Your personal `settings.json` is never overwritten.)*

---

## 🎯 Real-World Scenarios

### Scenario 1: "Where did my 5-hour quota go?"
You hit the quota wall mid-afternoon after what felt like a normal coding session. Type `/cost today` (0 tokens) → BurnCap shows one background subagent loop consumed 93% of the session budget and pushed the window past `200K`.

### Scenario 2: Stopping raw DB & log dumps automatically
Your agent runs `SELECT *` or dumps a 45 KB test log back into chat, dragging it through every next turn. BurnCap's 0-token runtime hooks intercept oversized reads and unbounded SQL *before* they land in context.

### Scenario 3: Cleaning noisy repos without touching Git
Run the built-in **AI-Ignore** panel in HUD settings → BurnCap scans for `package-lock.json`, `dist/`, dumps, and huge `.svg` files and adds them to AI ignore configs so agents stop wasting steps reading build artifacts.

---

## 🔒 Privacy & Security

- **100% local:** Runs strictly on `127.0.0.1` with localhost-only CORS.
- **Zero telemetry:** Never sends your source code, prompts, transcripts, or file paths anywhere.
- **Zero npm dependencies:** Pure Node.js ESM — easy to audit every line.
- The only optional network request is manually clicking **"Update prices"** in settings (`⚙`) to fetch public model pricing.

See [SECURITY.md](SECURITY.md) for the full threat model and audit details.

---

## 💬 Early Feedback & Contributing

BurnCap is actively evolving based on real developer workflows. If you hit an install issue (especially on macOS/Linux), spot a bug, or want a metric added:

- 🐛 **[Report a Bug](https://github.com/rinatuspensky/burncap/issues/new/choose)**
- 💡 **[Share Feedback / Feature Ideas](https://github.com/rinatuspensky/burncap/discussions)**

You can also click **Feedback** directly at the bottom of BurnCap's `⚙` Settings tab.

---

## License

[MIT](LICENSE)
