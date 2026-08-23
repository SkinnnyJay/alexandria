# ADR-001: Git-backed Markdown as the Canonical Source of Truth

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-29

### Context

Both predecessor repositories (wiki-llm and alexander-llm) stored knowledge in files on disk but had inconsistent formats and no versioning guarantees. We need a durable, auditable, and human-readable knowledge store.

### Decision

All committed knowledge lives in a Git repository as Markdown files with YAML frontmatter. The vault is the single source of truth. SQLite holds operational state only: sessions, patches, decisions, sources, and the search index.

The _knowledge_ in SQLite is reconstructable from the vault — `index:rebuild` rebuilds `pages` and the FTS index from what Git holds, so no committed knowledge is trapped in the database. The _operational history_ is not: sessions, patch records, decisions, and source revisions have no Git representation, and deleting `db.sqlite` loses them. That is the deliberate line — Git carries the knowledge, SQLite carries the record of how it got there.

A patch replaces a whole file rather than applying a delta, so two patches derived from the same page would both apply and the second would silently revert the first. Each patch therefore records `baseContentHash`, the SHA-256 of the target as it stood when the patch was built, and `commitPatch` refuses with `PATCH_CONFLICT` when the file has moved on. Re-running the producer against the current page yields a patch that applies cleanly.

### Consequences

- Every knowledge mutation is a Git commit with author, message, and timestamp
- Full history is available via `git log`
- Merge conflicts can occur on concurrent writes — mitigated by the vault mutex
- Knowledge is portable: any Git client can inspect or export it
