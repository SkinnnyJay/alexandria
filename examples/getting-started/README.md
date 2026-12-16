# Getting started: a complete local proof

This example proves Alexandria's core claim using only local dependencies:

```text
source file -> staged patch -> explicit approval -> Git commit -> SQLite search
```

Prerequisites: Node 22.6+, pnpm 10+, and Git.

From the repository root, run:

```bash
pnpm install
pnpm run example:verify
```

The script creates a temporary vault, ingests `source.txt`, extracts the staged
patch id, approves and commits that patch, then confirms that the committed page
is returned by search. It removes its temporary vault when it exits and never
contacts a network service or an LLM.

To run the same flow manually after `pnpm run build`:

```bash
node apps/cli/dist/index.js vault:init /tmp/alex-vault
node apps/cli/dist/index.js --vault /tmp/alex-vault intake examples/getting-started/source.txt
node apps/cli/dist/index.js --vault /tmp/alex-vault patch:list
node apps/cli/dist/index.js --vault /tmp/alex-vault patch:approve kp_<id>
node apps/cli/dist/index.js --vault /tmp/alex-vault search "Git-backed knowledge"
```

## Next

For a heavier proof — concurrent intakes, one commit per approval, and a rebuild
of the SQLite read model from Git alone — see [../stress](../stress/README.md).
