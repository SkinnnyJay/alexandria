# Architecture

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

Git is the source of truth for knowledge. If the SQLite file is lost, `index:rebuild` rebuilds the
page and search indexes from the vault. The operational history (sessions, patches, decisions and
source revisions) lives only in SQLite and does not come back, so back up `.alexandria/db.sqlite` if
you need it. See [ADR-0001](adr/0001-git-backed-markdown-as-the-canonical-source-of-truth.md).

## Policy matrix

`policyLevel` in the config gates URL intake, LLM and Docker use.

| Level                 | URL intake | LLM        | Docker             |
| --------------------- | ---------- | ---------- | ------------------ |
| `offline`             | no         | no         | no                 |
| `local` (default)     | no         | if enabled | no                 |
| `research` / `public` | yes        | if enabled | allowlisted images |

The level does not gate embeddings: with `search.enableVector: true` and
`search.embeddingProvider: openai`, text is sent to OpenAI at any level.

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
docs/                 CLI, transports, plugins, decision records (adr/)
examples/             Runnable demos, including the stress suite
```

Decision records are in [adr/](adr/README.md).
