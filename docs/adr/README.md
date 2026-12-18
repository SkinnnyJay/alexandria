# Architecture Decision Records

An ADR records one architectural decision: its context, the choice made, and the consequences the project accepted along with it.
Once accepted, a record is not rewritten to change the decision. A decision that changes is superseded by a new record; clarifications carry an `Updated` date.

Alexandria consolidates two earlier projects by the same author, wiki-llm and alexander-llm.
Where a record says "predecessors", it means these two. ADR-001 to ADR-010 carry over decisions from
those projects, which is why they share one date.

New decisions take the next number in sequence and follow the existing file naming: `NNNN-kebab-title.md`.

| ADR                                                                     | Title                                                | Status                          | Date       |
| ----------------------------------------------------------------------- | ---------------------------------------------------- | ------------------------------- | ---------- |
| [ADR-001](0001-git-backed-markdown-as-the-canonical-source-of-truth.md) | Git-backed Markdown as the Canonical Source of Truth | Accepted                        | 2026-07-29 |
| [ADR-002](0002-zod-v4-for-all-runtime-validation.md)                    | Zod v4 for All Runtime Validation                    | Accepted                        | 2026-07-29 |
| [ADR-003](0003-hexagonal-architecture-with-ring-enforcement.md)         | Hexagonal Architecture with Ring Enforcement         | Accepted                        | 2026-07-29 |
| [ADR-004](0004-ulid-based-typed-ids-with-prefix-namespacing.md)         | ULID-based Typed IDs with Prefix Namespacing         | Accepted                        | 2026-07-29 |
| [ADR-005](0005-two-tier-plugin-architecture.md)                         | Two-Tier Plugin Architecture                         | Accepted (worker tier reserved) | 2026-07-29 |
| [ADR-006](0006-offline-llm-dual-paths-in-compiler.md)                   | Offline + LLM Dual Paths in Compiler                 | Accepted                        | 2026-07-29 |
| [ADR-007](0007-sqlite-as-the-operational-database.md)                   | SQLite as the Operational Database                   | Accepted                        | 2026-07-29 |
| [ADR-008](0008-result-instead-of-thrown-exceptions.md)                  | `Result<T, E>` Instead of Thrown Exceptions          | Accepted                        | 2026-07-29 |
| [ADR-009](0009-the-librarian-as-a-maintenance-subsystem.md)             | The Librarian as a Maintenance Subsystem             | Accepted                        | 2026-07-29 |
| [ADR-010](0010-transport-layer-isolation.md)                            | Transport Layer Isolation (CLI, MCP, API, TUI, WS)   | Accepted                        | 2026-07-29 |
| [ADR-011](0011-dual-budget-ledgers.md)                                  | Dual Budget Ledgers (Process vs Per-Run)             | Accepted                        | 2026-07-31 |
