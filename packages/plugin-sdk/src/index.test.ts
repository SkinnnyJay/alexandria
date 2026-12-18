import { describe, it, expect } from "vitest";
import { PluginRegistry } from "./registry.js";
import type { Plugin } from "./registry.js";

function makePlugin(id: string): Plugin {
  return {
    manifest: {
      id: id as `@${string}/${string}`,
      version: "1.0.0",
      category: "source-adapter",
      tier: "in-process",
      capabilities: [],
      description: "test plugin",
    },
  };
}

describe("PluginRegistry", () => {
  it("registers and retrieves a plugin", () => {
    const registry = new PluginRegistry();
    const plugin = makePlugin("@test/plugin-a");
    registry.register(plugin);
    expect(registry.has("@test/plugin-a")).toBe(true);
    expect(registry.get("@test/plugin-a")).toBe(plugin);
  });

  it("lists all registered plugins", () => {
    const registry = new PluginRegistry();
    registry.register(makePlugin("@test/plugin-a"));
    registry.register(makePlugin("@test/plugin-b"));
    expect(registry.list()).toHaveLength(2);
  });

  it("rejects a duplicate id and keeps the first plugin", () => {
    const registry = new PluginRegistry();
    const p1 = makePlugin("@test/plugin-a");
    const p2 = makePlugin("@test/plugin-a");
    registry.register(p1);
    const r = registry.register(p2);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.message).toBe(
      "Plugin '@test/plugin-a' is already registered",
    );
    expect(registry.list()).toHaveLength(1);
    expect(registry.get("@test/plugin-a")).toBe(p1);
  });

  it("returns undefined for unknown plugin", () => {
    const registry = new PluginRegistry();
    expect(registry.get("@unknown/plugin")).toBeUndefined();
  });

  it("keeps unloading after a plugin throws and reports the failure", async () => {
    const registry = new PluginRegistry();
    const unloaded: string[] = [];
    registry.register({
      ...makePlugin("@test/first"),
      onUnload: async () => {
        unloaded.push("first");
      },
    });
    registry.register({
      ...makePlugin("@test/second"),
      onUnload: async () => {
        throw new Error("boom");
      },
    });

    const failures = await registry.unloadAll();

    expect(unloaded).toEqual(["first"]);
    expect(failures).toEqual(["@test/second: boom"]);
  });

  it("unloads plugins in reverse registration order and is idempotent", async () => {
    const registry = new PluginRegistry();
    const unloaded: string[] = [];
    registry.register({
      ...makePlugin("@test/first"),
      onUnload: async () => {
        unloaded.push("first");
      },
    });
    registry.register({
      ...makePlugin("@test/second"),
      onUnload: async () => {
        unloaded.push("second");
      },
    });

    await registry.unloadAll();
    await registry.unloadAll();

    expect(unloaded).toEqual(["second", "first"]);
    expect(registry.list()).toHaveLength(0);
  });
});
