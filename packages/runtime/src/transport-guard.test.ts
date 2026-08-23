import { describe, it, expect } from "vitest";
import {
  assertBindingAllowed,
  isBearerAuthorized,
  isLoopbackHost,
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
        { HOST: "0.0.0.0", ALEX_ALLOW_REMOTE: true, ALEX_API_TOKEN: "t" },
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
