# Agent guide

Alexandria is a pnpm + Turborepo TypeScript monorepo (Node >= 22.14, pnpm 10).
[CONTRIBUTING.md](CONTRIBUTING.md) has the full rules; read its "Config footguns"
before changing configuration or anything it gates (`policyLevel`, `llm.enabled`,
`llm.budgetUsd`).

## Architecture rules

- Git is the source of truth; SQLite is the read model.
- `apps/*` are transports with no business logic. `packages/runtime` is the
  composition root and `packages/application` holds use cases and ports.
- Return `Result<T, E>` rather than throwing across package boundaries.
- A new CLI command, MCP tool or API route fails `verify` until both the ADR-010
  parity matrix (`docs/adr/`) and the `ROWS` map in `scripts/parity.test.mjs`
  list it.

## Working agreements

- Do not commit unless explicitly asked.
- Keep temporary artifacts in `.tmp/` and logs in `.logs/`.
- Never commit secrets, local env files or `.alexandria/`.

## Commands

```bash
pnpm install
pnpm run build
pnpm run verify   # run before reporting done: typecheck, lint, format, tests, boundaries
pnpm --filter @alexandria/vault test   # one package; build first
```

CI runs more than `verify` does. Before a change that touches the vault, the
SQLite schema or a transport, also run `pnpm run stress` and
`pnpm run test:coverage`.
