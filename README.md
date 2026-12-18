# Alexandria

<p align="center"><img src="docs/assets/banner.png" alt="Alexandria: an agent proposes a change, it becomes a patch awaiting review, then a Git commit after approval." width="720"></p>

[![CI](https://github.com/SkinnnyJay/alexandria/actions/workflows/ci.yml/badge.svg)](https://github.com/SkinnnyJay/alexandria/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

A Git-backed knowledge base that AI agents can read, and can change only through a reviewable patch.

## What it is

- Markdown in Git is the source of truth. SQLite holds a rebuildable search index and the approval history.
- Intake produces a patch. It becomes a Git commit after approval (human by default, or by policy).
- Offline by default: no network, Docker, API keys or LLM spend unless you turn them on.
- CLI, MCP, HTTP API, TUI and WebSocket share one set of use cases.
- Early stage: see [Limitations](#limitations).

## Setup

Needs Node 22.14 or newer, pnpm 10 and Git.

```bash
git clone https://github.com/SkinnnyJay/alexandria.git
cd alexandria
pnpm install
pnpm run build
```

## Commands

| Command                   | What it does                                        |
| ------------------------- | --------------------------------------------------- |
| `pnpm run build`          | Build every package                                 |
| `pnpm test`               | Run the test suites                                 |
| `pnpm run verify`         | Typecheck, lint, format, tests, boundary checks     |
| `pnpm run example:verify` | End-to-end demo against a temporary vault           |
| `pnpm run stress`         | Load and concurrency demo against a temporary vault |

The `alex` commands are listed in the [CLI reference](docs/cli.md).

## Example

Ingest a file, review the patch, approve it, then search for it.

```bash
alex() { node apps/cli/dist/index.js --vault /tmp/alexandria-demo "$@"; }

node apps/cli/dist/index.js vault:init /tmp/alexandria-demo
alex intake examples/getting-started/source.txt
alex patch:list
alex patch:show <kp_id>
alex patch:approve <kp_id>
alex search "Git-backed knowledge"
```

## Limitations

- Build it from source. Nothing is published to npm.
- Plugins run in-process with full host privileges; see [SECURITY.md](SECURITY.md).
- The TUI and WebSocket transports are read-oriented, and not every command is on every transport. The parity matrix in [ADR-010](docs/adr/0010-transport-layer-isolation.md) lists the gaps.
- There is no hosted service or web UI.

## Links

- [Project page](https://skinnnyjay.github.io/alexandria/)
- [CLI reference](docs/cli.md)
- [Transports: MCP, HTTP API, WebSocket, TUI, LLM providers](docs/transports.md)
- [Architecture and policy levels](docs/architecture.md)
- [Plugins](docs/plugins.md)
- [Decision records](docs/adr/README.md)
- [Examples](examples/getting-started/README.md)
- [Contributing](CONTRIBUTING.md) and [Code of Conduct](CODE_OF_CONDUCT.md)
- [Security](SECURITY.md)
- [License (MIT)](LICENSE)
