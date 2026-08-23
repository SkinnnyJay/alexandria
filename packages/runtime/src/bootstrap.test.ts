import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDefaultConfig } from "@alexandria/config";
import { createContainer } from "./bootstrap.js";

describe("createContainer lifecycle", () => {
  const vaults: string[] = [];

  afterEach(async () => {
    await Promise.all(
      vaults.splice(0).map((vault) => rm(vault, { recursive: true })),
    );
  });

  it("closes shared SQLite resources and plugin hooks exactly once", async () => {
    const vault = await mkdtemp(join(tmpdir(), "alex-runtime-"));
    vaults.push(vault);
    const container = await createContainer({
      ...createDefaultConfig(vault),
      logLevel: "error",
    });

    await expect(container.close()).resolves.toBeUndefined();
    await expect(container.close()).resolves.toBeUndefined();
  });

  it("unloads already-loaded plugins when strict plugin bootstrap fails", async () => {
    const vault = await mkdtemp(join(tmpdir(), "alex-runtime-"));
    vaults.push(vault);
    const pluginsDir = join(vault, "plugins");
    const marker = join(vault, "unloaded.txt");
    await mkdir(join(pluginsDir, "a-valid"), { recursive: true });
    await mkdir(join(pluginsDir, "b-denied"), { recursive: true });
    await writeFile(
      join(pluginsDir, "a-valid", "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/valid",
        version: "1.0.0",
        category: "skill",
        tier: "in-process",
        capabilities: [],
        description: "Valid plugin",
        entry: "./plugin.mjs",
      }),
    );
    await writeFile(
      join(pluginsDir, "a-valid", "plugin.mjs"),
      `import { writeFile } from "node:fs/promises";
export default {
  manifest: { id: "@test/valid", version: "1.0.0", category: "skill", tier: "in-process", capabilities: [], description: "Valid plugin" },
  async onUnload() { await writeFile(${JSON.stringify(marker)}, "unloaded"); },
};`,
    );
    await writeFile(
      join(pluginsDir, "b-denied", "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/denied",
        version: "1.0.0",
        category: "skill",
        tier: "in-process",
        capabilities: ["network"],
        description: "Denied under local policy",
        entry: "./plugin.mjs",
      }),
    );

    await expect(
      createContainer({
        ...createDefaultConfig(vault),
        logLevel: "error",
        pluginsDir,
        pluginsStrict: true,
      }),
    ).rejects.toThrow("pluginsStrict");
    await expect(readFile(marker, "utf-8")).resolves.toBe("unloaded");
  });
});
