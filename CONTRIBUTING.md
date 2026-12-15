# Contributing

## Setup

```bash
pnpm install          # Node >= 22.6, pnpm 10
pnpm run build
pnpm run verify       # typecheck + lint + format + tests + dependency boundaries
```

`pnpm run verify` is the local subset of CI: `typecheck`, `lint`, `lint:root`, `format:check`,
`test`, `test:scripts`, `check-deps`. Green locally means the static gates will be green in CI.

CI runs more on top of that, and those can still fail a PR that passes `verify`:

| CI job              | What it adds                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `test`              | the same suite across Node 22 and 24, on Linux and macOS, plus `test:scripts`              |
| `e2e`               | `example:verify`, `pnpm run stress`, and the coverage gate in `scripts/check-coverage.mjs` |
| `dependency-review` | blocks new dependencies with high-severity advisories                                      |
| `codeql`            | static security analysis                                                                   |

Run `pnpm run stress` and `pnpm run test:coverage` locally before a PR that touches the vault, the
SQLite schema, or a transport.

### Native dependencies

`better-sqlite3` and `sqlite-vec` are native modules and are compiled during `pnpm install`. If that
step fails you are usually missing a build toolchain: on macOS install the Xcode command line tools
(`xcode-select --install`), on Debian/Ubuntu install `build-essential` and `python3`. Node must be
22 or newer — check `node -v` against `.nvmrc` before filing an issue.

## Submitting changes

1. Fork and branch from `main`. Branch names are free-form.
2. Make the change with tests alongside it.
3. `pnpm run verify` must pass.
4. Open a PR and fill in the template. CI must be green before review.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/)
(`feat:`, `fix:`, `docs:`, `chore:`, `refactor:`, `test:`) — the existing history already does.

## Layout

| Path                                                      | Role                                 |
| --------------------------------------------------------- | ------------------------------------ |
| `apps/cli`, `apps/mcp`, `apps/api`, `apps/tui`, `apps/ws` | Transports only — no business logic  |
| `packages/runtime`                                        | Composition root (`createContainer`) |
| `packages/application`                                    | Use cases + ports                    |
| `packages/*`                                              | Domain services and adapters         |

## Rules

1. Prefer `Result<T, E>` across package boundaries; don't swallow errors.
2. Validate external inputs with Zod contracts.
3. Keep magic numbers in `@alexandria/domain` constants or config.
4. Add/adjust tests with the change; don't leave `passWithNoTests` on packages that have real tests.
5. Do not commit secrets or `.alexandria/db.sqlite`.
6. New transports need an ADR-010 parity-matrix update + depcruise green + a temp-vault behavioral test.
   The matrix is enforced by `scripts/parity.test.mjs`, so a new command, MCP tool, or API route
   fails `verify` until both the ADR table and that checker's `ROWS` map know about it.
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

- `search.embeddingProvider: openai` requires `OPENAI_API_KEY` independently of `llm.enabled`.

See [`alexandria.example.yaml`](alexandria.example.yaml), [`docs/`](docs/README.md), and
[`docs/adr/`](docs/adr/README.md). Participation is covered by the
[Code of Conduct](CODE_OF_CONDUCT.md).
