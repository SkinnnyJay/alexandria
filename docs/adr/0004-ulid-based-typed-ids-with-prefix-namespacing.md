# ADR-004: ULID-based Typed IDs with Prefix Namespacing

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-29

### Context

Alexander-llm used content hashes as IDs (deterministic but opaque). Wiki-llm used sequential integers (fragile across database resets). Both caused confusion when debugging.

### Decision

All entity IDs use the format `<prefix>_<ULID>` (e.g., `src_01JXXXXXXXXXXXXXXXXXXXXXXXXXX`). ULIDs are time-sortable, globally unique, and human-readable. Prefixes document the entity type at a glance.

### Consequences

- IDs are time-sortable: natural ordering matches creation order
- IDs survive database resets (no auto-increment collisions)
- Prefix makes entity type legible in logs and debugging
