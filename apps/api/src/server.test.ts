/**
 * API smoke tests via Hono app.request() against a temp vault.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContainer } from "@alexandria/runtime";
import { initVault } from "@alexandria/application";
import { createDefaultConfig } from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";
import { createApp } from "./server.js";

function makeConfig(vaultPath: string): AlexandriaConfig {
  return {
    ...createDefaultConfig(vaultPath),
    vault: {
      ...createDefaultConfig(vaultPath).vault,
      authorName: "Test",
      authorEmail: "test@example.com",
    },
    logLevel: "warn",
  };
}

describe("HTTP API", () => {
  let vaultDir: string;
  let app: ReturnType<typeof createApp>;

  beforeAll(async () => {
    vaultDir = await mkdtemp(join(tmpdir(), "alex-api-"));
    const config = makeConfig(vaultDir);
    const container = await createContainer(config);
    const init = await initVault(vaultDir, { writer: container.writer });
    expect(init.ok).toBe(true);
    app = createApp(container, config);
  });

  afterAll(async () => {
    await rm(vaultDir, { recursive: true });
  });

  it("GET /health returns ok", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("GET /search on empty vault returns zero hits", async () => {
    const res = await app.request("/search?q=anything&topK=5");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { hits: unknown[] };
    expect(Array.isArray(body.hits)).toBe(true);
    expect(body.hits).toHaveLength(0);
  });
});
