# ADR-009: The Librarian as a First-Class Subsystem

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-29

### Context

Wiki-llm had no systematic maintenance. Pages became stale, duplicates accumulated, and knowledge quality degraded silently.

### Decision

The Librarian is an on-demand maintenance pass — invoked by `alex librarian:run`, the
`alexandria/librarian` MCP tool, or `POST /librarian/run` — that:

1. Selects candidates by staleness, missing sources, missing claims, missing tags, length
   (too short or too long), and duplicate titles
2. Runs composable `MaintenanceWorkflow` functions on each candidate
3. Generates `KnowledgePatch`es that flow through the standard validation → approval → commit pipeline

The Librarian never commits directly. All its proposals require approval (auto or human).

### Consequences

- Knowledge quality improves continuously once a pass is run; Alexandria ships no scheduler, so
  running it on a cadence is the operator's job (cron, a CI job, an agent loop)
- Librarian patches are auditable (visible in git log with `[librarian]` prefix)
- Custom maintenance workflows can be added via plugins
