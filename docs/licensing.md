# Licensing

Alexandria is [MIT](../LICENSE). Every workspace package declares `"license": "MIT"`.

## Dependency licences

The resolved dependency tree is permissively licensed (mainly MIT, Apache-2.0, ISC and BSD), with no
GPL, AGPL, LGPL or MPL packages. To check:

```bash
pnpm licenses list
```

### Notable entries

- `ai`, `@ai-sdk/anthropic`, `@ai-sdk/openai` and `@ai-sdk/google` are Apache-2.0. Alexandria
  installs them from npm and does not bundle them, so no `NOTICE` file is needed. A bundled
  distribution would need one.
- `sqlite-vec` declares the malformed SPDX string `"MIT OR Apache"`, so the `dependency-review` job
  allowlists it in `.github/workflows/ci.yml`.
