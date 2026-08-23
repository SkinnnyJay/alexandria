# ADR-003: Hexagonal Architecture with Ring Enforcement

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-29

### Context

Alexander-llm had good hexagonal structure but no tooling to enforce it. Dependencies could drift over time. Wiki-llm had no hexagonal structure at all.

### Decision

Packages are organized into rings 0–3, enforced by dependency-cruiser:

- Ring 0: `domain`, `contracts`, `errors` — no workspace imports
- Ring 1: `application`, `workflow`, `policy` — ports and use cases; may import Ring 0 only
- Ring 2: `vault`, `intake`, `compiler`, `librarian`, `research`, `retrieval`, `evaluation`,
  `config`, `observability`, `plugin-sdk` — capability packages; may import Rings 0–1
- Ring 3: `adapter-git`, `adapter-sqlite`, `adapter-fetch`, `adapter-docker`, `adapter-llm`,
  and the composition root `runtime` — may import anything
- Apps: `cli`, `mcp`, `api`, `tui`, `ws` — thin transports (ADR-0010)

The authority is `.dependency-cruiser.mjs`, not this list: `pnpm run check-deps` is what
actually fails a build. The two are checked against each other by
`scripts/rings.test.mjs`.

### Consequences

- `dependency-cruiser check-deps` is a CI gate
- Adding a cross-ring import fails the build immediately
- Adapters are fully replaceable by swapping Ring 3 packages
