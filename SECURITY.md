# Security & Privacy Policy — Token HUD

Token HUD is designed around a single non-negotiable invariant:
**Zero lines of your code, prompts, diffs, or credentials ever leave your machine.**

---

## 1. What Token HUD Reads Locally (Read-Only)
Token HUD only reads local session log files on your computer:
- **Antigravity:** `~/.gemini/antigravity/brain/<convId>/.system_generated/logs/transcript.jsonl` (compact transcript only; never reads `transcript_full.jsonl`).
- **Claude Code:** `~/.claude/projects/**/*.jsonl` (local JSONL session transcripts).
- **Local settings:** `~/.config/token-hud/settings.json` (your language, daily budget, and window thresholds).

## 2. What Token HUD NEVER Does
- **Zero network calls:** No telemetry, no analytics, no crash reporters, no remote API requests.
- **Zero external OAuth / session token access:** Token HUD never reads tokens or cookies from Claude Desktop, Codex, Cursor, browser profiles, or `.env` files.
- **Zero external npm dependencies:** Pure Node.js (`>= 18`) standard library only — zero supply-chain risk.
- **Zero code exfiltration:** Prompts, LLM responses, source code, and tool outputs stay strictly in local memory during parsing and are never transmitted anywhere.

## 3. Local HUD Server Hardening (`sidecars/hud/server.mjs`)
- **Loopback-only binding:** Binds strictly to `127.0.0.1` (never `0.0.0.0`).
- **Strict CORS:** Rejects cross-origin requests (`403 Forbidden`) from any non-local origin. Only `http://127.0.0.1:<port>` and `http://localhost:<port>` are allowed.
- **Mandatory per-session auth token:** Every `/api/*` request requires `X-Sidecar-Token` or `?token=...`. If no env token is provided, a cryptographically random 24-byte hex token is generated on startup.
- **Path traversal protection:** All `convId` query parameters are validated against `^[a-zA-Z0-9_-]{4,128}$` before any filesystem path resolution.

## 4. Reporting a Vulnerability
If you discover a security issue in Token HUD, please open a private security advisory on GitHub or report it via the repository maintainer's contact channel.
