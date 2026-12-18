# Transports

Run `pnpm run build` first. The MCP, HTTP and WebSocket servers refuse to start without a config
file in their working directory; see [CLI reference](cli.md#config-file). Start the commands below
from the directory that holds it. That file is trusted: whoever can write it sets `policyLevel`,
`approvalMode` and `pluginsDir`, so start the servers only from a directory you control.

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

| Tool                       | Purpose                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `alexandria/search`        | Search; `assembleContext: true` returns assembled context instead of hits                                   |
| `alexandria/answer`        | Retrieval-augmented answer with citations                                                                   |
| `alexandria/intake`        | Ingest a file or URL; stages a patch                                                                        |
| `alexandria/review-status` | List patches awaiting review                                                                                |
| `alexandria/patch:show`    | A patch's unified diff before approving it                                                                  |
| `alexandria/patch:approve` | Approve a patch (and commit unless `autoCommit: false`); refused when `approvalMode` is `human` (see below) |
| `alexandria/patch:reject`  | Reject a patch with a reason                                                                                |
| `alexandria/audit`         | Read the audit trail: session + events (`sessionId`) or patch decisions (`patchId`)                         |
| `alexandria/librarian`     | Run a maintenance pass; supports `dryRun`                                                                   |
| `alexandria/research`      | Run a Docker experiment (requires `policyLevel: research\|public`)                                          |

An MCP client is an agent, so with `approvalMode: human` it cannot approve patches; the error only says a
person must approve outside MCP, so an agent is not handed the way around it. A person approves with `alex patch:approve <id>` or
`POST /patches/<id>/approve` on the HTTP API (see [API token](#api-token)). Setting `approvalMode` to
`auto-approve-librarian` or `auto-approve-all` lets MCP approve.

With `approvalMode: human`, `POST /patches/<id>/approve` and `/reject` also need `ALEX_API_TOKEN`; without one the API answers 403 and the CLI (`alex patch:approve`) is the way to approve.

The HTTP API and CLI record `actor=human` for approvals. That is not proof a person acted: anything
that holds the API token or can run `alex` (including a shell-capable agent) can approve. Keep the
token and the shell away from agents you do not trust to approve.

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
limited to 30 requests per minute. Request bodies are limited to 1 MiB (413 beyond that), and a client
that fails authentication 10 times in a minute gets 429 until the window passes.

Binds loopback by default. A non-loopback `HOST` requires both `ALEX_ALLOW_REMOTE=1` and `ALEX_API_TOKEN`,
with a token of at least 32 characters (the server refuses to start otherwise), and every route except `GET /health` then needs `Authorization: Bearer $ALEX_API_TOKEN`. There is no
CORS layer; this is deliberate. See [API token](#api-token) for the browser rules.

### API token

One token, `ALEX_API_TOKEN`, guards both the HTTP API and the WebSocket server.

1. Choose it: `export ALEX_API_TOKEN=$(openssl rand -hex 32)`. The server reads it from its own
   environment at start; there is no config-file field and nothing to fetch later, so keep the value.
2. Send it as `Authorization: Bearer <token>` on every HTTP request (except `GET /health`) and on the
   WebSocket handshake. For example `curl -H "Authorization: Bearer $ALEX_API_TOKEN" 127.0.0.1:8787/patches`.
3. Without a token, only local clients work. A request with an `Origin` header (any browser page) or a
   non-loopback `Host`, or `Sec-Fetch-Site: cross-site`, is refused with 403, so a web page cannot drive a local server. Local tools such
   as curl, the CLI and MCP send neither and are unaffected.
4. Browser pages: setting the token is not enough, because there is no CORS layer and a browser
   WebSocket cannot set the `Authorization` header. Put a same-origin reverse proxy in front that adds
   the header, and keep the token out of page source.
5. The TUI and CLI open the vault directly through the container, not over HTTP, so they need no token.

A 401 means a token is configured but the header is missing or wrong. A 403 means no token is
configured and the request looked like it came from a browser or another host; the error message names
the fix.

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

With `budgetUsd` set, paid calls (completions and priced embeddings) run one at a time. A call's cost is
only known after it returns, so running them in parallel would let each one pass the budget check and
overspend; reserving an estimate up front cannot keep the cap hard because the real price is not known
beforehand. The cap is checked before each call, so the last call can still end slightly above it. Without
`budgetUsd`, calls run in parallel.

`ollama` needs no key; `llm.baseUrl` defaults to `http://localhost:11434/v1`. The LLM is not used at
`policyLevel: offline`. With `llm.enabled: false`, the default, the deterministic `OfflineCompiler`
is used and answers are built without a model.
