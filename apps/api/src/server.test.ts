import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createContainer } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { initVault } from "@alexandria/application";
import { createDefaultConfig } from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";
import { createApp, isBearerAuthorized } from "./server.js";

function makeConfig(vaultPath: string): AlexandriaConfig {
  return {
    ...createDefaultConfig(vaultPath),
    vault: {
      ...createDefaultConfig(vaultPath).vault,
      authorName: "Test",
      authorEmail: "test@example.com",
    },
    logLevel: "warn",
  };
}

describe("HTTP API", () => {
  let vaultDir: string;
  let app: ReturnType<typeof createApp>;
  let tokened: ReturnType<typeof createApp>;
  const TOKEN = "t".repeat(32);
  const bearer = { authorization: `Bearer ${TOKEN}` };
  let container: AlexandriaContainer;

  beforeAll(async () => {
    vaultDir = await mkdtemp(join(tmpdir(), "alex-api-"));
    const config = makeConfig(vaultDir);
    container = await createContainer(config);
    const init = await initVault(vaultDir, { writer: container.writer });
    expect(init.ok).toBe(true);
    app = createApp(container, config);
    tokened = createApp(container, config, { apiToken: TOKEN });
  });

  afterAll(async () => {
    await container.close();
    await rm(vaultDir, { recursive: true });
  });

  it("GET /health returns ok", async () => {
    const res = await app.request("/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("GET /search on empty vault returns zero hits", async () => {
    const res = await app.request("/search?q=anything&topK=5");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { hits: unknown[] };
    expect(Array.isArray(body.hits)).toBe(true);
    expect(body.hits).toHaveLength(0);
  });

  it("proves the public HTTP workflow: intake, approve+commit, then search", async () => {
    const sourcePath = join(vaultDir, "http-workflow.txt");
    await writeFile(
      sourcePath,
      "Alexandria makes Git-backed knowledge searchable for AI agents.",
    );

    const intake = await app.request("/intake", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ uri: sourcePath, trust: "standard" }),
    });
    expect(intake.status).toBe(201);
    const staged = (await intake.json()) as { id: string; state: string };
    expect(staged.id).toMatch(/^kp_/);
    expect(staged.state).toBe("staged");

    const tokenless = await app.request(`/patches/${staged.id}/approve`, {
      method: "POST",
    });
    expect(tokenless.status).toBe(403);
    expect(JSON.stringify(await tokenless.json())).toContain("ALEX_API_TOKEN");
    const tokenlessReject = await app.request(`/patches/${staged.id}/reject`, {
      method: "POST",
    });
    expect(tokenlessReject.status).toBe(403);

    const approval = await tokened.request(`/patches/${staged.id}/approve`, {
      method: "POST",
      headers: bearer,
    });
    expect(approval.status).toBe(200);
    expect(await approval.json()).toMatchObject({
      approved: true,
      committed: true,
    });

    const search = await app.request("/search?q=Git-backed%20knowledge&topK=5");
    expect(search.status).toBe(200);
    const result = (await search.json()) as { hits: Array<{ title: string }> };
    expect(result.hits.length).toBeGreaterThan(0);
  });

  it("rejects malformed requests and enforces bearer authentication", async () => {
    const invalidSearch = await app.request("/search?q=x&topK=not-a-number");
    expect(invalidSearch.status).toBe(400);
    const decimalTopK = await app.request("/search?q=x&topK=1.5");
    expect(decimalTopK.status).toBe(400);
    const trailingTextTopK = await app.request("/search?q=x&topK=1junk");
    expect(trailingTextTopK.status).toBe(400);
    const tooLargeTopK = await app.request("/search?q=x&topK=101");
    expect(tooLargeTopK.status).toBe(400);
    const blankQuery = await app.request("/search?q=%20%20%20");
    expect(blankQuery.status).toBe(400);

    const secured = createApp(container, makeConfig(vaultDir), {
      apiToken: "test-token",
    });
    const unauthorized = await secured.request("/search?q=x");
    expect(unauthorized.status).toBe(401);
    expect(JSON.stringify(await unauthorized.json())).toContain(
      "Authorization: Bearer",
    );
    const health = await secured.request("/health");
    expect(health.status).toBe(200);
    expect(isBearerAuthorized("Bearer test-token", "test-token")).toBe(true);
    expect(isBearerAuthorized("Bearer wrong-token", "test-token")).toBe(false);
    expect(isBearerAuthorized("Bearer x", "test-token")).toBe(false);
    expect(isBearerAuthorized(undefined, "test-token")).toBe(false);
  });

  it("refuses a cross-site request that carries no Origin when no token is set", async () => {
    const res = await app.request("/search?q=x", {
      headers: { "sec-fetch-site": "cross-site" },
    });
    expect(res.status).toBe(403);
  });

  it("rejects an oversized request body", async () => {
    const res = await app.request("/intake", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "x".repeat(1_048_577),
    });
    expect(res.status).toBe(413);
  });

  it("answers 429 once a client has failed authentication too often", async () => {
    const secured = createApp(container, makeConfig(vaultDir), {
      apiToken: "t".repeat(32),
    });
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await secured.request("/search?q=x")).status);
    }
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses[11]).toBe(429);
  });

  it("refuses browser and DNS-rebinding requests when no token is set", async () => {
    const crossOrigin = await app.request("/intake", {
      method: "POST",
      headers: {
        "content-type": "text/plain",
        origin: "https://evil.example",
      },
      body: "{}",
    });
    expect(crossOrigin.status).toBe(403);
    const hint = JSON.stringify(await crossOrigin.json());
    expect(hint).toContain("ALEX_API_TOKEN");
    expect(hint).toContain("docs/transports.md#api-token");
    const rebinding = await app.request("/search?q=x", {
      headers: { host: "rebind.evil.example:3000" },
    });
    expect(rebinding.status).toBe(403);
    const local = await app.request("/search?q=x", {
      headers: { host: "127.0.0.1:3000" },
    });
    expect(local.status).toBe(200);
  });

  it("rejects a librarian dryRun that is not a boolean", async () => {
    const bodies = [
      JSON.stringify({ dryRun: "true" }),
      JSON.stringify({ dryRun: 1 }),
      "null",
      JSON.stringify([{ dryRun: true }]),
      '{"dryRun": true,}',
    ];
    for (const body of bodies) {
      const response = await app.request("/librarian/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      expect(response.status).toBe(400);
    }
  });

  it("answers from committed context, runs a dry librarian pass, and rejects a staged patch", async () => {
    const answer = await app.request("/answer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question: "What is Alexandria searchable with?" }),
    });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toMatchObject({ mode: "extractive" });

    const librarian = await app.request("/librarian/run", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dryRun: true, maxCandidates: 5 }),
    });
    expect(librarian.status).toBe(200);
    expect(await librarian.json()).toMatchObject({ patchesSaved: 0 });

    const sourcePath = join(vaultDir, "rejected-workflow.txt");
    await writeFile(
      sourcePath,
      "This source should be rejected before commit.",
    );
    const intake = await app.request("/intake", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ uri: sourcePath }),
    });
    expect(intake.status).toBe(201);
    const staged = (await intake.json()) as { id: string };

    const rejection = await tokened.request(`/patches/${staged.id}/reject`, {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer },
      body: JSON.stringify({ reason: "not relevant" }),
    });
    expect(rejection.status).toBe(200);
    expect(await rejection.json()).toMatchObject({ outcome: "rejected" });
  });
});
