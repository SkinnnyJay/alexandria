# ADR-002: Zod v4 for All Runtime Validation

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-29

## Context

The predecessor projects passed untyped JSON across package boundaries. TypeScript types alone don't validate at runtime.

## Decision

Zod v4 is the single validation library. All external boundaries (file I/O, HTTP, IPC, LLM responses) validate through Zod schemas. TypeScript types are inferred from schemas and are never handwritten for domain objects.

## Consequences

- `exactOptionalPropertyTypes: true` is enforced; no silent `undefined` pollution
- Zod v4 changed `default()` to require full output values
- Every schema addition requires adding a Zod definition first
