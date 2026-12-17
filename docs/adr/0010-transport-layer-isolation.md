# ADR-010: Transport Layer Isolation (CLI, MCP, API, TUI, WS)

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-29  
**Updated:** 2026-07-31

## Context

Wiki-llm had separate business logic in its Claude plugin vs. CLI. Adding a new transport required duplicating logic. This was the most significant source of bugs in both predecessors.

## Decision

Transports under `apps/*` contain ZERO business logic. They only:

1. Parse and validate inputs
2. Load config (`createDefaultConfig` / `requireConfig` — MCP/API/WS fail-closed)
3. Delegate to application use cases via `createContainer`
4. Format output

Supported transports: CLI, MCP, HTTP API, Ink TUI, WebSocket (`apps/ws`).

**New transports require:** update this ADR (parity matrix below), depcruise `apps-thin-transports` still green, and at least one behavioral test on a temp vault.

The matrix below is **executable**. `scripts/parity.test.mjs` derives each transport's real operation set from its source and fails when this table disagrees, so a new command or tool cannot land without updating both.

## Parity checklist (ops × transports)

| Capability                        | CLI | MCP | API | TUI | WS  |
| --------------------------------- | --- | --- | --- | --- | --- |
| search                            | yes | yes | yes | yes | yes |
| answer                            | yes | yes | yes | yes | yes |
| intake                            | yes | yes | yes | —   | —   |
| approve (+ commit)                | yes | yes | yes | —   | —   |
| reject                            | yes | yes | yes | —   | —   |
| list patches (any state)          | yes | yes | yes | —   | —   |
| sources                           | yes | —   | —   | —   | —   |
| show a patch's diff               | yes | yes | yes | —   | —   |
| commit an approved patch          | yes | —   | —   | —   | —   |
| archive (delete) a page           | yes | —   | —   | —   | —   |
| read audit trail                  | yes | yes | —   | —   | —   |
| librarian                         | yes | yes | yes | —   | —   |
| research                          | yes | yes | —   | —   | —   |
| vault init / index rebuild / eval | yes | —   | —   | —   | —   |

Two rows cover more than one capability. `search` is plain hits on all five transports, but assembled context (`--context` / `assembleContext`) is CLI + MCP only. `answer --verify` is CLI-only; the other transports expose `answer` without the verification pass.
`list patches` is `patch:list --state` on the CLI, `alexandria/review-status` (staged only) on MCP,
and `GET /patches?state=` on the API.

**TUI and WS are intentionally read-oriented** (search + answer). Expanding either requires the same use cases as CLI/MCP (`intakeSource`, `approveAndCommit`, `rejectPatch`, …) — never a transport-local approve path.

Shared helpers that must stay out of transports: `inferSourceKind`, `approveAndCommit`, `createSearchPort` (retrieval).

## Consequences

- Adding another transport requires minimal additional code
- Transport-specific bugs can't affect domain logic
- The parity gaps are listed above; the read-only TUI and WS are a design choice, not unfinished work
