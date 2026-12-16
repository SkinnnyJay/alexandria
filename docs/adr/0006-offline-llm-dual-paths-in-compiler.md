# ADR-006: Offline + LLM Dual Paths in Compiler

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-29

### Context

LLM calls are expensive, slow, and non-deterministic. Tests that depend on LLMs are flaky and expensive.

### Decision

The compiler provides two implementations of `CompilerPort`:

- `OfflineCompiler`: deterministic, no LLM, used in tests and CI
- `LlmCompiler`: uses configured LLM provider, used in production

The composition root (`packages/runtime/src/bootstrap.ts`) picks the implementation from config:
`LlmCompiler` when `isLlmEnabled(config)` holds, `OfflineCompiler` otherwise — including as the
fallback when the provider cannot be constructed. `LlmCompiler` also falls back to `OfflineCompiler`
per call when the model returns something unusable.

Both paths receive the ingested text through `PatchHints.sourceText`. A page built from claims
alone keeps only one sentence per 500-word chunk, so the document would commit cleanly and then be
unfindable by anything but its opening line. The offline compiler writes the source into the page
body and lists the extracted claims beneath it; the LLM compiler passes the same text to the model
as context (capped, to bound spend).

### Consequences

- All compiler logic is fully testable without an LLM
- The same fixture produces valid output in both modes
- LLM cost is never incurred during `pnpm test`
