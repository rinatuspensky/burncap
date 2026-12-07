# Contributing to Token HUD

Thanks for helping make AI token efficiency transparent for every developer!

## Quick 1-Minute Contribution: Add a New Model

Missing a model or seeing an outdated price?

1. Edit [`hooks/model-pricing.json`](hooks/model-pricing.json) and add the model entry (`input`, `cacheRead`, `output` per 1M tokens in USD, `tieredMultiplier`, `quotaWeight`, `quotaTier`).
2. Run `npm test` (zero external dependencies, Node 18+).
3. Open a Pull Request — CI runs automatically on Ubuntu and Windows.

## Adding a New Platform Adapter (Claude Code / OpenAI Codex / etc.)

Token HUD separates platform log parsing from analytics:

- Platform adapters live in `lib/adapters/<platform>.mjs` and produce a `NormalizedSession`.
- Core scoring, Context Tax, Top-3 spikes, and Markdown reports live in `lib/analyzer.mjs`.

See `lib/adapters/antigravity.mjs` for the reference contract.

## Adding a Language

Dictionaries live in `lib/i18n.mjs` (CLI/Hook) and `UI_I18N` in `sidecars/hud/ui.html`.
