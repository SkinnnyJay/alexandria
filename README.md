# Alexandria

Git-backed knowledge OS for AI agents.

Markdown in Git is canonical. SQLite is the read model. CLI, MCP, HTTP API, TUI, and WebSocket are transports over the same use cases.

## Status

**Usable locally** for vault init → file intake → patch approve/commit → FTS search → librarian dry-run.

| Works | Notes |
|---|---|
| Git vault + frontmatter pages | SQLite read model |
| File / URL intake | URL gated by `policyLevel` |
| OfflineCompiler / LlmCompiler | Budget + `fallbackCostPerMillionUsd` |
| Hybrid search | `enableVector` + `embeddingProvider: hash\|openai` |
| Sessions + decisions | SQLite audit trail |
| Plugins (in-process) | `getSourceAdapter` / `getWorkflows`; worker tier rejected |
| ClaimStore sync | Librarian pass |
| HTTP API + TUI + WS | API: loopback or `ALEX_ALLOW_REMOTE` + token |
## Quick start

```bash
pnpm install
pnpm run build

# From repo root after build:
node apps/cli/dist/index.js vault:init ./vault

# Config: copy alexandria.example.yaml → alexandria.yaml and edit
cp alexandria.example.yaml alexandria.yaml
```

```bash
# File intake (works at policyLevel=local)
node apps/cli/dist/index.js intake ./notes.txt --trust standard

# URL intake requires policyLevel: research|public
node apps/cli/dist/index.js search "your query"
node apps/cli/dist/index.js patch:list
node apps/cli/dist/index.js patch:approve kp_<id>
node apps/cli/dist/index.js librarian:run --dry-run
node apps/cli/dist/index.js index:rebuild
```

### LLM

```bash
export ANTHROPIC_API_KEY=...   # or OPENAI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY
# alexandria.yaml: llm.enabled: true, llm.budgetUsd: > 0
```

Providers: `anthropic` | `openai` | `google` | `ollama`. Optional `llm.baseUrl` (Ollama defaults to `http://localhost:11434/v1`).

### MCP

```json
{
  "mcpServers": {
    "alexandria": {
      "command": "node",
      "args": ["apps/mcp/dist/index.js"],
      "cwd": "/absolute/path/to/Alexandria"
    }
  }
}
```

Tools: `search`, `intake`, `answer`, `librarian`, `patch:approve`, `research`.

### HTTP API

```bash
# Default: 127.0.0.1:8787 (override with HOST / PORT / ALEX_VAULT)
node apps/api/dist/index.js
# or: pnpm --filter @alexandria/app-api start
```

Endpoints: `GET /health`, `POST /intake`, `GET /search?q=`, `POST /answer`, `POST /patches/:id/approve|reject`, `POST /librarian/run`.

### TUI

```bash
node apps/tui/dist/index.js
# or: pnpm --filter @alexandria/app-tui start
```

Enter runs search; `a` answers the current query; Esc returns to edit; `q` quits.

## Layout

```
apps/cli          Commander transport
apps/mcp          MCP stdio transport
apps/api          Hono HTTP transport
apps/tui          Ink TUI (search/answer)
apps/ws           WebSocket (search/answer)
packages/runtime  Composition root (createContainer)
packages/application  Ports + use cases
packages/domain|contracts|errors|config
packages/*        Domain services + adapters
docs/adrs.md      Architecture decisions
docs/cutover.md   Migration from predecessor vaults
```

Transport → application use cases → ports → adapters. No business logic in apps/*. TUI/WS are read-oriented (ADR-010).

## Policy matrix

| Level | Network | LLM | Docker |
|---|---|---|---|
| `offline` | no | no | no |
| `local` (default) | no | if enabled | no |
| `research` / `public` | yes | if enabled | allowlisted images |

## Develop

```bash
pnpm test
pnpm run typecheck
pnpm run check-deps   # dependency-cruiser boundaries
pnpm run lint
```

Node ≥ 22, pnpm 10. CI: `.github/workflows/ci.yml`.

## Next (ordered)

1. Persist source revisions so content-hash dedup works across restarts.
2. Incremental indexing; honor `tags` in FTS filters.
3. Optional hierarchical spend ledger (ADR-011 notes dual ledgers are intentional today).
4. Expand TUI/WS beyond search/answer only if product needs write ops (ADR-010).
5. Richer generative answer UX when LLM enabled.
6. Per-plugin capability grants when worker tier ships (ADR-005).

## Docs

- [CONTRIBUTING](CONTRIBUTING.md)
- [ADRs](docs/adrs.md)
- [Cutover](docs/cutover.md)
- [CLAUDE.md](CLAUDE.md) — agent working agreements for this repo
