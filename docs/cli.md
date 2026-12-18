# CLI reference

Run commands as `node apps/cli/dist/index.js <command>` after `pnpm run build`.
Global options are `--vault <path>` and `--log-level <level>` (default `info`); `vault:init` uses its
own path argument. Results and logs are written to stderr; only the `patch:show` diff or content goes
to stdout.

| Command                    | What it does                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `vault:init <path>`        | Create a Git vault with the Alexandria layout                                                   |
| `intake <uri>`             | Ingest a file or URL; stages a patch (`--trust`, `--title`)                                     |
| `sources`                  | List what has been ingested (`--limit`)                                                         |
| `patch:list`               | Patches in a lifecycle state (`--state staged\|approved\|committing\|committed\|rejected`)                  |
| `patch:show <id>`          | Live diff against the vault's current bytes; `--content` prints the proposed file               |
| `patch:approve <id>`       | Approve and commit (`--reason`)                                                                 |
| `patch:commit <id>`        | Commit a patch already approved without committing                                              |
| `patch:reject <id>`        | Reject with a reason                                                                            |
| `patch:history <id>`       | Decisions recorded against a patch                                                              |
| `page:archive <vaultPath>` | Stage a delete patch that retires a page (`--reason`)                                           |
| `search <query>`           | Full-text search, hybrid with `search.enableVector` (`--top-k`, `--tag`, `--kind`, `--context`) |
| `answer <question>`        | Retrieval-augmented answer (`--verify` reports unsupported claims)                              |
| `claims <pageId>`          | Claims the librarian extracted for a page                                                       |
| `session <sessionId>`      | One session, its event log, and its LLM spend                                                   |
| `librarian:run`            | Maintenance pass (`--dry-run`, `--max-candidates`)                                              |
| `research:run <image>`     | Docker experiment (`--name`, `--description`, `--env`, `--timeout`)                             |
| `index:rebuild`            | Rebuild the search index from Git                                                               |
| `eval`                     | Retrieval eval; exits non-zero when a gate fails (`--fixture`)                                  |

`patch:show <id> > review.diff` gives you a file you can read or apply. The diff is computed
against the file as it stands _now_, so it shows exactly what approving would change — including
any reformatting Alexandria applies on the way.

A patch replaces a whole file, so approving one that was staged before someone else edited the
same page would revert that edit. Alexandria refuses instead, with `PATCH_CONFLICT`; re-run the
producer to stage a fresh patch against the current page.

`intake` reads files only from inside the vault or the current directory.

`research:run` needs Docker, `policyLevel: research` or `public`, and the image listed in
`dockerAllowedImages`. It runs without network access, with a 512m memory limit and 256 processes by default (`dockerMemory`, `dockerPidsLimit`). It also has a `--volume` option, but volume
mounts are currently always rejected.

`eval --fixture` takes a JSON array of `{ "query": "...", "relevantPaths": ["..."] }`.

## Config file

The config is read from the current directory: `.alexandria/config.yaml`, `.alexandria/config.yml`,
`alexandria.yaml` or `alexandria.yml`, first match. Relative paths in it are resolved from the file's
directory. Without one, the CLI and TUI use defaults with the current directory as the vault.

To avoid passing `--vault` every time:

```bash
cp examples/config/alexandria.example.yaml alexandria.yaml   # then edit vault.path
```

See [alexandria.example.yaml](../examples/config/alexandria.example.yaml) for every option. Start from that file rather than writing a minimal one: the `llm` block is required, and `enabled: false` keeps every command offline with no API key.
