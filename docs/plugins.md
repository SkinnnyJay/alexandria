# Plugins

A plugin can add a source adapter or librarian workflows. Plugins run in-process with the host's
privileges, so load only code you would run yourself (see [SECURITY](../SECURITY.md)).

## Enable

```yaml
# alexandria.yaml
pluginsDir: ./plugins # each subdirectory is one plugin
pluginsStrict: false # true: fail startup if a plugin does not load
pluginConfig:
  "@example/note-source": {} # handed to onLoad as ctx.config, unvalidated
```

A plugin that fails to load, or whose `onLoad` returns an error result, is logged and skipped unless
`pluginsStrict` is on. An `onLoad` that throws or rejects stops startup whatever the setting.

## Manifest

`plugins/note-source/alexandria.plugin.json`:

```json
{
  "id": "@example/note-source",
  "version": "0.1.0",
  "category": "source-adapter",
  "tier": "in-process",
  "capabilities": [],
  "description": "Ingests note:// URIs",
  "entry": "./index.mjs"
}
```

| Field                  | Notes                                                                                                  |
| ---------------------- | ------------------------------------------------------------------------------------------------------ |
| `id`                   | `@publisher/name`, lower case, digits and hyphens                                                      |
| `version`              | Semver                                                                                                 |
| `category`             | `source-adapter`, `workflow`, `storage-adapter`, `search-adapter`, `llm-adapter`, `evaluator`, `skill` |
| `tier`                 | `in-process`. `worker` is rejected ([ADR-005](adr/0005-two-tier-plugin-architecture.md))               |
| `capabilities`         | `network`, `filesystem:read`, `filesystem:write:staging`, `process:docker`, `model:invoke`             |
| `description`          | Required                                                                                               |
| `minAlexandriaVersion` | Optional; an older host refuses the plugin                                                             |
| `configSchema`         | Optional; documentation only                                                                           |
| `entry`                | Relative path inside the plugin directory; default `./index.js`                                        |

`network` and `process:docker` need `policyLevel: research` or `public`; `model:invoke` is refused at
`offline`. Capabilities are a load-time check, not a sandbox.

Instead of `alexandria.plugin.json`, a `package.json` may set `"alexandriaPlugin": true`, put the
manifest fields under `"alexandria"` and name the entry in `"main"`.

## Module

The entry module exports the plugin as `default` or `plugin`. The object needs a `manifest` property
(the loader replaces it with the validated file) and any of these methods:

| Method               | Returns                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `onLoad(ctx)`        | Result; `ctx` is `{ config, loggerName }`                                                           |
| `onUnload()`         | Nothing                                                                                             |
| `getSourceAdapter()` | `{ kind, canHandle(uri), acquire(uri, options) }`; `acquire` returns a Result of a `SourceRevision` |
| `getWorkflows()`     | `[{ name, handles, run(candidate) }]`; `run` returns a Result of a `KnowledgePatch`, or of `null`   |

A Result is `{ ok: true, value }` or `{ ok: false, error: { code, message } }`. The `@alexandria/*`
packages are not published, so a plugin outside this workspace cannot import them.

`kind` is one of `url`, `file`, `repository`, `pdf`, `youtube`, `api`. There is one adapter per kind,
so registering `file` or `url` replaces the built-in one.

`handles` lists the reasons a workflow runs for: `stale`, `no-sources`, `no-tags`, `too-short`,
`too-long`, `duplicate-title`, `no-claims`. `candidate` is `{ page, reasons, priority }`.

Schemas: [`source.ts`](../packages/contracts/src/source.ts),
[`patch.ts`](../packages/contracts/src/patch.ts),
[`plugin.ts`](../packages/contracts/src/plugin.ts).

## Example: a source adapter

`plugins/note-source/index.mjs`:

```js
import { createHash } from "node:crypto";

export default {
  manifest: {},
  getSourceAdapter() {
    return {
      kind: "api",
      canHandle: (uri) => uri.startsWith("note://"),
      async acquire(uri) {
        const rawText = decodeURIComponent(uri.slice("note://".length));
        return {
          ok: true,
          value: {
            id: "", // the host assigns id and sourceId
            sourceId: "",
            schemaVersion: 1,
            rawText,
            contentHash: createHash("sha256").update(rawText).digest("hex"),
            byteSize: Buffer.byteLength(rawText),
            fetchedAt: new Date().toISOString(),
            metadata: {},
          },
        };
      },
    };
  },
};
```

```bash
node apps/cli/dist/index.js intake 'note://Plugins%20add%20source%20adapters.'
```
