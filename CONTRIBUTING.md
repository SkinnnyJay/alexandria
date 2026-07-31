# Contributing

## Setup

```bash
pnpm install          # Node >= 22, pnpm 10
pnpm run build
pnpm test
pnpm run typecheck
pnpm run lint
pnpm run check-deps   # architectural boundaries
```

## Layout

| Path | Role |
|---|---|
| `apps/cli`, `apps/mcp`, `apps/api`, `apps/tui`, `apps/ws` | Transports only — no business logic |
| `packages/runtime` | Composition root (`createContainer`) |
| `packages/application` | Use cases + ports |
| `packages/*` | Domain services and adapters |

## Rules

1. Prefer `Result<T, E>` across package boundaries; don't swallow errors.
2. Validate external inputs with Zod contracts.
3. Keep magic numbers in `@alexandria/domain` constants or config.
4. Add/adjust tests with the change; don't leave `passWithNoTests` on packages that have real tests.
5. Do not commit secrets or `.alexandria/db.sqlite`.
6. New transports need an ADR-010 parity-matrix update + depcruise green + a temp-vault behavioral test.
7. Optional config fields must respect `exactOptionalPropertyTypes` (spread patterns).
8. `await createContainer(config)` — it is async.
9. Plugin `tier: worker` is reserved and rejected by the loader until a worker runtime ships (ADR-005); use `tier: in-process`.

## Config footguns

- URL intake / Docker require `policyLevel: research|public`.
- LlmCompiler requires `llm.enabled: true` **and** `llm.budgetUsd > 0` plus an API key.
- When `budgetUsd > 0`, set `llm.fallbackCostPerMillionUsd` (unknown models never charge $0).
- `search.enableVector: true` enables hybrid FTS5 + sqlite-vec via `embeddingProvider: hash|openai`. Rebuild after provider/dim change. FTS + vector upsert in one transaction when vector is on.
- MCP/API/WS are fail-closed without a config file; CLI/TUI may use `createDefaultConfig`.
- Non-loopback API bind requires `ALEX_ALLOW_REMOTE=1` and `ALEX_API_TOKEN`.

See `alexandria.example.yaml`, `README.md`, and `docs/adrs.md`.
