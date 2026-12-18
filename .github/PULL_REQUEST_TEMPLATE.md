## What & why

<!-- What changes, and what problem it solves. Link the issue if there is one. -->

## Checklist

- [ ] `pnpm run verify` passes locally (typecheck, lint, format, tests, dependency boundaries)
- [ ] Tests added or adjusted with the change
- [ ] The Rules in [CONTRIBUTING.md](../CONTRIBUTING.md#rules) are followed

## If this touches a transport

- [ ] Rule 6 in [CONTRIBUTING.md](../CONTRIBUTING.md#rules) is met (parity matrix, `check-deps`, temp-vault test)

## If this touches the vault, the DB schema, or a wire contract

- [ ] Migration path described below, or explicitly not needed
- [ ] Backwards compatibility considered for existing vaults / databases

<!-- Migration notes: -->
