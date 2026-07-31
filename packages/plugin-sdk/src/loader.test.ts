/**
 * Plugin loader tests: temp dir with a tiny mock plugin.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PluginRegistry } from "./registry.js";
import { loadPluginsFromDir } from "./loader.js";

describe("loadPluginsFromDir", () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "alex-plugins-"));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("loads a plugin from alexandria.plugin.json and registers it", async () => {
    const pluginDir = join(root, "mock-plugin");
    await mkdir(pluginDir);

    await writeFile(
      join(pluginDir, "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/mock-plugin",
        version: "1.0.0",
        category: "skill",
        tier: "in-process",
        capabilities: [],
        description: "Tiny mock plugin for loader tests",
        entry: "./plugin.mjs",
      }),
    );

    await writeFile(
      join(pluginDir, "plugin.mjs"),
      `
export default {
  manifest: {
    id: "@test/mock-plugin",
    version: "1.0.0",
    category: "skill",
    tier: "in-process",
    capabilities: [],
    description: "Tiny mock plugin for loader tests",
    hooks: [],
  },
  async onLoad() {
    return { ok: true, value: undefined };
  },
};
`,
    );

    const registry = new PluginRegistry();
    const result = await loadPluginsFromDir(root, registry, {
      policyLevel: "local",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toContain("@test/mock-plugin");
    expect(result.value.errors).toHaveLength(0);
    expect(registry.has("@test/mock-plugin")).toBe(true);
  });

  it("refuses plugins that require network under local policy", async () => {
    const pluginDir = join(root, "net-plugin");
    await mkdir(pluginDir);

    await writeFile(
      join(pluginDir, "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/net-plugin",
        version: "1.0.0",
        category: "source-adapter",
        tier: "in-process",
        capabilities: ["network"],
        description: "Needs network",
        entry: "./plugin.mjs",
      }),
    );

    await writeFile(
      join(pluginDir, "plugin.mjs"),
      `export default { manifest: { id: "@test/net-plugin", version: "1.0.0", category: "source-adapter", tier: "in-process", capabilities: ["network"], description: "Needs network", hooks: [] } };`,
    );

    const registry = new PluginRegistry();
    const result = await loadPluginsFromDir(root, registry, {
      policyLevel: "local",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toHaveLength(0);
    expect(result.value.errors.length).toBeGreaterThan(0);
    expect(registry.has("@test/net-plugin")).toBe(false);
  });

  it("rejects entry paths that escape the plugin directory", async () => {
    const pluginDir = join(root, "escape-plugin");
    await mkdir(pluginDir);

    await writeFile(
      join(pluginDir, "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/escape-plugin",
        version: "1.0.0",
        category: "skill",
        tier: "in-process",
        capabilities: [],
        description: "Tries to escape",
        entry: "../../../evil.mjs",
      }),
    );

    const registry = new PluginRegistry();
    const result = await loadPluginsFromDir(root, registry, {
      policyLevel: "local",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toHaveLength(0);
    expect(result.value.errors.some((e) => e.includes("escapes"))).toBe(true);
    expect(registry.has("@test/escape-plugin")).toBe(false);
  });

  it("rejects tier=worker until worker runtime ships", async () => {
    const pluginDir = join(root, "worker-plugin");
    await mkdir(pluginDir);

    await writeFile(
      join(pluginDir, "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/worker-plugin",
        version: "1.0.0",
        category: "skill",
        tier: "worker",
        capabilities: [],
        description: "Worker tier reserved",
        entry: "./plugin.mjs",
      }),
    );

    await writeFile(
      join(pluginDir, "plugin.mjs"),
      `export default { manifest: { id: "@test/worker-plugin", version: "1.0.0", category: "skill", tier: "worker", capabilities: [], description: "Worker", hooks: [] } };`,
    );

    const registry = new PluginRegistry();
    const result = await loadPluginsFromDir(root, registry, {
      policyLevel: "local",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toHaveLength(0);
    expect(
      result.value.errors.some(
        (e) => e.includes("tier=worker") && e.includes("not implemented"),
      ),
    ).toBe(true);
    expect(registry.has("@test/worker-plugin")).toBe(false);
  });
});
