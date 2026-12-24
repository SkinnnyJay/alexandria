# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.1] - 2026-12-24

### Fixed

- `hono`, its Node adapter, `qs`, `ip-address` and `es-toolkit` resolve to patched releases.

### Changed

- Dependencies are current within their ranges: the AI SDK, commander, the MCP SDK, ws, better-sqlite3, pino, yaml and React 19.3.
- The project site has a flow diagram, working anchors and a compact mobile header.
- Dependabot runs monthly and skips major updates.

## [0.1.0] - 2026-12-18

Initial release.

### Added

- Git-backed markdown vault with a SQLite read model (FTS5 and optional sqlite-vec search).
- Intake, compiler, librarian and research workflows that change knowledge only through reviewable patches.
- CLI, MCP, HTTP API, WebSocket and TUI transports over shared application use cases.
- Plugin SDK with an in-process tier for source adapters and workflows.
- Evaluation harness with a retrieval quality gate.

### Security

- Patches move through compare-and-swap state changes, with a `committing` state during the git write, so a reject cannot land between approval and commit. Approving an already approved patch is refused.
- Patch targets may not contain glob characters, start a path segment with `-`, or point into `.git` or `.alexandria`. `git add` runs with `--`.
- With `approvalMode: human`, MCP `patch:approve` is refused and the MCP refusal tells the agent a person must approve outside MCP. The HTTP approve and reject routes return 403 unless `ALEX_API_TOKEN` is configured. `alex patch:approve` is unaffected. MCP approvals and rejections are recorded with the `agent` actor.
- A non-loopback API bind requires an `ALEX_API_TOKEN` of at least 32 characters. The HTTP API and WebSocket server answer 401 and 403 with instructions for supplying the token, answer 429 after 10 failed authentications per client per minute, and refuse browser `Origin`, `Sec-Fetch-Site: cross-site` and non-loopback `Host` requests when no token is set. The HTTP API rejects request bodies over 1 MiB.
- With `policyLevel: offline`, vector search uses local hash embeddings, so vault text is never sent out. Startup warns when it does this, and when `llm.budgetUsd` is set without `search.embeddingCostPerMillionTokens`.
- With `llm.budgetUsd` set, completions and priced embeddings share one queue so concurrent calls cannot overspend the cap. LLM and embedding calls time out after 120 seconds, so one hung call cannot block the queue.
- Local file intake refuses hidden paths (`.env`, `.git`, `.alexandria`, any dotted segment under an allowed root) and non-regular files such as FIFOs, and reads at most one byte past the size limit.
- The SSRF guard treats hostnames such as `10.example.com` as names and checks their resolved addresses.
- Research containers run with `--memory` (default 512m) and `--pids-limit` (default 256), set by `dockerMemory` and `dockerPidsLimit`. They are named and force-removed on timeout or output overflow.
- A plugin whose `onUnload` throws does not stop other plugins unloading, and a plugin whose `onLoad` never settles is dropped after 30 seconds.

[Unreleased]: https://github.com/SkinnnyJay/alexandria/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/SkinnnyJay/alexandria/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/SkinnnyJay/alexandria/releases/tag/v0.1.0
