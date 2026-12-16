# CLAUDE.md

Project guidance for agents working in this repository. [CONTRIBUTING.md](CONTRIBUTING.md) has the
full rules.

## Overview

Alexandria is a pnpm + Turborepo TypeScript monorepo (Node >= 22.13).

- Transports: `apps/cli`, `apps/mcp`, `apps/api`, `apps/tui`, `apps/ws` (no business logic)
- Composition root: `packages/runtime`
- Use cases: `packages/application`
- Git is the source of truth; SQLite is the read model

## Working agreements

- Do not commit unless explicitly asked.
- Keep temporary artifacts in `.tmp/` and logs in `.logs/`.
- Never commit secrets or local env files.
- Prefer `Result<T, E>` over thrown errors across package boundaries.
- Config gates matter: `policyLevel`, `llm.enabled`, `llm.budgetUsd`.

## Commands

```bash
pnpm install
pnpm run build
pnpm run verify   # typecheck, lint, format, tests, boundary checks
```
