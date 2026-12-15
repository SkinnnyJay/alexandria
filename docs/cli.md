# CLI reference

Run commands as `node apps/cli/dist/index.js <command>` after `pnpm run build`.
Every command takes the global `--vault <path>` and `--log-level <level>`.

| Command                    | What it does                                                                      |
| -------------------------- | --------------------------------------------------------------------------------- |
| `vault:init <path>`        | Create a Git vault with the Alexandria layout                                     |
| `intake <uri>`             | Ingest a file or URL; stages a patch (`--trust`, `--title`)                       |
| `sources`                  | List what has been ingested (`--limit`)                                           |
| `patch:list`               | Patches in a lifecycle state (`--state staged\|approved\|committed\|rejected`)    |
| `patch:show <id>`          | Live diff against the vault's current bytes; `--content` prints the proposed file |
| `patch:approve <id>`       | Approve and commit (`--reason`)                                                   |
| `patch:commit <id>`        | Commit a patch already approved without committing                                |
| `patch:reject <id>`        | Reject with a reason                                                              |
| `patch:history <id>`       | Decisions recorded against a patch                                                |
| `page:archive <vaultPath>` | Stage a delete patch that retires a page (`--reason`)                             |
| `search <query>`           | Hybrid search (`--top-k`, `--tag`, `--kind`, `--context`)                         |
| `answer <question>`        | Retrieval-augmented answer (`--verify` reports unsupported claims)                |
| `claims <pageId>`          | Claims the librarian extracted for a page                                         |
| `session <sessionId>`      | One session, its event log, and its LLM spend                                     |
| `librarian:run`            | Maintenance pass (`--dry-run`, `--max-candidates`)                                |
| `research:run <image>`     | Docker experiment (`--name`, `--env`, `--volume`, `--timeout`)                    |
| `index:rebuild`            | Rebuild the search index from Git                                                 |
| `eval`                     | Retrieval eval suite; exits non-zero when a CI gate fails                         |

`patch:show` writes the diff to stdout and everything else to stderr, so
`patch:show <id> > review.diff` gives you a file you can read or apply. The diff is computed
against the file as it stands _now_, so it shows exactly what approving would change — including
any reformatting Alexandria applies on the way.

A patch replaces a whole file, so approving one that was staged before someone else edited the
same page would revert that edit. Alexandria refuses instead, with `PATCH_CONFLICT`; re-run the
producer to stage a fresh patch against the current page.

## Config file

To avoid passing `--vault` every time:

```bash
cp alexandria.example.yaml alexandria.yaml   # then edit vault.path
```

See [alexandria.example.yaml](../alexandria.example.yaml) for every option.
