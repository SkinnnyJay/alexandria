# Stress demo

```bash
pnpm run stress
```

An end-to-end correctness check under concurrency, not a benchmark. It runs against a throwaway
vault in `$TMPDIR` and removes it afterwards.

| Phase | What it checks                                                                                  |
| ----- | ----------------------------------------------------------------------------------------------- |
| 0     | `vault:init` produces a real Git repository                                                     |
| 1     | N concurrent intakes each produce a patch with a unique id, and `patch:list` agrees             |
| 2     | Each approval makes exactly one Git commit and leaves the working tree clean                    |
| 3     | A sample of documents is findable by unique marker, including past the first sentence           |
| 4     | Searches issued during a write all succeed                                                      |
| 5     | After deleting `db.sqlite` and running `index:rebuild`, the sampled markers are found           |
| 6     | A librarian dry-run changes nothing in the vault                                                |
| 7     | `patch:show` renders a diff, and `page:archive` then approve removes the page in its own commit |
| 8     | A patch staged before a concurrent edit is refused as stale, and re-staging recovers            |

Phase 5 checks [ADR-001](../../docs/adr/0001-git-backed-markdown-as-the-canonical-source-of-truth.md):
the search index can be rebuilt from Git. Phase 7 has to stage its own patch, because patch records
and approval history live only in SQLite and were deleted with it.

## Tuning

```bash
STRESS_DOCS=200 STRESS_CONCURRENCY=16 pnpm run stress   # heavier
STRESS_KEEP=1 pnpm run stress                           # keep the vault to inspect
```

Defaults are 40 documents at concurrency 8. CI runs the default.

## Reading the output

Every phase prints `✓`/`✗` per assertion, then a timings table with intake and commit throughput.
The process exits non-zero if any assertion failed, so it is usable as a gate.

Throughput numbers are informational and vary with disk and CPU.
