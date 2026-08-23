## What & why

<!-- What changes, and what problem it solves. Link the issue if there is one. -->

## Checklist

- [ ] `pnpm run verify` passes locally (typecheck, lint, format, tests, dependency boundaries)
- [ ] Tests added or adjusted with the change
- [ ] `Result<T, E>` used across package boundaries; no swallowed errors
- [ ] External inputs validated with a Zod contract
- [ ] New magic numbers live in `@alexandria/domain` constants or config
- [ ] Optional config fields respect `exactOptionalPropertyTypes` (spread patterns)

## If this touches a transport

- [ ] ADR-010 parity matrix updated
- [ ] `pnpm run check-deps` green (no business logic in `apps/*`)
- [ ] Behavioural test against a temp vault

## If this touches the vault, the DB schema, or a wire contract

- [ ] Migration path described below, or explicitly not needed
- [ ] Backwards compatibility considered for existing vaults / databases

<!-- Migration notes: -->
