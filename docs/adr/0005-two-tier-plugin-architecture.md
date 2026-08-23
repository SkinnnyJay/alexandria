# ADR-005: Two-Tier Plugin Architecture

[Back to index](README.md)

**Status:** Accepted (worker tier reserved — Sprint E1 docs)  
**Date:** 2026-07-29  
**Updated:** 2026-07-31

### Context

Wiki-llm had no plugin system; extending it required forking. Alexander-llm had some extensibility but no formal contract.

### Decision

Plugins come in two tiers (`PluginTier` in contracts):

1. **In-process**: trusted, low-latency, runs in main thread — **implemented**
2. **Worker-isolated**: sandboxed in Node Worker thread, capability-gated — **not implemented**

The loader **rejects** `tier: worker` with a clear error until a future worker runtime ships.

#### Trust matrix (today)

| Capability                           | in-process                  | worker (future)             |
| ------------------------------------ | --------------------------- | --------------------------- |
| Source adapters (`getSourceAdapter`) | Allowed when policy permits | Message-brokered acquire    |
| Librarian workflows (`getWorkflows`) | Allowed                     | Message-brokered run        |
| `network` / `process:docker`         | Gated by `policyLevel`      | Same + explicit grant       |
| Filesystem                           | Path-contained entry only   | Capability broker + timeout |

#### Worker isolation requirements (future — not in E1)

- Message protocol between host and worker
- Capability broker (deny by default)
- Per-plugin timeout and memory cap
- No shared mutable process state

The plugin contract is `onLoad` / `onUnload` / `getSourceAdapter` / `getWorkflows`. Broader lifecycle hooks (`onSourceAcquired`, `onPageCommitted`, …) were declared in the manifest but never dispatched, so they were removed rather than shipped as a promise the host does not keep — a plugin that needs one should open an issue.

Per-plugin config comes from `pluginConfig.<id>` in `alexandria.yaml` and reaches `onLoad` as `ctx.config`. Alexandria passes it through unvalidated: `manifest.configSchema` documents the shape for humans and tooling, and the plugin validates its own input, because the host ships no JSON Schema validator. `minAlexandriaVersion` is enforced at load time.

### Consequences

- Source adapters and workflows are pluggable in-process after Sprint B1
- Worker isolation remains a documented non-goal for A–D / E1
- `pluginsStrict: true` fails bootstrap on any plugin load error
