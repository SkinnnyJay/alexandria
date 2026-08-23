# Licensing

Alexandria is [MIT](../LICENSE). Every workspace package declares `"license": "MIT"`.

## Dependency licence audit

Recorded so a reviewer does not have to re-derive it. Counts are over the full resolved dependency
tree (`node_modules/.pnpm`), not just direct dependencies.

| Licence                     | Packages       |
| --------------------------- | -------------- |
| MIT                         | 338            |
| ISC                         | 26             |
| Apache-2.0                  | 25             |
| BSD-3-Clause                | 8              |
| BSD-2-Clause                | 7              |
| BlueOak-1.0.0               | 5              |
| Python-2.0                  | 1 (`argparse`) |
| 0BSD                        | 1              |
| `(AFL-2.1 OR BSD-3-Clause)` | 1              |
| `(MIT OR CC0-1.0)`          | 1              |

**No GPL, AGPL, LGPL, or MPL anywhere in the tree.** MIT and Apache-2.0 are both viable choices for
this project; MIT was chosen.

### Notable entries

- **Apache-2.0 runtime dependencies** — `ai`, `@ai-sdk/anthropic`, `@ai-sdk/openai`,
  `@ai-sdk/google`. Apache-2.0 §4(d) requires propagating attribution notices _in redistributions_.
  Alexandria does not bundle or vendor these; they are ordinary npm dependencies resolved at install
  time, so no `NOTICE` file is required today. If a bundled distribution is ever produced, add one.
- **`sqlite-vec`** declares its licence as the malformed SPDX string `"MIT OR Apache"` (not
  `Apache-2.0`). This trips strict SPDX validators. The `dependency-review` CI job carries an
  explicit allowlist entry for it — see `.github/workflows/ci.yml`.

## Re-running the audit

```bash
find node_modules/.pnpm -maxdepth 3 -name package.json -path '*/node_modules/*/package.json' \
  -exec node -p 'try{JSON.parse(require("fs").readFileSync(process.argv[1])).license||""}catch{""}' {} \; \
  | sort | uniq -c | sort -rn
```

Re-run it before any licence change and update the table above.
