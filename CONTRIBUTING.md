# Contributing

## Setup

```bash
pnpm install          # Node >= 22.14, pnpm 10
pnpm run build
pnpm run verify       # typecheck + lint + format + tests + dependency boundaries
```

The root scripts:

| Script                    | What it does                                        |
| ------------------------- | --------------------------------------------------- |
| `build`                   | Build every package (Turborepo)                     |
| `typecheck`               | Type-check every package                            |
| `lint`                    | Biome lint, then `scripts/check-strings.mjs`        |
| `format` / `format:check` | Write or check Biome and Prettier formatting        |
| `test`                    | Run the Vitest suites                               |
| `test:scripts`            | Run the tests for `scripts/`                        |
| `test:coverage`           | Run all suites with coverage and enforce the gate   |
| `check-deps`              | Enforce the ring boundaries with dependency-cruiser |
| `example:verify`          | Build, then run the getting-started demo            |
| `stress`                  | Build, then run the concurrency demo                |
| `clean`                   | Remove build output                                 |
| `verify`                  | The local subset of CI, described below             |

`verify` runs `typecheck`, `lint` (Biome plus `scripts/check-strings.mjs`), `format:check`,
`test`, `test:scripts` and `check-deps`. Green locally means the static gates will be green in CI.

CI runs more on top of that, and those can still fail a PR that passes `verify`:

| CI job              | What it adds                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------ |
| `test`              | the same suite across Node 22 and 24, on Linux and macOS, and on 22.14, the floor          |
| `e2e`               | `example:verify`, `pnpm run stress`, and the coverage gate in `scripts/check-coverage.mjs` |
| `dependency-review` | blocks new dependencies with high-severity advisories                                      |
| `codeql`            | static security analysis                                                                   |

Run `pnpm run stress` and `pnpm run test:coverage` locally before a PR that touches the vault, the
SQLite schema, or a transport.

### Native dependencies

`better-sqlite3` and `sqlite-vec` are native modules that ship prebuilt binaries for common macOS,
Linux and Windows targets. If one fails to load, check `node -v` (22.14 or newer) before filing an
issue. Windows CI runs but does not block.

## Submitting changes

1. Fork and branch from `main`. Branch names are free-form.
2. Make the change with tests alongside it.
3. `pnpm run verify` must pass.
4. Open a PR and fill in the template. CI must be green before review.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/):
`type(scope): imperative summary`, about 72 characters or fewer, where `type` is one of `feat`, `fix`, `docs`,
`chore`, `refactor`, `test`, `ci` or `perf`. Add user-visible changes to the `Unreleased` section of
[CHANGELOG.md](CHANGELOG.md).

### Dependency overrides

The root `package.json` pins `tinypool@<2.1.2` to `^2.1.2` under `pnpm.overrides`. It is a dev-only
transitive dependency of Vitest, and older releases carry a high-severity advisory. Remove the
override once the Vitest version in use depends on a patched `tinypool`. The `ws` override works the
same way.

## Layout

| Path                                                      | Role                                 |
| --------------------------------------------------------- | ------------------------------------ |
| `apps/cli`, `apps/mcp`, `apps/api`, `apps/tui`, `apps/ws` | Transports only, no business logic   |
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
9. Plugin `tier: worker` is reserved and rejected by the loader until a worker runtime ships (ADR-005); use `tier: in-process`. See [docs/plugins.md](docs/plugins.md).

## Config footguns

- URL intake / Docker require `policyLevel: research|public`.
- LlmCompiler requires `llm.enabled: true`, `llm.budgetUsd > 0`, a `policyLevel` other than `offline`, and an API key (not needed for `ollama`).
- When `budgetUsd > 0`, set `llm.fallbackCostPerMillionUsd` (unknown models never charge $0).
- `search.enableVector: true` enables hybrid FTS5 + sqlite-vec via `embeddingProvider: hash|openai`. Rebuild after provider/dim change. FTS + vector upsert in one transaction when vector is on.
- MCP/API/WS are fail-closed without a config file; CLI/TUI may use `createDefaultConfig`.
- Non-loopback API bind requires `ALEX_ALLOW_REMOTE=1` and `ALEX_API_TOKEN`.
- `search.embeddingProvider: openai` requires `OPENAI_API_KEY` independently of `llm.enabled`.

See [`examples/config/alexandria.example.yaml`](examples/config/alexandria.example.yaml), [`docs/`](docs/README.md), and
[`docs/adr/`](docs/adr/README.md). Participation is covered by the
[Code of Conduct](CODE_OF_CONDUCT.md).
