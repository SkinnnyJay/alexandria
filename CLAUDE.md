# CLAUDE.md

Project guidance for agents working in this repository.

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them — don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" that wasn't requested.
- If you write 200 lines and it could be 50, rewrite it.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

- Don't refactor unrelated code.
- Match existing style.
- Remove imports/variables your changes made unused — leave pre-existing dead code unless asked.

## 4. Goal-Driven Execution

Transform tasks into verifiable goals. Prefer: write a failing test → make it pass → typecheck.

```
1. [Step] → verify: [check]
2. [Step] → verify: [check]
```

## Overview

Alexandria is a **pnpm + Turborepo** TypeScript monorepo (Node ≥ 22).

- Transports: `apps/cli`, `apps/mcp`, `apps/api`, `apps/tui`, `apps/ws` (no business logic)
- Composition root: `packages/runtime`
- Use cases: `packages/application`
- Git is source of truth; SQLite is the read model

## Working agreements

- Do not commit unless explicitly asked.
- Keep temporary artifacts in `.tmp/` and logs in `.logs/`.
- Never commit secrets or local env files.
- Prefer `Result<T,E>` over thrown errors across package boundaries.
- Config gates matter: `policyLevel`, `llm.enabled`, `llm.budgetUsd`.

## Commands

```bash
pnpm install
pnpm test
pnpm run typecheck
pnpm run check-deps
pnpm run lint
pnpm run build
```

## Notes

Migration sources are two predecessor projects (wiki-llm, alexander-llm) that are not public.
The migrators in `scripts/migrate-*.js` only read Markdown + YAML frontmatter from a directory you
point them at — see `docs/cutover.md` for the expected vault layout and the `--source` flag.
