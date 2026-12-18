# Transports

Run `pnpm run build` first. The MCP, HTTP and WebSocket servers refuse to start without a config
file in their working directory; see [CLI reference](cli.md#config-file). Start the commands below
from the directory that holds it.

## MCP

```json
{
  "mcpServers": {
    "alexandria": {
      "command": "node",
      "args": ["/absolute/path/to/alexandria/apps/mcp/dist/index.js"],
      "cwd": "/directory/with/alexandria.yaml"
    }
  }
}
```

### Use with Claude Code and Codex

Both clients launch the server over stdio. The server reads `alexandria.yaml` from its working
directory, so set that directory explicitly.

Claude Code: put the JSON block above in `.mcp.json` (project) or your user config. `cwd` is the
directory holding `alexandria.yaml`.

Codex: register the command, then add the working directory, which `codex mcp add` has no flag for.

```bash
codex mcp add alexandria -- node /absolute/path/to/alexandria/apps/mcp/dist/index.js
```

```toml
# ~/.codex/config.toml, appended to the [mcp_servers.alexandria] table the command created
cwd = "/directory/with/alexandria.yaml"
```

`codex mcp list` should then show `alexandria` as enabled with that `Cwd`.

Tools — all namespaced under `alexandria/`:

| Tool                       | Purpose                                                                                         |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `alexandria/search`        | Search; `assembleContext: true` returns assembled context instead of hits                       |
| `alexandria/answer`        | Retrieval-augmented answer with citations                                                       |
| `alexandria/intake`        | Ingest a file or URL; stages a patch                                                            |
| `alexandria/review-status` | List patches awaiting review                                                                    |
| `alexandria/patch:show`    | A patch's unified diff before approving it                                                      |
| `alexandria/patch:approve` | Approve a patch (and commit unless `autoCommit: false`); refused when `approvalMode` is `human` |
| `alexandria/patch:reject`  | Reject a patch with a reason                                                                    |
| `alexandria/audit`         | Read the audit trail: session + events (`sessionId`) or patch decisions (`patchId`)             |
| `alexandria/librarian`     | Run a maintenance pass; supports `dryRun`                                                       |
| `alexandria/research`      | Run a Docker experiment (requires `policyLevel: research\|public`)                              |

## HTTP API

```bash
# Default: 127.0.0.1:8787 (override with HOST / PORT / ALEX_VAULT)
node /absolute/path/to/alexandria/apps/api/dist/index.js
```

`GET /health` · `POST /intake` · `GET /search?q=&tag=&kind=&topK=` · `POST /answer` ·
`GET /patches?state=` · `GET /patches/:id` · `POST /patches/:id/approve|reject` ·
`POST /librarian/run`

| Route                      | JSON body                                                 |
| -------------------------- | --------------------------------------------------------- |
| `POST /intake`             | `{ "uri": "...", "trust"?: "standard", "title"?: "..." }` |
| `POST /answer`             | `{ "question": "..." }`                                   |
| `POST /patches/:id/reject` | `{ "reason"?: "..." }`                                    |
| `POST /librarian/run`      | `{ "dryRun"?: true, "maxCandidates"?: 10 }`               |

`tag` and `kind` may be repeated. Errors are `{ "error": { "code", "message" } }`. `POST /intake` is
limited to 30 requests per minute.

Binds loopback by default. A non-loopback `HOST` requires both `ALEX_ALLOW_REMOTE=1` and `ALEX_API_TOKEN`,
and every route except `GET /health` then needs `Authorization: Bearer $ALEX_API_TOKEN`. There is no
CORS layer — this is deliberate; put it behind a reverse proxy if you need browser access.
Without a token, requests that carry an `Origin` header or a non-loopback `Host` are refused with 403, so a
web page cannot drive a local server.

## WebSocket

Read-oriented by design ([ADR-010](adr/0010-transport-layer-isolation.md)): search and answer only.

```bash
# The API and WS share the PORT env var, so give WS its own when running both
PORT=8788 node /absolute/path/to/alexandria/apps/ws/dist/index.js
```

Protocol is one JSON object per message:

```jsonc
// → request
{ "op": "search", "query": "git-backed knowledge", "topK": 5 }
{ "op": "answer", "question": "How are patches approved?" }

// ← response
{ "ok": true, "result": { "hits": [] } }
{ "ok": false, "error": "…", "code": "…" } // no code for protocol errors
```

Same auth rule as the HTTP API: non-loopback binds require `ALEX_ALLOW_REMOTE=1` +
`ALEX_API_TOKEN`, supplied as an `Authorization: Bearer …` header on the handshake. Without a token, handshakes with an
`Origin` header or a non-loopback `Host` are refused. Messages above
`MAX_WS_PAYLOAD_BYTES` (64 KiB) are rejected by the server.

## TUI

```bash
node /absolute/path/to/alexandria/apps/tui/dist/index.js
```

Enter runs search; `a` answers the current query; Esc returns to edit; `q` quits from the results.
`ALEX_VAULT` overrides the vault path.

## LLM (optional)

```bash
export ANTHROPIC_API_KEY=...   # or OPENAI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY
```

```yaml
# alexandria.yaml
llm:
  provider: anthropic # anthropic | openai | google | ollama
  model: claude-sonnet-4-5
  enabled: true
  budgetUsd: 1
  fallbackCostPerMillionUsd: 5 # required when budgetUsd > 0
```

`ollama` needs no key; `llm.baseUrl` defaults to `http://localhost:11434/v1`. The LLM is not used at
`policyLevel: offline`. With `llm.enabled: false`, the default, the deterministic `OfflineCompiler`
is used and answers are built without a model.
