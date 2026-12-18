import { describe, it, expect } from "vitest";
import {
  assertBindingAllowed,
  createAuthFailureLimiter,
  isBearerAuthorized,
  isLoopbackHost,
  isLoopbackOnlyRequest,
  BAD_TOKEN_HINT,
  TOKEN_REQUIRED_HINT,
} from "./transport-guard.js";

describe("isLoopbackHost", () => {
  it.each(["127.0.0.1", "::1", "localhost"])("treats %s as loopback", (h) => {
    expect(isLoopbackHost(h)).toBe(true);
  });

  it.each(["0.0.0.0", "192.168.1.10", "example.com", "::"])(
    "treats %s as remote",
    (h) => {
      expect(isLoopbackHost(h)).toBe(false);
    },
  );
});

describe("assertBindingAllowed", () => {
  it("allows loopback with no token", () => {
    expect(() =>
      assertBindingAllowed({ HOST: "127.0.0.1" }, "HTTP API"),
    ).not.toThrow();
  });

  it("allows a remote bind with both the opt-in and a token", () => {
    expect(() =>
      assertBindingAllowed(
        {
          HOST: "0.0.0.0",
          ALEX_ALLOW_REMOTE: true,
          ALEX_API_TOKEN: "t".repeat(32),
        },
        "HTTP API",
      ),
    ).not.toThrow();
  });

  it("rejects a short token on a remote bind but not on loopback", () => {
    expect(() =>
      assertBindingAllowed(
        { HOST: "0.0.0.0", ALEX_ALLOW_REMOTE: true, ALEX_API_TOKEN: "short" },
        "HTTP API",
      ),
    ).toThrow(/at least 32/);
    expect(() =>
      assertBindingAllowed(
        { HOST: "127.0.0.1", ALEX_API_TOKEN: "short" },
        "HTTP API",
      ),
    ).not.toThrow();
  });

  it("rejects a remote bind with the opt-in but no token", () => {
    expect(() =>
      assertBindingAllowed(
        { HOST: "0.0.0.0", ALEX_ALLOW_REMOTE: true },
        "HTTP API",
      ),
    ).toThrow(/ALEX_API_TOKEN/);
  });

  it("rejects a remote bind with a token but no opt-in", () => {
    expect(() =>
      assertBindingAllowed(
        { HOST: "0.0.0.0", ALEX_API_TOKEN: "t" },
        "WebSocket",
      ),
    ).toThrow(/ALEX_ALLOW_REMOTE/);
  });

  it("names the host and transport so the operator can act on it", () => {
    expect(() =>
      assertBindingAllowed({ HOST: "10.0.0.5" }, "WebSocket"),
    ).toThrow(/10\.0\.0\.5.*WebSocket/);
  });
});

describe("isBearerAuthorized", () => {
  it("accepts the exact credential", () => {
    expect(isBearerAuthorized("Bearer secret", "secret")).toBe(true);
  });

  it("rejects a wrong token of the same length", () => {
    expect(isBearerAuthorized("Bearer secrXt", "secret")).toBe(false);
  });

  it("rejects a missing header", () => {
    expect(isBearerAuthorized(undefined, "secret")).toBe(false);
  });

  it("rejects a correct prefix that is truncated", () => {
    expect(isBearerAuthorized("Bearer secre", "secret")).toBe(false);
  });

  it("rejects a token that merely starts with the right value", () => {
    expect(isBearerAuthorized("Bearer secretextra", "secret")).toBe(false);
  });

  it("rejects the raw token without the Bearer scheme", () => {
    expect(isBearerAuthorized("secret", "secret")).toBe(false);
  });
});

describe("isLoopbackOnlyRequest", () => {
  it.each([
    {},
    { host: "localhost:3000" },
    { host: "127.0.0.1" },
    { host: "[::1]:8080" },
  ])("accepts a local client: %j", (headers) => {
    expect(isLoopbackOnlyRequest(headers)).toBe(true);
  });

  it.each([
    { origin: "https://evil.example", host: "localhost:3000" },
    { host: "rebind.evil.example:3000" },
    { secFetchSite: "cross-site" },
  ])("rejects a browser or rebinding request: %j", (headers) => {
    expect(isLoopbackOnlyRequest(headers)).toBe(false);
  });
});

describe("createAuthFailureLimiter", () => {
  it("blocks a client after too many failures, per client, until the window passes", () => {
    let now = 0;
    const limiter = createAuthFailureLimiter(3, 1000, () => now);
    for (let i = 0; i < 3; i++) limiter.recordFailure("1.1.1.1");
    expect(limiter.isBlocked("1.1.1.1")).toBe(true);
    expect(limiter.isBlocked("2.2.2.2")).toBe(false);
    now = 1001;
    expect(limiter.isBlocked("1.1.1.1")).toBe(false);
  });
});

describe("token hints", () => {
  it("tell the client how to supply the token", () => {
    expect(TOKEN_REQUIRED_HINT).toContain("ALEX_API_TOKEN");
    expect(TOKEN_REQUIRED_HINT).toContain("Authorization: Bearer");
    expect(BAD_TOKEN_HINT).toContain("Authorization: Bearer");
  });
});
