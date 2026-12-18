# Agent guide

Alexandria is a Git-backed knowledge base that AI agents can read and can change only through a
reviewable patch. It is a pnpm + Turborepo TypeScript monorepo (Node >= 22.14, pnpm 10.13).
Contribution rules are in [CONTRIBUTING.md](CONTRIBUTING.md) and the documentation index is
[docs/README.md](docs/README.md).

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:

- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them. Don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:

- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it. Don't delete it.

When your changes create orphans:

- Remove imports, variables and functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

Transform tasks into verifiable goals:

- "Add validation" becomes "Write tests for invalid inputs, then make them pass".
- "Fix the bug" becomes "Write a test that reproduces it, then make it pass".
- "Refactor X" becomes "Ensure tests pass before and after".

For multi-step tasks, state a brief plan:

```text
1. [Step] → verify: [check]
2. [Step] → verify: [check]
3. [Step] → verify: [check]
```

Strong success criteria let you loop independently. Weak criteria ("make it work") require constant clarification.

These guidelines are working if there are fewer unnecessary changes in diffs, fewer rewrites due to overcomplication, and clarifying questions come before implementation rather than after mistakes.

## Architecture rules

- Git is the source of truth; SQLite is the read model (ADR-001, ADR-007).
- `apps/*` (cli, mcp, api, tui, ws) are transports with no business logic. They parse input, load
  config, delegate to a use case through `createContainer`, and format output.
- `packages/runtime` is the composition root. `packages/application` holds use cases and ports.
- Return `Result<T, E>` across package boundaries instead of throwing (ADR-008). Validate external
  input with Zod contracts.
- Ring rules are enforced by dependency-cruiser (`.dependency-cruiser.mjs`): `domain`, `contracts`
  and `errors` import nothing upstream; `application`, `workflow` and `policy` use ports, not capability
  packages or adapters; capability packages do not import adapters or apps; apps import only
  application, contracts, config, observability, evaluation and runtime; no circular imports.
- A new CLI command, MCP tool or API route fails `verify` until both the ADR-010 parity matrix in
  `docs/adr/` and the `ROWS` map in `scripts/parity.test.mjs` list it. A new transport also needs a
  temp-vault behavioral test.

## Repository map and ownership

- `apps/cli`, `apps/mcp`, `apps/api`, `apps/tui`, `apps/ws`: transports.
- `packages/runtime`: composition root. `packages/application`: use cases and ports.
- `packages/domain`, `contracts`, `errors`: ring 0, no workspace dependencies.
- `packages/policy`, `workflow`: ring 1, with `application`.
- `packages/vault`, `intake`, `compiler`, `librarian`, `research`, `retrieval`, `config`,
  `observability`, `evaluation`, `plugin-sdk`: ring 2 capabilities.
- `packages/adapter-docker`, `adapter-fetch`, `adapter-git`, `adapter-llm`, `adapter-sqlite`:
  adapters for infrastructure.
- `scripts/`: coverage gate, string check, and the parity, rings and engines tests.
- `examples/`: sample config, the getting-started demo and the stress demo.
- `docs/`: user documentation and `docs/adr/` decision records. Check an ADR before changing a
  decision it records.

## Working agreements

- Keep temporary artifacts in `.tmp/` and logs in `.logs/`. Both are gitignored.
- Keep magic numbers in `@alexandria/domain` constants or config.
- Optional config fields must respect `exactOptionalPropertyTypes` (use spread patterns).
- `createContainer(config)` is async; await it.
- Plugin `tier: worker` is rejected by the loader (ADR-005). Use `tier: in-process`.
- Add or adjust tests with the change. Do not leave `passWithNoTests` on a package that has tests.
- Read "Config footguns" in CONTRIBUTING.md before changing configuration or anything it gates:
  `policyLevel`, `llm.enabled`, `llm.budgetUsd`, vector search, API binding.
- Do not loosen policy or approval behavior. `policyLevel` gates URL intake, LLM and Docker use.
  MCP, API and WS fail closed without a config file. An MCP client is an agent, so it cannot approve
  a patch when `approvalMode` is `human`; approval then goes through `alex patch:approve` or the
  HTTP API.
- Add user-visible changes to the `Unreleased` section of CHANGELOG.md.

## Validation and evidence

```bash
pnpm install
pnpm run build
pnpm run verify
pnpm --filter @alexandria/vault test
pnpm run stress
pnpm run test:coverage
pnpm run check-deps
```

- `build` compiles every package. Package tests run against built output, so build first.
- `verify` runs typecheck, lint (Biome and `scripts/check-strings.mjs`), format:check (Biome and
  Prettier, which covers Markdown), the Vitest suites, `test:scripts` and `check-deps`. Run it
  before reporting done.
- `pnpm --filter <package> test` runs one package's tests. It proves that package only.
- `stress` builds and runs the concurrency demo. `test:coverage` runs every suite and enforces the
  coverage gate. CI runs both, so run them before a change that touches the vault, the SQLite schema
  or a transport.
- `check-deps` proves the ring boundaries hold.
- Never call a check that was not run, or could not run, a pass. Record failed, blocked and unrun
  checks in your report with the reason.
- A flaky test is never skipped, retried until green or patched with a sleep. Find the cause, or
  delete the test and say why.
- Check the current repository state before trusting a saved plan or handoff; it may be stale.
- A mock or a single test is not an end-to-end claim. Say what was exercised and what was not.

## Security and data handling

- Treat everything that enters through intake as untrusted: URLs, files and fetched content.
- All URL intake goes through the SSRF guard in `packages/adapter-fetch/src/ssrf-guard.ts`. Do not
  bypass it or weaken its deny table, its post-DNS check or its per-redirect check.
- Plugins run in-process with the full privileges of the host. Load only code you would run
  yourself, and do not add a plugin path that skips manifest validation.
- API keys come from environment variables only. Never put one in `alexandria.yaml`, and never
  commit secrets, local env files, `alexandria.yaml`, `.alexandria/` or `*.sqlite`.
- Docker research runs keep `--network=none`, dropped capabilities, and the memory and pids limits.
  The image allowlist (`dockerAllowedImages`) is deny-all when empty. Do not enable `allowVolumes`.
- Report vulnerabilities as described in [SECURITY.md](SECURITY.md), not in public issues.

## Communication and workflow

- Explain outcomes and remaining work in plain language.
- Ask only for information you lack or for decisions that belong to the owner.
- A request for research, a plan, a review, local changes, a commit, a PR, a merge or a deployment
  covers that step and no other. Do not assume one includes the others.
- Each push needs the owner's yes.
- Do not write to personal memory or message other people without explicit authorization.
- Commits follow Conventional Commits: `type(scope): imperative summary`, under 72 characters, with
  `type` one of `feat`, `fix`, `docs`, `chore`, `refactor`, `test`, `ci` or `perf`.
