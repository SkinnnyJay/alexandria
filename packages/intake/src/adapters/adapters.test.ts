import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { err, ok, appError } from "@alexandria/errors";
import { FileAdapter } from "./file-adapter.js";
import { UrlAdapter } from "./url-adapter.js";

describe("source adapters", () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map((dir) => rm(dir, { recursive: true })),
    );
  });

  it("acquires a percent-encoded file URI within the configured root", async () => {
    const root = await mkdtemp(join(tmpdir(), "alex-intake-"));
    directories.push(root);
    const path = join(root, "source with spaces.txt");
    await writeFile(path, " hello\n\nAlexandria ");

    const result = await new FileAdapter({ allowedRoots: [root] }).acquire(
      pathToFileURL(path).href,
    );

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.value.rawText).toBe("hello\n\nAlexandria");
    expect(result.value.metadata).toMatchObject({ filePath: path });
  });

  it("enforces roots and byte limits before accepting a local source", async () => {
    const root = await mkdtemp(join(tmpdir(), "alex-intake-"));
    const outside = await mkdtemp(join(tmpdir(), "alex-outside-"));
    directories.push(root, outside);
    const insidePath = join(root, "large.txt");
    const outsidePath = join(outside, "outside.txt");
    await writeFile(insidePath, "too large");
    await writeFile(outsidePath, "outside");
    const adapter = new FileAdapter({ allowedRoots: [root] });

    const oversized = await adapter.acquire(insidePath, { maxBytes: 3 });
    expect(oversized).toMatchObject({ ok: false });
    if (!oversized.ok) expect(oversized.error.code).toBe("SOURCE_TOO_LARGE");

    const denied = await adapter.acquire(outsidePath);
    expect(denied).toMatchObject({ ok: false });
    if (!denied.ok) {
      expect(denied.error.message).toContain("outside allowlisted roots");
    }
  });

  it("returns a typed failure for malformed file URIs instead of throwing", async () => {
    const adapter = new FileAdapter({ allowedRoots: [process.cwd()] });

    await expect(adapter.acquire("file:///%ZZ")).resolves.toMatchObject({
      ok: false,
    });
  });

  it("normalizes HTML and forwards source-fetch options without changing errors", async () => {
    const fetchText = vi.fn().mockResolvedValue(
      ok({
        text: "<style>.hidden {}</style><h1>Hello &amp; goodbye</h1><script>bad()</script>",
        contentType: "text/html; charset=utf-8",
        finalUrl: "https://example.test/final",
      }),
    );
    const adapter = new UrlAdapter(fetchText);

    const acquired = await adapter.acquire("https://example.test/start", {
      timeoutMs: 50,
      maxBytes: 100,
    });
    expect(acquired).toMatchObject({ ok: true });
    if (!acquired.ok) return;
    expect(acquired.value.rawText).toBe("Hello & goodbye");
    expect(acquired.value.metadata).toEqual({
      contentType: "text/html; charset=utf-8",
      finalUrl: "https://example.test/final",
    });
    expect(fetchText).toHaveBeenCalledWith("https://example.test/start", {
      timeoutMs: 50,
      maxBytes: 100,
    });

    fetchText.mockResolvedValueOnce(
      err(appError("NETWORK_TIMEOUT", "timed out")),
    );
    const failed = await adapter.acquire("https://example.test/timeout");
    expect(failed).toMatchObject({ ok: false });
    if (!failed.ok) expect(failed.error.code).toBe("NETWORK_TIMEOUT");
  });
});

describe("UrlAdapter content-type handling", () => {
  const adapterReturning = (contentType: string, body: string) =>
    new UrlAdapter(async () =>
      ok({ text: body, contentType, finalUrl: "https://example.test/x" }),
    );

  it("refuses a PDF rather than compiling claims from mojibake", async () => {
    const result = await adapterReturning(
      "application/pdf",
      "%PDF-1.7",
    ).acquire("https://example.test/paper.pdf");

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SOURCE_UNSUPPORTED_TYPE");
    expect(result.error.message).toContain("application/pdf");
  });

  it("refuses an image", async () => {
    const result = await adapterReturning("image/png", "PNG").acquire(
      "https://example.test/x.png",
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SOURCE_UNSUPPORTED_TYPE");
  });

  it("accepts the textual types a knowledge base actually ingests", async () => {
    for (const type of [
      "text/plain",
      "text/markdown; charset=utf-8",
      "text/html",
      "application/json",
      "application/xml",
      "application/ld+json",
    ]) {
      const result = await adapterReturning(type, "hello world").acquire(
        "https://example.test/x",
      );
      expect(result.ok, `${type} should be accepted`).toBe(true);
    }
  });
});

describe("FileAdapter structure preservation", () => {
  it("keeps headings, paragraphs and list items intact", async () => {
    const root = await mkdtemp(join(tmpdir(), "alex-intake-"));
    const path = join(root, "doc.md");
    const doc = [
      "# Class 66",
      "",
      "A diesel-electric locomotive.",
      "",
      "## Operators",
      "",
      "- DB Cargo",
      "- Freightliner",
      "",
    ].join("\n");
    await writeFile(path, doc);

    const result = await new FileAdapter({ allowedRoots: [root] }).acquire(
      pathToFileURL(path).href,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const lines = result.value.rawText.split("\n");
    expect(lines[0]).toBe("# Class 66");
    expect(lines).toContain("## Operators");
    expect(lines).toContain("- DB Cargo");
    await rm(root, { recursive: true });
  });

  it("normalises CRLF without flattening the document", async () => {
    const root = await mkdtemp(join(tmpdir(), "alex-intake-"));
    const path = join(root, "crlf.md");
    await writeFile(
      path,
      "# Title\r\n\r\nBody line one.\r\nBody line two.\r\n",
    );

    const result = await new FileAdapter({ allowedRoots: [root] }).acquire(
      pathToFileURL(path).href,
    );
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.rawText).not.toContain("\r");
    expect(result.value.rawText.split("\n")).toEqual([
      "# Title",
      "",
      "Body line one.",
      "Body line two.",
    ]);
    await rm(root, { recursive: true });
  });
});

describe("FileAdapter containment", () => {
  it("refuses a file reached through a symlinked parent directory", async () => {
    const root = await mkdtemp(join(tmpdir(), "alex-intake-root-"));
    const outside = await mkdtemp(join(tmpdir(), "alex-intake-outside-"));
    await writeFile(join(outside, "secret.txt"), "secret");
    await symlink(outside, join(root, "linked"));

    const result = await new FileAdapter({ allowedRoots: [root] }).acquire(
      join(root, "linked", "secret.txt"),
    );

    await rm(root, { recursive: true });
    await rm(outside, { recursive: true });
    expect(result.ok).toBe(false);
  });
});
