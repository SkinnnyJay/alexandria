import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultConfig } from "@alexandria/config";
import { createContainer } from "@alexandria/runtime";
import { initVault } from "@alexandria/application";
import { handleWsMessage } from "./index.js";

describe("WS transport handlers", () => {
  let vaultDir: string;

  beforeAll(async () => {
    vaultDir = await mkdtemp(join(tmpdir(), "alex-ws-"));
  });

  afterAll(async () => {
    await rm(vaultDir, { recursive: true, force: true });
  });

  it("rejects invalid messages", async () => {
    const config = { ...createDefaultConfig(vaultDir), logLevel: "warn" as const };
    const container = await createContainer(config);
    await initVault(vaultDir, { writer: container.writer });
    const r = await handleWsMessage(container, { op: "nope" });
    expect(r.ok).toBe(false);
  });

  it("search returns ok structure", async () => {
    const config = { ...createDefaultConfig(vaultDir), logLevel: "warn" as const };
    const container = await createContainer(config);
    const r = await handleWsMessage(container, { op: "search", query: "test" });
    expect(r.ok).toBe(true);
  });
});
