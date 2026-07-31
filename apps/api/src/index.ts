#!/usr/bin/env node
/**
 * Alexandria HTTP API entrypoint.
 *
 * @packageDocumentation
 */
import { serve } from "@hono/node-server";
import { resolve } from "node:path";
import { initLogger, createLogger } from "@alexandria/observability";
import {
  requireConfig,
  loadEnv,
  assertLlmKeysPresent,
} from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";
import { createContainer, isMainModule } from "@alexandria/runtime";
import { createApp } from "./server.js";

export { createApp } from "./server.js";

function resolveConfig(): AlexandriaConfig {
  const env = loadEnv();
  const base = requireConfig(process.cwd());
  assertLlmKeysPresent(base, env);
  if (env.ALEX_VAULT) {
    return {
      ...base,
      vault: { ...base.vault, path: resolve(env.ALEX_VAULT) },
    };
  }
  return base;
}

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

async function main(): Promise<void> {
  initLogger({ level: "info", name: "alex-api" });
  const log = createLogger("api");
  const env = loadEnv();
  let config: AlexandriaConfig;
  try {
    config = resolveConfig();
  } catch (e) {
    log.error({ err: e }, "Failed to load Alexandria config (API is fail-closed)");
    process.exit(1);
  }
  const host = env.HOST;
  const port = env.PORT;

  // Non-loopback requires ALEX_ALLOW_REMOTE + ALEX_API_TOKEN (Sprint D1).
  if (!LOOPBACK_HOSTS.has(host)) {
    if (!env.ALEX_ALLOW_REMOTE || env.ALEX_API_TOKEN === undefined) {
      log.error(
        { host },
        "Non-loopback bind requires ALEX_ALLOW_REMOTE=1 and ALEX_API_TOKEN",
      );
      process.exit(1);
    }
  }

  const container = await createContainer(config);
  const app = createApp(container, config, {
    ...(env.ALEX_API_TOKEN !== undefined ? { apiToken: env.ALEX_API_TOKEN } : {}),
  });

  serve({ fetch: app.fetch, hostname: host, port }, (info) => {
    log.info({ host: info.address, port: info.port }, "Alexandria API listening");
  });
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
