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
      hooks: [],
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

  it("allows idempotent re-registration", () => {
    const registry = new PluginRegistry();
    const p1 = makePlugin("@test/plugin-a");
    const p2 = makePlugin("@test/plugin-a");
    registry.register(p1);
    const r = registry.register(p2);
    expect(r.ok).toBe(true);
    expect(registry.list()).toHaveLength(1);
  });

  it("returns undefined for unknown plugin", () => {
    const registry = new PluginRegistry();
    expect(registry.get("@unknown/plugin")).toBeUndefined();
  });
});
