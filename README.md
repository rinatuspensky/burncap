# 🔥 BurnCap — Live Token, Quota & Cost HUD for Antigravity

**English** | [Русский](README.ru.md) | [Español](README.es.md)

**Stop burning your Antigravity quota blindly.**  
BurnCap is a **100% local, zero-dependency** plugin for Google Antigravity that shows real-time chat cost (`$` API-equivalent), 5h / 7d quota pace, context window growth, live efficiency score (`0–100`), and stops token leaks **before** they happen using **0-token runtime hooks**.

---

## Why BurnCap?

- **Live Side-Panel HUD:** See current chat cost, quota share, prompt cache hit rate, and when to run `/compact` or start a fresh chat — Minimal mode by default, Detailed analytics one toggle away.
- **0-Token Runtime Guards:** Automatically catches oversized file reads (`>20 KB` whole-file dumps), minified JSON/logs, SQL without `LIMIT`, doom-loops (3–5 repeated failures), and context window bloat (`2x` price tier warnings) without spending model tokens.
- **Instant Chat Commands (`0 tokens`):** Type `/cost` (or `/cost today`) right in Antigravity chat to get an instant receipt table with subagents, model routing savings, and efficiency breakdown.
- **Hide Heavy Files from AI:** Built-in scanner finds lockfiles, bundles, dumps, and huge SVGs and adds them to AI ignore configs without touching Git.
- **Trilingual UI:** Switch between **English**, **Русский**, and **Español** anytime in HUD settings (`⚙`).

---

## 30-Second Install (Antigravity)

**Requirements:** Node.js `>= 18` and Git.

### Windows (PowerShell)
```powershell
git clone https://github.com/rinatuspensky/burncap.git "$env:USERPROFILE\.gemini\config\plugins\chat-cost-hud"
```

### macOS / Linux
```bash
git clone https://github.com/rinatuspensky/burncap.git "$HOME/.gemini/config/plugins/chat-cost-hud"
```

### Enable in Antigravity
1. Restart Antigravity (or refresh **Plugins / Customizations**).
2. Enable **BurnCap** in your Plugins list.
3. Open the **BurnCap** side panel, or type `/cost` in any chat.

*(Tip: click `⚙` in the HUD to switch language to English / Русский / Español and pick Minimal or Detailed mode.)*

### Update later
```bash
git -C "$HOME/.gemini/config/plugins/chat-cost-hud" pull
```
*(Your personal `settings.json` is never overwritten.)*

---

## Privacy & Security

- **100% local:** Runs on `127.0.0.1` with strict localhost CORS.
- **Zero telemetry:** Never sends your source code, prompts, transcripts, or file paths anywhere.
- **Zero npm dependencies:** Pure Node.js ESM — easy to inspect every line of code.
- The only optional network request is manually clicking **"Update prices"** in settings to fetch public model pricing from OpenRouter / LiteLLM.

---

## Early Feedback & Bug Reports

BurnCap is actively evolving based on real Antigravity workflows. If you hit an install issue (especially on macOS/Linux), spot a bug, or want a metric added:

- 🐛 **[Report a Bug](https://github.com/rinatuspensky/burncap/issues/new/choose)**
- 💡 **[Share Feedback / Ideas](https://github.com/rinatuspensky/burncap/discussions)**

You can also click **Feedback** directly at the bottom of BurnCap's `⚙` Settings tab.

---

## License

[MIT](LICENSE)
