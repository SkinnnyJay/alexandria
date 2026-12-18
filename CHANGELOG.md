# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Git-backed markdown vault with a SQLite read model (FTS5 and optional sqlite-vec search).
- Intake, compiler, librarian and research workflows that change knowledge only through reviewable patches.
- CLI, MCP, HTTP API, WebSocket and TUI transports over shared application use cases.
- Plugin SDK with an in-process tier for source adapters and workflows.
- Evaluation harness with a retrieval quality gate.

### Changed

- The MCP refusal under `approvalMode: human` says a person must approve outside MCP, without naming a command or route.
- The 401 and 403 responses from the HTTP API and WebSocket server say how to supply `ALEX_API_TOKEN`.
- `docs/transports.md` documents the API token flow end to end and the serialised spend cap.

### Security

- With `approvalMode: human`, the HTTP approve and reject routes return 403 unless `ALEX_API_TOKEN` is configured, so a tokenless local call cannot be recorded as a person's decision. `alex patch:approve` is unaffected.
- A non-loopback bind requires an `ALEX_API_TOKEN` of at least 32 characters.
- The HTTP API and WebSocket server answer 429 after 10 failed authentications per client per minute. The HTTP API rejects request bodies over 1 MiB.
- Without a token, requests that send `Sec-Fetch-Site: cross-site` are refused like those with an `Origin` header.
- A plugin whose `onUnload` throws no longer stops other plugins unloading or hides the real startup error, and a plugin whose `onLoad` never settles is dropped after 30 seconds.
- With `policyLevel: offline`, vector search uses local hash embeddings instead of OpenAI, so vault text is never sent out. Startup warns when it does this, and when `llm.budgetUsd` is set but `search.embeddingCostPerMillionTokens` is not.
- LLM completions and embedding calls time out after 120 seconds, so one hung provider call can no longer block every other call queued behind the spend cap.
- Patch targets may not have a path segment starting with `-`, and `git add` now runs with `--`, so a target such as `-A` cannot become a git option.
- Patch state changes are compare-and-swap, and a patch is held in a new `committing` state during the git write, so a reject cannot land between approval and commit. Approving an already approved patch is refused.
- Local file intake refuses hidden paths (`.env`, `.git`, `.alexandria`, any dotted segment under an allowed root) and non-regular files such as FIFOs.
- Patch targets may not contain glob characters or point into `.git` or `.alexandria`.
- The HTTP API and WebSocket server refuse browser (`Origin`) and non-loopback `Host` requests when no token is set.
- MCP `patch:approve` is refused when `approvalMode` is `human`, so an agent cannot stand in for human review.
- MCP approvals and rejections are recorded with the new `agent` actor instead of `human`.
- With `llm.budgetUsd` set, completions and priced embeddings share one queue so concurrent calls cannot overspend the cap.
- Research containers run with `--memory` (default 512m) and `--pids-limit` (default 256), set by `dockerMemory` and `dockerPidsLimit`. They are named and force-removed on timeout or output overflow instead of being orphaned.
- Local file intake rejects an oversized file after reading at most one byte past the limit instead of loading it whole.
- Hostnames such as `10.example.com` are no longer mistaken for private IP literals by the SSRF guard (resolved addresses are still checked).

[Unreleased]: https://github.com/SkinnnyJay/alexandria/commits/main
