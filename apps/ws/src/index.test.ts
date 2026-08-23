import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { WebSocket, WebSocketServer } from "ws";
import { MAX_WS_INFLIGHT_PER_SOCKET } from "@alexandria/contracts";
import { createDefaultConfig } from "@alexandria/config";
import { createContainer } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import { initVault } from "@alexandria/application";
import {
  assertWsBindingAllowed,
  attachWsHandlers,
  handleWsMessage,
  isWsAuthorized,
} from "./index.js";

describe("WS transport handlers", () => {
  let vaultDir: string;
  let container: AlexandriaContainer;

  beforeAll(async () => {
    vaultDir = await mkdtemp(join(tmpdir(), "alex-ws-"));
    const config = {
      ...createDefaultConfig(vaultDir),
      logLevel: "warn" as const,
    };
    container = await createContainer(config);
    await initVault(vaultDir, { writer: container.writer });
  });

  afterAll(async () => {
    await container.close();
    await rm(vaultDir, { recursive: true, force: true });
  });

  it("rejects invalid messages", async () => {
    const r = await handleWsMessage(container, { op: "nope" });
    expect(r.ok).toBe(false);
    const oversized = await handleWsMessage(container, {
      op: "search",
      query: "test",
      topK: 101,
    });
    expect(oversized.ok).toBe(false);
  });

  it("search returns ok structure", async () => {
    const r = await handleWsMessage(container, { op: "search", query: "test" });
    expect(r.ok).toBe(true);
  });

  it("rejects a remote bind unless explicit opt-in and a token are present", () => {
    expect(() =>
      assertWsBindingAllowed({
        HOST: "0.0.0.0",
        PORT: 8787,
        ALEX_ALLOW_REMOTE: false,
      }),
    ).toThrow(
      /Non-loopback bind .* requires ALEX_ALLOW_REMOTE=1 and ALEX_API_TOKEN/,
    );
    expect(() =>
      assertWsBindingAllowed({
        HOST: "0.0.0.0",
        PORT: 8787,
        ALEX_ALLOW_REMOTE: true,
      }),
    ).toThrow(
      /Non-loopback bind .* requires ALEX_ALLOW_REMOTE=1 and ALEX_API_TOKEN/,
    );
  });

  it("allows loopback or explicitly authenticated remote bindings", () => {
    expect(() =>
      assertWsBindingAllowed({
        HOST: "127.0.0.1",
        PORT: 8787,
        ALEX_ALLOW_REMOTE: false,
      }),
    ).not.toThrow();
    expect(() =>
      assertWsBindingAllowed({
        HOST: "0.0.0.0",
        PORT: 8787,
        ALEX_ALLOW_REMOTE: true,
        ALEX_API_TOKEN: "secret",
      }),
    ).not.toThrow();
  });

  it("compares bearer credentials in a length-safe way", () => {
    expect(isWsAuthorized("Bearer secret", "secret")).toBe(true);
    expect(isWsAuthorized("Bearer incorrect", "secret")).toBe(false);
    expect(isWsAuthorized("Bearer x", "secret")).toBe(false);
    expect(isWsAuthorized(undefined, "secret")).toBe(false);
  });

  it("serves a real WebSocket search request", async () => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    attachWsHandlers(wss, container);
    await once(wss, "listening");

    const address = wss.address();
    if (typeof address === "string" || address === null) {
      throw new Error(
        "Expected the test WebSocket server to expose a TCP port",
      );
    }

    const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
    await once(client, "open");
    client.send(JSON.stringify({ op: "search", query: "knowledge", topK: 3 }));

    const [message] = await once(client, "message");
    expect(JSON.parse(String(message))).toMatchObject({ ok: true });

    client.close();
    await once(client, "close");
    await new Promise<void>((resolve, reject) => {
      wss.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it("survives a client that disconnects while its request is in flight", async () => {
    // A regression guard, not a fix demonstration: `ws` discards a send on a
    // closed socket silently, so this passes with or without `safeSend`. It
    // is here to catch a future change that makes the discard fatal.
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    attachWsHandlers(wss, container);
    await once(wss, "listening");

    const address = wss.address();
    if (typeof address === "string" || address === null) {
      throw new Error("Expected a TCP port");
    }

    const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
    await once(client, "open");
    client.send(JSON.stringify({ op: "search", query: "knowledge", topK: 3 }));
    // Tear the socket down before the answer can be written back.
    client.terminate();

    // The server must still be serving.
    const second = new WebSocket(`ws://127.0.0.1:${address.port}`);
    await once(second, "open");
    second.send(JSON.stringify({ op: "search", query: "knowledge", topK: 3 }));
    const [message] = await once(second, "message");
    expect(JSON.parse(String(message))).toMatchObject({ ok: true });

    second.close();
    await once(second, "close");
    await new Promise<void>((resolve, reject) => {
      wss.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it("refuses excess concurrent requests instead of queueing them", async () => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    attachWsHandlers(wss, container);
    await once(wss, "listening");

    const address = wss.address();
    if (typeof address === "string" || address === null) {
      throw new Error("Expected a TCP port");
    }

    const client = new WebSocket(`ws://127.0.0.1:${address.port}`);
    await once(client, "open");

    const replies: unknown[] = [];
    const total = MAX_WS_INFLIGHT_PER_SOCKET * 3;
    const allAnswered = new Promise<void>((resolve) => {
      client.on("message", (data) => {
        replies.push(JSON.parse(String(data)));
        if (replies.length === total) resolve();
      });
    });

    // Written in one burst, so they pile up faster than they are answered.
    for (let i = 0; i < total; i++) {
      client.send(
        JSON.stringify({ op: "search", query: "knowledge", topK: 3 }),
      );
    }
    await allAnswered;

    const refused = replies.filter(
      (r) =>
        typeof r === "object" &&
        r !== null &&
        (r as { error?: string }).error?.startsWith("Too many requests"),
    );
    // Every request is answered — some served, some refused, none dropped.
    expect(replies).toHaveLength(total);
    expect(refused.length).toBeGreaterThan(0);

    client.close();
    await once(client, "close");
    await new Promise<void>((resolve, reject) => {
      wss.close((error) => (error ? reject(error) : resolve()));
    });
  });

  it("rejects unauthenticated WebSocket handshakes when a token is configured", async () => {
    const token = "test-token";
    const wss = new WebSocketServer({
      host: "127.0.0.1",
      port: 0,
      verifyClient: (info, done) =>
        done(
          isWsAuthorized(info.req.headers.authorization, token),
          401,
          "Unauthorized",
        ),
    });
    attachWsHandlers(wss, container);
    await once(wss, "listening");

    const address = wss.address();
    if (typeof address === "string" || address === null) {
      throw new Error(
        "Expected the test WebSocket server to expose a TCP port",
      );
    }
    const url = `ws://127.0.0.1:${address.port}`;

    const denied = new WebSocket(url);
    const deniedClose = new Promise<void>((resolve) =>
      denied.once("close", resolve),
    );
    const [error] = await once(denied, "error");
    expect(String(error)).toContain("Unexpected server response: 401");
    await deniedClose;

    const authorized = new WebSocket(url, {
      headers: { authorization: `Bearer ${token}` },
    });
    await once(authorized, "open");
    authorized.close();
    await once(authorized, "close");
    await new Promise<void>((resolve, reject) => {
      wss.close((error) => (error ? reject(error) : resolve()));
    });
  });
});
