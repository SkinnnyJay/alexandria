import { describe, it, expect } from "vitest";
import { pathToFileURL } from "node:url";
import { resolve, join } from "node:path";
import { isMainModule } from "./is-main.js";

describe("isMainModule", () => {
  const abs = resolve("/tmp/alexandria/apps/cli/dist/index.js");
  const meta = pathToFileURL(abs).href;

  it("matches absolute argv path", () => {
    expect(isMainModule(meta, abs)).toBe(true);
  });

  it("matches relative argv when resolved against cwd", () => {
    const rel = "./dist/index.js";
    const resolvedMeta = pathToFileURL(resolve(rel)).href;
    expect(isMainModule(resolvedMeta, rel)).toBe(true);
  });

  it("matches paths with spaces via URL encoding", () => {
    const spaced = join("/tmp", "my apps", "cli", "index.js");
    const spacedMeta = pathToFileURL(spaced).href;
    expect(spacedMeta).toContain("%20");
    expect(isMainModule(spacedMeta, spaced)).toBe(true);
  });

  it("returns false for a different file", () => {
    expect(isMainModule(meta, resolve("/tmp/other.js"))).toBe(false);
  });

  it("returns false when argv1 is missing", () => {
    expect(isMainModule(meta, undefined)).toBe(false);
    expect(isMainModule(meta, "")).toBe(false);
  });
});
