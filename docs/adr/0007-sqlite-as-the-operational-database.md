# ADR-007: SQLite as the Operational Database

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-29

### Context

Wiki-llm used Chroma (vector DB) and SQLite for FTS. Alexander-llm used SQLite with FTS5. Neither implemented vector search properly.

### Decision

SQLite with FTS5 is the primary search index. `sqlite-vec` extension is available but disabled by default (`search.enableVector: false`). The search index is reconstructable at any time from the Git vault.

### Consequences

- No external database dependency (fully serverless/local-first)
- FTS5 BM25 ranking provides good lexical precision
- Vector search can be enabled per-deployment by setting `search.enableVector: true`
- If the SQLite DB is lost, `alex index:rebuild` reconstructs the page index from Git. The approval history (patches, decisions, sessions) is not in Git and does not come back — back up `.alexandria/db.sqlite` if you need it (see ADR-0001)
