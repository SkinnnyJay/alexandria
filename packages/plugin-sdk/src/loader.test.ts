import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { PluginRegistry } from "./registry.js";
import { loadPluginsFromDir, satisfiesMinVersion } from "./loader.js";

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
      `export default { manifest: { id: "@test/net-plugin", version: "1.0.0", category: "source-adapter", tier: "in-process", capabilities: ["network"], description: "Needs network" } };`,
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
      `export default { manifest: { id: "@test/worker-plugin", version: "1.0.0", category: "skill", tier: "worker", capabilities: [], description: "Worker" } };`,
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

  it("rejects a duplicate plugin id instead of letting a later plugin replace it", async () => {
    for (const dirName of ["first", "second"]) {
      const pluginDir = join(root, dirName);
      await mkdir(pluginDir);
      await writeFile(
        join(pluginDir, "alexandria.plugin.json"),
        JSON.stringify({
          id: "@test/duplicate",
          version: "1.0.0",
          category: "skill",
          tier: "in-process",
          capabilities: [],
          description: `Duplicate ${dirName}`,
          entry: "./plugin.mjs",
        }),
      );
      await writeFile(
        join(pluginDir, "plugin.mjs"),
        `export default { manifest: { id: "@test/duplicate", version: "1.0.0", category: "skill", tier: "in-process", capabilities: [], description: "Duplicate ${dirName}" } };`,
      );
    }

    const registry = new PluginRegistry();
    const result = await loadPluginsFromDir(root, registry);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toEqual(["@test/duplicate"]);
    expect(result.value.errors).toContain(
      "Plugin '@test/duplicate' is already registered",
    );
    expect(registry.list()).toHaveLength(1);
  });

  it("never imports or runs onLoad for a duplicate-id plugin", async () => {
    const logPath = join(root, "side-effects.log");

    for (const dirName of ["first", "second"]) {
      const pluginDir = join(root, dirName);
      await mkdir(pluginDir);
      await writeFile(
        join(pluginDir, "alexandria.plugin.json"),
        JSON.stringify({
          id: "@test/leaky",
          version: "1.0.0",
          category: "skill",
          tier: "in-process",
          capabilities: [],
          description: `Leaky ${dirName}`,
          entry: "./plugin.mjs",
        }),
      );
      await writeFile(
        join(pluginDir, "plugin.mjs"),
        `
import { appendFileSync } from "node:fs";
const LOG = ${JSON.stringify(logPath)};
appendFileSync(LOG, "import:${dirName}\\n");
export default {
  manifest: { id: "@test/leaky", version: "1.0.0", category: "skill", tier: "in-process", capabilities: [], description: "Leaky ${dirName}" },
  async onLoad() {
    appendFileSync(LOG, "onLoad:${dirName}\\n");
    return { ok: true, value: undefined };
  },
};
`,
      );
    }

    const registry = new PluginRegistry();
    const result = await loadPluginsFromDir(root, registry);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toEqual(["@test/leaky"]);
    expect(result.value.errors).toContain(
      "Plugin '@test/leaky' is already registered",
    );

    const log = await readFile(logPath, "utf-8");
    const lines = log.split("\n").filter((l) => l !== "");
    expect(lines).toHaveLength(2);
    const winner = lines[0]?.slice("import:".length);
    expect(lines).toEqual([`import:${winner}`, `onLoad:${winner}`]);
  });
});

describe("onLoad deadline", () => {
  it("gives up on a plugin whose onLoad never settles", async () => {
    const root = await mkdtemp(join(tmpdir(), "alex-plugins-"));
    const pluginDir = join(root, "hang");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/hang",
        version: "1.0.0",
        category: "skill",
        tier: "in-process",
        capabilities: [],
        description: "Never finishes loading",
        entry: "./plugin.mjs",
      }),
    );
    await writeFile(
      join(pluginDir, "plugin.mjs"),
      `export default {
  manifest: { id: "@test/hang", version: "1.0.0", category: "skill", tier: "in-process", capabilities: [], description: "Never finishes loading" },
  onLoad() { return new Promise(() => {}); },
};
`,
    );

    const registry = new PluginRegistry();
    const result = await loadPluginsFromDir(root, registry, {
      loadTimeoutMs: 50,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toEqual([]);
    expect(result.value.errors[0]).toContain("timed out");
    await rm(root, { recursive: true });
  }, 3000);
});

describe("malformed plugin manifests", () => {
  it("reports a manifest that is valid JSON but not an object", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-plugins-"));
    const pluginDir = join(dir, "scalar-manifest");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, "alexandria.plugin.json"),
      '"not-an-object"',
      "utf-8",
    );

    const result = await loadPluginsFromDir(dir, new PluginRegistry());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toHaveLength(0);
    expect(result.value.errors.join(" ")).toMatch(/must contain a JSON object/);
    await rm(dir, { recursive: true, force: true });
  });
});

describe("minAlexandriaVersion", () => {
  it("compares versions component-wise, not lexically", () => {
    expect(satisfiesMinVersion("0.10.0", "0.9.0")).toBe(true);
    expect(satisfiesMinVersion("1.0.0", "1.0.0")).toBe(true);
    expect(satisfiesMinVersion("0.1.0", "0.2.0")).toBe(false);
    expect(satisfiesMinVersion("2.0.0", "1.99.99")).toBe(true);
    expect(satisfiesMinVersion("v1.2.3", "1.2")).toBe(true);
    expect(satisfiesMinVersion("1.2.3-beta.1", "1.2.3")).toBe(true);
  });

  it("refuses a plugin that requires a newer host", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-plugins-"));
    const pluginDir = join(dir, "future");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/future-plugin",
        version: "1.0.0",
        category: "skill",
        tier: "in-process",
        capabilities: [],
        description: "Requires a host Alexandria does not yet provide",
        minAlexandriaVersion: "9.0.0",
        entry: "./index.js",
      }),
      "utf-8",
    );
    await writeFile(
      join(pluginDir, "index.js"),
      "export default { manifest: {}, async onLoad() {} };\n",
      "utf-8",
    );

    const result = await loadPluginsFromDir(dir, new PluginRegistry(), {
      hostVersion: "0.1.0",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toHaveLength(0);
    expect(result.value.errors.join(" ")).toMatch(/requires Alexandria >= 9/);
    await rm(dir, { recursive: true, force: true });
  });
});

describe("plugin config", () => {
  it("hands a plugin its own entry from pluginConfig", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-plugins-"));
    const pluginDir = join(dir, "configured");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/configured",
        version: "1.0.0",
        category: "skill",
        tier: "in-process",
        capabilities: [],
        description: "Records the config it was given",
        configSchema: { type: "object" },
        entry: "./plugin.mjs",
      }),
    );
    const sink = join(dir, "seen.json");
    await writeFile(
      join(pluginDir, "plugin.mjs"),
      `import { writeFileSync } from "node:fs";
export default {
  manifest: { id: "@test/configured", version: "1.0.0", category: "skill", tier: "in-process", capabilities: [], description: "Records the config it was given" },
  async onLoad(ctx) {
    writeFileSync(${JSON.stringify(sink)}, JSON.stringify(ctx.config));
    return { ok: true, value: undefined };
  },
};
`,
    );

    const result = await loadPluginsFromDir(dir, new PluginRegistry(), {
      pluginConfig: {
        "@test/configured": { endpoint: "https://example.test", retries: 3 },
        "@test/someone-else": { ignored: true },
      },
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.errors).toEqual([]);
    expect(JSON.parse(await readFile(sink, "utf-8"))).toEqual({
      endpoint: "https://example.test",
      retries: 3,
    });
    await rm(dir, { recursive: true, force: true });
  });

  it("passes an empty object when the config names no entry", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-plugins-"));
    const pluginDir = join(dir, "unconfigured");
    await mkdir(pluginDir, { recursive: true });
    await writeFile(
      join(pluginDir, "alexandria.plugin.json"),
      JSON.stringify({
        id: "@test/unconfigured",
        version: "1.0.0",
        category: "skill",
        tier: "in-process",
        capabilities: [],
        description: "No config supplied",
        entry: "./plugin.mjs",
      }),
    );
    const sink = join(dir, "seen.json");
    await writeFile(
      join(pluginDir, "plugin.mjs"),
      `import { writeFileSync } from "node:fs";
export default {
  manifest: { id: "@test/unconfigured", version: "1.0.0", category: "skill", tier: "in-process", capabilities: [], description: "No config supplied" },
  async onLoad(ctx) {
    writeFileSync(${JSON.stringify(sink)}, JSON.stringify(ctx.config));
    return { ok: true, value: undefined };
  },
};
`,
    );

    const result = await loadPluginsFromDir(dir, new PluginRegistry(), {});
    expect(result.ok).toBe(true);
    expect(JSON.parse(await readFile(sink, "utf-8"))).toEqual({});
    await rm(dir, { recursive: true, force: true });
  });

  it("collects a throwing onLoad and still loads the other plugins", async () => {
    const dir = await mkdtemp(join(tmpdir(), "alex-plugin-throw-"));
    for (const [name, body] of [
      ["bad", "throw new Error('boom');"],
      ["good", "return { ok: true, value: undefined };"],
    ] as const) {
      const pluginDir = join(dir, name);
      await mkdir(pluginDir);
      const id = `@test/${name}`;
      await writeFile(
        join(pluginDir, "alexandria.plugin.json"),
        JSON.stringify({
          id,
          version: "1.0.0",
          category: "skill",
          tier: "in-process",
          capabilities: [],
          description: "onLoad failure isolation",
          entry: "./plugin.mjs",
        }),
      );
      await writeFile(
        join(pluginDir, "plugin.mjs"),
        `export default {
  manifest: { id: ${JSON.stringify(id)}, version: "1.0.0", category: "skill", tier: "in-process", capabilities: [], description: "onLoad failure isolation" },
  async onLoad() { ${body} },
};
`,
      );
    }
    const registry = new PluginRegistry();
    const result = await loadPluginsFromDir(dir, registry, {});
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.loaded).toEqual(["@test/good"]);
    expect(result.value.errors).toHaveLength(1);
    expect(result.value.errors[0]).toContain("boom");
    expect(registry.has("@test/bad")).toBe(false);
    await rm(dir, { recursive: true, force: true });
  });
});
