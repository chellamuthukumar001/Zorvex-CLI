# Contributing to Zorvex

Thank you for your interest in contributing to **Zorvex**!

## Development Setup

```bash
git clone https://github.com/zorvex-ai/zorvex.git
cd zorvex
npm install
npm run typecheck
npm test
npm run build
```

Run locally in development mode:

```bash
npm run dev
```

## Pull Request Checklist

1. Keep changes minimal, well-typed (`strict` TypeScript), and free of duplicated logic.
2. Add or update unit tests in `tests/` for new tools, permission rules, provider adapters, or config behavior.
3. Ensure `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` all pass cleanly.
4. Never commit `.zorvex/settings.local.json`, API keys, or test credentials.
