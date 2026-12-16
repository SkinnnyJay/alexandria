import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

const DEFAULT_ENTRY = "./index.js";

export interface DiscoveredPlugin {
  dir: string;
  entry: string;
  manifestRaw: unknown;
}

async function readJson(filePath: string): Promise<unknown> {
  const text = await readFile(filePath, "utf-8");
  return JSON.parse(text) as unknown;
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Carried through to loading, which reports it as an invalid manifest. */
function broken(
  dir: string,
  reason: string,
  entry: string = DEFAULT_ENTRY,
): DiscoveredPlugin {
  return { dir, entry, manifestRaw: { __invalid: reason } };
}

function fromManifest(
  dir: string,
  manifestPath: string,
  raw: unknown,
): DiscoveredPlugin {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return broken(dir, `${manifestPath} must contain a JSON object`);
  }
  const record = raw as Record<string, unknown>;
  const entry = typeof record.entry === "string" ? record.entry : DEFAULT_ENTRY;
  const manifestRaw: Record<string, unknown> = { ...record };
  delete manifestRaw.entry;
  return { dir, entry, manifestRaw };
}

function fromPackage(dir: string, raw: unknown): DiscoveredPlugin | undefined {
  if (typeof raw !== "object" || raw === null) return undefined;
  const pkg = raw as Record<string, unknown>;
  if (pkg.alexandriaPlugin !== true) return undefined;

  const entry = typeof pkg.main === "string" ? pkg.main : DEFAULT_ENTRY;
  const { alexandria } = pkg;
  if (typeof alexandria !== "object" || alexandria === null) {
    return broken(
      dir,
      "package.json has alexandriaPlugin:true but missing alexandria manifest object",
      entry,
    );
  }
  return { dir, entry, manifestRaw: alexandria };
}

/** Undefined when the directory does not hold this kind of plugin. */
async function inspect(
  dir: string,
  filename: string,
  describe: (path: string, raw: unknown) => DiscoveredPlugin | undefined,
): Promise<DiscoveredPlugin | undefined> {
  const path = join(dir, filename);
  if (!(await exists(path))) return undefined;
  try {
    return describe(path, await readJson(path));
  } catch {
    return broken(dir, `Failed to parse ${path}`);
  }
}

export async function discoverPlugins(
  dir: string,
): Promise<DiscoveredPlugin[]> {
  const abs = resolve(dir);
  const entries: Dirent[] = await readdir(abs, { withFileTypes: true });
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(abs, entry.name));
  const discovered: DiscoveredPlugin[] = [];
  const claimedDirs = new Set<string>();

  for (const pluginDir of dirs) {
    const found = await inspect(
      pluginDir,
      "alexandria.plugin.json",
      (path, raw) => fromManifest(pluginDir, path, raw),
    );
    if (found === undefined) continue;
    discovered.push(found);
    claimedDirs.add(pluginDir);
  }

  for (const pluginDir of dirs) {
    if (claimedDirs.has(pluginDir)) continue;
    const found = await inspect(pluginDir, "package.json", (_path, raw) =>
      fromPackage(pluginDir, raw),
    );
    if (found !== undefined) discovered.push(found);
  }

  return discovered;
}
