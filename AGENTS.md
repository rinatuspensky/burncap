# AGENTS.md — token-hud

## Architecture
- `lib/adapters/antigravity.mjs` — reads Antigravity `transcript.jsonl` → `NormalizedSession` (platform-specific).
- `lib/analyzer.mjs` — platform-agnostic core (cost, Context Tax, Efficiency Score 0–100, Top-3 spikes, Markdown formatters).
- `lib/i18n.mjs` — EN / RU / ES dictionaries, command language detection, local date helper.
- `lib/pricing.mjs` + `hooks/model-pricing.json` — model pricing catalog & unknown-model detection.
- `lib/settings.mjs` — persistent user settings (`$PLUGIN_DATA/settings.json` or `~/.gemini/token-hud-settings.json`).
- `hooks/calc-chat-cost.mjs` — zero-token `PreInvocation` hook & CLI (`--conv`, `--today`, `--lang`, `--json`).
- `sidecars/hud/server.mjs` — `127.0.0.1` HTTP server with `mtimeMs/size` cache (`/api/chat`, `/api/today`, `/api/history`, `/api/settings`, `/api/export`).
- `sidecars/hud/ui.html` — multilingual (EN/RU/ES) sidecar dashboard.
- `skills/cost/SKILL.md` — slash skill for `/cost`, `/цена`, `/costo`.

## Test & Smoke
- Run all tests: `npm test`
- CLI today check: `npm run cli:today`
- Sidecar dev server: `npm run dev:hud`

## Invariants
- **Product & architecture invariants:** see `INVARIANTS.md` (mandatory check before any plan, feature, or PR).
- Zero external npm dependencies; Node >= 18 ESM only.
- Never hardcode user home paths or fixed timezones.
- Never read `transcript_full.jsonl`; parse only compact `transcript.jsonl`.
- Bind HTTP server strictly to `127.0.0.1`.
