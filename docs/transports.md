# Transports

The MCP, HTTP and WebSocket servers need a config file; see [CLI reference](cli.md#config-file).
Run `pnpm run build` first.

## MCP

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

## HTTP API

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

## WebSocket

Read-oriented by design ([ADR-010](adr/0010-transport-layer-isolation.md)): search and answer only.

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

## TUI

```bash
node apps/tui/dist/index.js
# or: pnpm --filter @alexandria/app-tui start
```

Enter runs search; `a` answers the current query; Esc returns to edit; `q` quits.

## LLM (optional)

```bash
export ANTHROPIC_API_KEY=...   # or OPENAI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY
# alexandria.yaml: llm.enabled: true, llm.budgetUsd: > 0
```

Providers: `anthropic` | `openai` | `google` | `ollama`. Optional `llm.baseUrl` (Ollama defaults to
`http://localhost:11434/v1`). With `llm.enabled: false` — the default — everything still works
through the deterministic `OfflineCompiler`.
