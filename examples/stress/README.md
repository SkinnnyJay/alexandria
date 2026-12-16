# Stress demo

```bash
pnpm run stress
```

An end-to-end correctness check under concurrency, not a benchmark. It runs against a throwaway
vault in `$TMPDIR` and removes it afterwards.

| Phase | What it checks                                                                                                                                                    |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | `vault:init` produces a real Git repository                                                                                                                       |
| 1     | N concurrent intakes all produce a patch, with unique ids, and `patch:list` agrees — a broken vault lock or a shared-connection bug shows up here as a lost patch |
| 2     | Each approval produces **exactly one** Git commit, and the working tree is clean afterwards — no half-written state                                               |
| 3     | A sample of documents is findable by unique marker, including text past the first sentence                                                                        |
| 4     | Searches issued _during_ a write all succeed — no torn reads                                                                                                      |
| 5     | Delete `db.sqlite`, run `index:rebuild`, and the same sampled markers are found again                                                                             |
| 6     | A librarian dry-run changes nothing in the vault                                                                                                                  |
| 7     | `patch:show` renders a real diff, and `page:archive` → approve removes the page from Git in its own commit                                                        |
| 8     | A patch staged before a concurrent edit is **refused as stale** rather than reverting that edit, and re-staging recovers                                          |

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
