# Licensing

Alexandria is [MIT](../LICENSE). Every workspace package declares `"license": "MIT"`.

## Dependency licences

The resolved dependency tree is permissively licensed (mainly MIT, Apache-2.0, ISC and BSD), with no
GPL, AGPL, LGPL or MPL packages. To check:

```bash
pnpm licenses list
```

### Notable entries

- **Apache-2.0 runtime dependencies** — `ai`, `@ai-sdk/anthropic`, `@ai-sdk/openai`,
  `@ai-sdk/google`. Apache-2.0 §4(d) requires propagating attribution notices _in redistributions_.
  Alexandria does not bundle or vendor these; they are ordinary npm dependencies resolved at install
  time, so no `NOTICE` file is required today. If a bundled distribution is ever produced, add one.
- **`sqlite-vec`** declares its licence as the malformed SPDX string `"MIT OR Apache"`. This trips
  strict SPDX validators, so the `dependency-review` CI job carries an explicit allowlist entry for it
  (see `.github/workflows/ci.yml`).
