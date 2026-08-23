# Alexandria

[![CI](https://github.com/SkinnnyJay/alexandria/actions/workflows/ci.yml/badge.svg)](https://github.com/SkinnnyJay/alexandria/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen.svg)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue.svg)](tsconfig.base.json)

Git-backed knowledge OS for AI agents.

Markdown in Git is canonical. SQLite is a rebuildable read model. CLI, MCP, HTTP API, TUI, and
WebSocket are thin transports over one set of use cases.

## Why

Most "give your agent a knowledge base" setups are a folder of Markdown plus a search index, and they
break in the same three ways: the agent writes silently, nothing records why, and the index becomes
the source of truth. Alexandria takes the opposite position.

- **Every mutation is a Git commit.** Provenance, diff, and rollback are `git log` and `git revert`,
  not a feature someone has to build. Delete the SQLite file and `index:rebuild` rebuilds the page
  index from Git. (The approval history — patches, decisions, sessions — lives only in SQLite and
  does not come back; see [ADR-0001](docs/adr/0001-git-backed-markdown-as-the-canonical-source-of-truth.md).)
- **Agents propose; they don't write.** Intake produces a _patch_, and a patch becomes a commit only
  after approval — human by default, or policy-gated via `approvalMode`. There is no path where an
  agent silently edits the vault.
- **Offline by default.** `policyLevel: local` — the default — blocks all network access and Docker.
  Compilation, search, and the whole intake→approve→commit loop work with zero API keys and zero
  spend. An LLM still runs at `local` if you explicitly set `llm.enabled: true` with a budget; the
  policy matrix below is the exact rule.
- **One use-case layer, five transports.** The CLI, MCP server, HTTP API, TUI, and WebSocket server
  all call the same functions. A capability cannot exist in one and silently differ in another.
- **Budget is a hard gate, not a dashboard.** `llm.budgetUsd` is enforced at the LLM boundary; exceed
  it and compilation degrades to the deterministic offline path instead of billing you.

If you want a knowledge store your agent can _read_ freely and _change_ only through a reviewable,
revertible, auditable path — that's the whole idea.

## Status

**Usable locally** for vault init → file intake → patch approve/commit → FTS search → librarian dry-run.

| Works                         | Notes                                                     |
| ----------------------------- | --------------------------------------------------------- |
| Git vault + frontmatter pages | SQLite read model                                         |
| File / URL intake             | URL gated by `policyLevel`                                |
| OfflineCompiler / LlmCompiler | Budget + `fallbackCostPerMillionUsd`                      |
| Hybrid search                 | `enableVector` + `embeddingProvider: hash\|openai`        |
| Sessions + decisions          | SQLite audit trail                                        |
| Plugins (in-process)          | `getSourceAdapter` / `getWorkflows`; worker tier rejected |
| ClaimStore sync               | Librarian pass                                            |
| HTTP API + TUI + WS           | API: loopback or `ALEX_ALLOW_REMOTE` + token              |

Not yet: published npm packages, plugin sandboxing, write operations from TUI/WS. See
[ROADMAP.md](ROADMAP.md).

## Quick start

Every command below is copy-pasteable from a fresh clone.

```bash
pnpm install
pnpm run build
```

Run the whole loop against a throwaway vault — this is the fastest way to see it work:

```bash
pnpm run example:verify
```

Or drive it yourself. `--vault` points every command at the same vault, so no config file is needed:

```bash
export VAULT=/tmp/alexandria-demo

# 1. Create the Git vault
node apps/cli/dist/index.js vault:init "$VAULT"

# 2. Ingest a source file — this stages a patch, it does not commit
node apps/cli/dist/index.js --vault "$VAULT" intake examples/getting-started/source.txt --trust standard

# 3. See what is waiting for review, read the diff, then approve it
node apps/cli/dist/index.js --vault "$VAULT" patch:list
node apps/cli/dist/index.js --vault "$VAULT" patch:show <kp_id>
node apps/cli/dist/index.js --vault "$VAULT" patch:approve <kp_id>

# 4. It is now a Git commit and it is searchable
git -C "$VAULT" log --oneline
node apps/cli/dist/index.js --vault "$VAULT" search "Git-backed knowledge"

# 5. Maintenance pass, without applying anything
node apps/cli/dist/index.js --vault "$VAULT" librarian:run --dry-run
```

### CLI reference

Every command takes the global `--vault <path>` and `--log-level <level>`.

| Command                    | What it does                                                                      |
| -------------------------- | --------------------------------------------------------------------------------- |
| `vault:init <path>`        | Create a Git vault with the Alexandria layout                                     |
| `intake <uri>`             | Ingest a file or URL; stages a patch (`--trust`, `--title`)                       |
| `sources`                  | List what has been ingested (`--limit`)                                           |
| `patch:list`               | Patches in a lifecycle state (`--state staged\|approved\|committed\|rejected`)    |
| `patch:show <id>`          | Live diff against the vault's current bytes; `--content` prints the proposed file |
| `patch:approve <id>`       | Approve and commit (`--reason`)                                                   |
| `patch:commit <id>`        | Commit a patch already approved without committing                                |
| `patch:reject <id>`        | Reject with a reason                                                              |
| `patch:history <id>`       | Decisions recorded against a patch                                                |
| `page:archive <vaultPath>` | Stage a delete patch that retires a page (`--reason`)                             |
| `search <query>`           | Hybrid search (`--top-k`, `--tag`, `--kind`, `--context`)                         |
| `answer <question>`        | Retrieval-augmented answer (`--verify` reports unsupported claims)                |
| `claims <pageId>`          | Claims the librarian extracted for a page                                         |
| `session <sessionId>`      | One session, its event log, and its LLM spend                                     |
| `librarian:run`            | Maintenance pass (`--dry-run`, `--max-candidates`)                                |
| `research:run <image>`     | Docker experiment (`--name`, `--env`, `--volume`, `--timeout`)                    |
| `index:rebuild`            | Rebuild the search index from Git                                                 |
| `eval`                     | Retrieval eval suite; exits non-zero when a CI gate fails                         |

`patch:show` writes the diff to stdout and everything else to stderr, so
`patch:show <id> > review.diff` gives you a file you can read or apply. The diff is computed
against the file as it stands _now_, so it shows exactly what approving would change — including
any reformatting Alexandria applies on the way.

A patch replaces a whole file, so approving one that was staged before someone else edited the
same page would revert that edit. Alexandria refuses instead, with `PATCH_CONFLICT`; re-run the
producer to stage a fresh patch against the current page.

For a persistent setup, copy the config instead of passing `--vault` every time:

```bash
cp alexandria.example.yaml alexandria.yaml   # then edit vault.path
```

See [examples/getting-started](examples/getting-started/README.md).

## Architecture

Transports are thin. Everything flows inward to use cases, which talk to ports, which adapters
implement. Ring boundaries are enforced in CI by `pnpm run check-deps`.

```mermaid
flowchart TD
    subgraph T["Transports — no business logic"]
        CLI[apps/cli]
        MCP[apps/mcp]
        API[apps/api]
        TUI[apps/tui]
        WS[apps/ws]
    end
    RT["packages/runtime<br/>composition root"]
    UC["packages/application<br/>use cases + ports"]
    R0["Ring 0 — domain · contracts · errors"]
    subgraph SVC["Ring 2 — domain services"]
        V[vault] --- I[intake] --- C[compiler] --- L[librarian] --- RET[retrieval]
    end
    subgraph AD["Ring 3 — adapters"]
        G[(git)] --- S[(sqlite)] --- LL[(llm)] --- F[(fetch)] --- D[(docker)]
    end
    CLI & MCP & API & TUI & WS --> RT
    RT --> UC
    UC --> R0
    UC -. ports .-> AD
    SVC --> R0
    RT --> SVC
    RT --> AD
```

Git is the source of truth; SQLite is derived and can be rebuilt with `index:rebuild`.

## Transports

### MCP

```json
{
  "mcpServers": {
    "alexandria": {
      "command": "node",
      "args": ["apps/mcp/dist/index.js"],
      "cwd": "/absolute/path/to/alexandria"
    }
  }
}
```

Tools — all namespaced under `alexandria/`:

| Tool                       | Purpose                                                                             |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `alexandria/search`        | Hybrid search; `assembleContext: true` returns assembled context instead of hits    |
| `alexandria/answer`        | Retrieval-augmented answer with citations                                           |
| `alexandria/intake`        | Ingest a file or URL; stages a patch                                                |
| `alexandria/review-status` | List patches awaiting review                                                        |
| `alexandria/patch:show`    | A patch's unified diff before approving it                                          |
| `alexandria/patch:approve` | Approve a patch (and commit unless `autoCommit: false`)                             |
| `alexandria/patch:reject`  | Reject a patch with a reason                                                        |
| `alexandria/audit`         | Read the audit trail: session + events (`sessionId`) or patch decisions (`patchId`) |
| `alexandria/librarian`     | Run a maintenance pass; supports `dryRun`                                           |
| `alexandria/research`      | Run a Docker experiment (requires `policyLevel: research\|public`)                  |

### HTTP API

```bash
# Default: 127.0.0.1:8787 (override with HOST / PORT / ALEX_VAULT)
node apps/api/dist/index.js
# or: pnpm --filter @alexandria/app-api start
```

`GET /health` · `POST /intake` · `GET /search?q=&tag=&kind=&topK=` · `POST /answer` ·
`GET /patches?state=` · `GET /patches/:id` · `POST /patches/:id/approve|reject` ·
`POST /librarian/run`

Binds loopback only. A non-loopback `HOST` requires both `ALEX_ALLOW_REMOTE=1` and `ALEX_API_TOKEN`,
and every route except `GET /health` then needs `Authorization: Bearer $ALEX_API_TOKEN`. There is no
CORS layer — this is deliberate; put it behind a reverse proxy if you need browser access.

### WebSocket

Read-oriented by design (ADR-010): search and answer only.

```bash
# The API and WS share the PORT env var, so give WS its own when running both
PORT=8788 node apps/ws/dist/index.js
```

Protocol is one JSON object per message:

```jsonc
// → request
{ "op": "search", "query": "git-backed knowledge", "topK": 5 }
{ "op": "answer", "question": "How are patches approved?" }

// ← response
{ "ok": true, "result": { "hits": [] } }
{ "ok": false, "error": "…" }
```

Same auth rule as the HTTP API: non-loopback binds require `ALEX_ALLOW_REMOTE=1` +
`ALEX_API_TOKEN`, supplied as an `Authorization: Bearer …` header on the handshake. Messages above
`MAX_WS_PAYLOAD_BYTES` (64 KiB) are rejected by the server.

### TUI

```bash
node apps/tui/dist/index.js
# or: pnpm --filter @alexandria/app-tui start
```

Enter runs search; `a` answers the current query; Esc returns to edit; `q` quits.

### LLM (optional)

```bash
export ANTHROPIC_API_KEY=...   # or OPENAI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY
# alexandria.yaml: llm.enabled: true, llm.budgetUsd: > 0
```

Providers: `anthropic` | `openai` | `google` | `ollama`. Optional `llm.baseUrl` (Ollama defaults to
`http://localhost:11434/v1`). With `llm.enabled: false` — the default — everything still works
through the deterministic `OfflineCompiler`.

## Policy matrix

| Level                 | Network | LLM        | Docker             |
| --------------------- | ------- | ---------- | ------------------ |
| `offline`             | no      | no         | no                 |
| `local` (default)     | no      | if enabled | no                 |
| `research` / `public` | yes     | if enabled | allowlisted images |

## Layout

```
apps/cli              Commander transport
apps/mcp              MCP stdio transport
apps/api              Hono HTTP transport
apps/tui              Ink TUI (search/answer)
apps/ws               WebSocket (search/answer)
packages/runtime      Composition root (createContainer)
packages/application  Ports + use cases
packages/domain|contracts|errors|config
packages/*            Domain services + adapters
docs/adr/             Architecture decision records
docs/cutover.md       Migration from predecessor vaults
examples/             Runnable demos, including the stress suite
```

## Develop

```bash
pnpm run verify   # typecheck + lint + format + test + dependency boundaries
```

`verify` is the local subset of CI. CI additionally runs the coverage gate, the end-to-end example,
the stress demo, and a Node 22/24 × Linux/macOS matrix. Individual gates:

```bash
pnpm run typecheck
pnpm run lint
pnpm run format:check
pnpm test
pnpm run check-deps    # dependency-cruiser ring boundaries
pnpm run stress        # end-to-end load + concurrency demo
```

Node ≥ 22.6, pnpm 10. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Docs

- [CONTRIBUTING](CONTRIBUTING.md) — setup, rules, config footguns
- [SECURITY](SECURITY.md) — reporting a vulnerability
- [ROADMAP](ROADMAP.md)
- [ADRs](docs/adr/) — architecture decisions
- [Cutover](docs/cutover.md) — migrating a predecessor vault
- [CLAUDE.md](CLAUDE.md) — working agreements for AI agents in this repo

## License

[MIT](LICENSE)
