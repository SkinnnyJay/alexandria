# ADR-008: Result<T, E> Instead of Thrown Exceptions

[Back to index](README.md)

**Status:** Accepted  
**Date:** 2026-07-29

### Context

Both predecessors used thrown exceptions for error handling, mixing business errors (page not found) with programming errors (null dereference). Error handling was inconsistent and often missing.

### Decision

All application code uses `Result<T, E = AppError>` from `@alexandria/errors`. Exceptions are only thrown for programming errors (invariant violations). All user-facing errors flow through typed `AppError` values with `ErrorCode` discriminants.

### Consequences

- Error handling is explicit and exhaustive
- `ErrorCode` enum makes error types discoverable
- `unwrap()` helper in tests provides ergonomic access when errors are unexpected
- No silent swallowing of errors
