import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  normalizePath,
  resolveContainedPath,
  validateVaultPath,
} from "./path-policy.js";

describe("vault path policy", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(
      roots.splice(0).map((root) => rm(root, { recursive: true })),
    );
  });

  it("normalizes user input but rejects traversal and absolute paths", () => {
    expect(normalizePath("  \\pages\\topic.md  ")).toBe("pages/topic.md");
    expect(validateVaultPath("../secret.md").ok).toBe(false);
    expect(validateVaultPath("/etc/passwd").ok).toBe(false);
  });

  it("resolves a normal path only inside the vault", async () => {
    const vault = await mkdtemp(join(tmpdir(), "alex-vault-policy-"));
    roots.push(vault);

    const result = resolveContainedPath(vault, "pages/topic.md");

    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.value).toMatch(/\/pages\/topic\.md$/);
  });

  it("blocks an existing symlink that escapes the vault", async () => {
    const vault = await mkdtemp(join(tmpdir(), "alex-vault-policy-"));
    const outside = await mkdtemp(join(tmpdir(), "alex-outside-policy-"));
    roots.push(vault, outside);
    const target = join(outside, "secret.md");
    await writeFile(target, "secret");
    await symlink(target, join(vault, "escape.md"));

    const result = resolveContainedPath(vault, "escape.md");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VAULT_PATH_VIOLATION");
  });

  it("blocks a dangling symlink, which a write would follow out of the vault", async () => {
    const vault = await mkdtemp(join(tmpdir(), "alex-vault-policy-"));
    const outside = await mkdtemp(join(tmpdir(), "alex-outside-policy-"));
    roots.push(vault, outside);
    await symlink(join(outside, "not-yet.md"), join(vault, "dangling.md"));

    const result = resolveContainedPath(vault, "dangling.md");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VAULT_PATH_VIOLATION");
  });

  it("blocks a regular file underneath a symlinked directory", async () => {
    const vault = await mkdtemp(join(tmpdir(), "alex-vault-policy-"));
    const outside = await mkdtemp(join(tmpdir(), "alex-outside-policy-"));
    roots.push(vault, outside);
    await writeFile(join(outside, "topic.md"), "secret");
    await symlink(outside, join(vault, "pages"));

    const result = resolveContainedPath(vault, "pages/topic.md");

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("VAULT_PATH_VIOLATION");
  });

  it("allows a symlink whose target stays inside the vault", async () => {
    const vault = await mkdtemp(join(tmpdir(), "alex-vault-policy-"));
    roots.push(vault);
    await writeFile(join(vault, "real.md"), "content");
    await symlink(join(vault, "real.md"), join(vault, "alias.md"));

    const result = resolveContainedPath(vault, "alias.md");

    expect(result).toMatchObject({ ok: true });
    if (result.ok)
      expect(result.value).toBe(join(await realpath(vault), "alias.md"));
  });

  it("allows a nested path whose directories do not exist yet", async () => {
    const vault = await mkdtemp(join(tmpdir(), "alex-vault-policy-"));
    roots.push(vault);

    const result = resolveContainedPath(vault, "a/b/c.md");

    expect(result).toMatchObject({ ok: true });
    if (result.ok)
      expect(result.value).toBe(join(await realpath(vault), "a/b/c.md"));
  });

  it("resolves the vault root itself", async () => {
    const vault = await mkdtemp(join(tmpdir(), "alex-vault-policy-"));
    roots.push(vault);

    const result = resolveContainedPath(vault, ".");

    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.value).toBe(await realpath(vault));
  });
});
