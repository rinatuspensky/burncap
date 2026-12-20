# Security & Privacy Policy

BurnCap is built around a strict **100% Local-First** guarantee.

## What BurnCap Reads Locally

To calculate token usage, quota pace, and efficiency metrics, BurnCap reads only local session metadata and logs already stored on your machine by your AI coding tools:
- Local Antigravity / Codex session transcripts and token usage counters;
- Local project configuration files (only when running the built-in `ai-ignore` scanner or hooks);
- Your local BurnCap preferences (`settings.json`).

## What BurnCap NEVER Does

- **No telemetry or analytics:** Zero tracking pixels, zero usage beacons, zero crash dumps sent over the network.
- **No cloud sync of code or prompts:** Your source code, prompts, transcripts, file paths, and database schemas never leave your machine.
- **No external npm dependencies:** Pure Node.js ESM — zero third-party supply-chain packages to audit.
- **No public network exposure:** The HUD HTTP server binds strictly to `127.0.0.1` with strict localhost CORS.

## Optional Network Requests

The **only** outbound network request BurnCap can make is when you explicitly click **"Update prices"** in HUD settings (`⚙`) to download public model pricing tables. If you never click it, BurnCap makes **zero** network requests.

## Reporting a Vulnerability

If you discover a security issue (for example, a localhost CORS bypass, path traversal, or unsafe hook behavior):
- Please **do not** open a public issue with exploit details.
- Report it privately via GitHub Security Advisories: `https://github.com/rinatuspensky/burncap/security/advisories/new`

We aim to acknowledge reports within 48 hours and release a fix as soon as possible.
