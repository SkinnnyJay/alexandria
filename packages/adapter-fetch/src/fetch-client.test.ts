import { createServer } from "node:http";
import type { RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ok } from "@alexandria/errors";
import type * as SsrfGuard from "./ssrf-guard.js";

vi.mock("./ssrf-guard.js", async (importOriginal) => {
  const actual = await importOriginal<typeof SsrfGuard>();
  return {
    ...actual,
    resolvePublicAddresses: async (url: string) => {
      const parsed = new URL(url);
      return ok({
        url,
        hostname: parsed.hostname,
        pinnedIp: "127.0.0.1",
        publicAddresses: ["127.0.0.1"],
      });
    },
  };
});

import { fetchText } from "./fetch-client.js";

describe("fetchText", () => {
  const servers: ReturnType<typeof createServer>[] = [];

  afterEach(async () => {
    await Promise.all(
      servers
        .splice(0)
        .map(
          (server) =>
            new Promise<void>((resolve) => server.close(() => resolve())),
        ),
    );
  });

  async function startServer(handler: RequestListener): Promise<number> {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    return (server.address() as AddressInfo).port;
  }

  it("rejects an oversized Content-Length before buffering the response body", async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(200, {
        "content-length": "1048576",
        "content-type": "text/plain",
      });
      res.end("small prefix");
    });

    const result = await fetchText(`http://source.test:${port}/`, {
      maxBytes: 16,
      timeoutMs: 2_000,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("SOURCE_TOO_LARGE");
  });

  it("stops a streamed response once its actual body exceeds the limit", async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("first chunk");
      res.end(" second chunk");
    });

    const result = await fetchText(`http://source.test:${port}/`, {
      maxBytes: 12,
      timeoutMs: 2_000,
    });

    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error.code).toBe("SOURCE_TOO_LARGE");
  });

  it("re-resolves and follows a relative redirect to return the final URL", async () => {
    const port = await startServer((req, res) => {
      if (req.url === "/start") {
        res.writeHead(302, { location: "/final" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/markdown" });
      res.end("# Final source");
    });

    const result = await fetchText(`http://source.test:${port}/start`, {
      timeoutMs: 2_000,
    });

    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.value).toEqual({
      text: "# Final source",
      contentType: "text/markdown",
      finalUrl: `http://source.test:${port}/final`,
    });
  });

  it("returns a clear error for malformed redirect responses", async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(302);
      res.end();
    });

    const result = await fetchText(`http://source.test:${port}/`, {
      timeoutMs: 2_000,
    });

    expect(result).toMatchObject({ ok: false });
    if (!result.ok) {
      expect(result.error.message).toContain("Redirect with no Location");
    }
  });
});
