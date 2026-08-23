# Stress demo

```bash
pnpm run stress
```

Not a benchmark. It is an end-to-end proof that the architecture's central claims survive contact
with load and concurrency, run against a throwaway vault in `$TMPDIR` and cleaned up afterwards.

| Phase | What it proves                                                                                                                                                    |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0     | `vault:init` produces a real Git repository                                                                                                                       |
| 1     | N concurrent intakes all produce a patch, with unique ids, and `patch:list` agrees — a broken vault lock or a shared-connection bug shows up here as a lost patch |
| 2     | Each approval produces **exactly one** Git commit, and the working tree is clean afterwards — no half-written state                                               |
| 3     | Every ingested document is findable by a unique marker token                                                                                                      |
| 4     | Searches issued _during_ a write all succeed — no torn reads                                                                                                      |
| 5     | **Delete `db.sqlite` entirely, run `index:rebuild`, and get byte-identical search results**                                                                       |
| 6     | A librarian dry-run changes nothing in the vault                                                                                                                  |
| 7     | `patch:show` renders a real diff, and `page:archive` → approve removes the page from Git in its own commit                                                        |
| 8     | A patch staged before a concurrent edit is **refused as stale** rather than reverting that edit, and re-staging recovers                                          |

Phase 5 is the one that matters. [ADR-001](../../docs/adr/0001-git-backed-markdown-as-the-canonical-source-of-truth.md)
claims Git is the source of truth and SQLite is a rebuildable read model. This demo destroys the
database and proves it, instead of taking the ADR's word for it.

Phase 7 runs _after_ that deletion on purpose. It has to stage its own patch, because the patch rows
went with the database — which is the other half of ADR-001's line: Git carries the knowledge, and
the approval history lives only in SQLite.

## Tuning

```bash
STRESS_DOCS=200 STRESS_CONCURRENCY=16 pnpm run stress   # heavier
STRESS_KEEP=1 pnpm run stress                           # keep the vault to inspect
```

Defaults are 40 documents at concurrency 8, which finishes in well under a minute on a laptop and is
enough to surface lock contention. CI runs the default.

## Reading the output

Every phase prints `✓`/`✗` per assertion, then a timings table with intake and commit throughput.
The process exits non-zero if any assertion failed, so it is usable as a gate.

Throughput numbers are informational — they vary with disk and CPU, and `patch:approve` is serial by
necessity because each approval takes the vault write lock. Treat a sudden order-of-magnitude change
as the signal, not the absolute value.
