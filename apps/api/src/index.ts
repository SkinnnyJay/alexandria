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
import {
  createContainer,
  isMainModule,
  registerGracefulShutdown,
  assertBindingAllowed,
} from "@alexandria/runtime";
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

async function main(): Promise<void> {
  initLogger({ level: "info", name: "alex-api" });
  const log = createLogger("api");
  const env = loadEnv();
  let config: AlexandriaConfig;
  try {
    config = resolveConfig();
  } catch (e) {
    log.error(
      { err: e },
      "Failed to load Alexandria config (API is fail-closed)",
    );
    process.exit(1);
  }
  // See apps/mcp/src/index.ts: applies `logLevel` from the loaded config.
  initLogger({ level: config.logLevel });
  const host = env.HOST;
  const port = env.PORT;

  // Non-loopback requires ALEX_ALLOW_REMOTE + ALEX_API_TOKEN (Sprint D1).
  // Runs before createContainer so a rejected bind allocates nothing.
  try {
    assertBindingAllowed(env, "HTTP API");
  } catch (e) {
    log.error({ host }, e instanceof Error ? e.message : String(e));
    process.exit(1);
  }

  const container = await createContainer(config);
  const app = createApp(container, config, {
    ...(env.ALEX_API_TOKEN !== undefined
      ? { apiToken: env.ALEX_API_TOKEN }
      : {}),
  });

  const server = serve({ fetch: app.fetch, hostname: host, port }, (info) => {
    log.info(
      { host: info.address, port: info.port },
      "Alexandria API listening",
    );
  });
  registerGracefulShutdown(
    async (signal) => {
      log.info({ signal }, "Shutting down Alexandria API");
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      await container.close();
    },
    {
      onError: (error, signal) => {
        log.error({ err: error, signal }, "API shutdown failed");
        process.exitCode = 1;
      },
    },
  );
}

if (isMainModule(import.meta.url)) {
  main().catch((err: unknown) => {
    console.error(err);
    process.exit(1);
  });
}
