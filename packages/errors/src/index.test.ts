import { describe, it, expect } from "vitest";
import {
  ok,
  err,
  isOk,
  isErr,
  appError,
  mapResult,
  flatMapResult,
  unwrap,
  errorMessage,
} from "./index.js";

describe("Result<T>", () => {
  it("ok() marks result as successful", () => {
    const r = ok(42);
    expect(r.ok).toBe(true);
    expect(isOk(r)).toBe(true);
    expect(isErr(r)).toBe(false);
    if (r.ok) expect(r.value).toBe(42);
  });

  it("err() marks result as failed", () => {
    const e = appError("INTERNAL_ERROR", "oops");
    const r = err(e);
    expect(r.ok).toBe(false);
    expect(isOk(r)).toBe(false);
    expect(isErr(r)).toBe(true);
    if (!r.ok) expect(r.error.code).toBe("INTERNAL_ERROR");
  });

  it("appError omits details when not provided", () => {
    const e = appError("NOT_IMPLEMENTED", "todo");
    expect(e.details).toBeUndefined();
  });

  it("appError includes details when provided", () => {
    const e = appError("VAULT_NOT_INITIALIZED", "no vault", { path: "/foo" });
    expect(e.details).toEqual({ path: "/foo" });
  });

  it("mapResult transforms value", () => {
    const r = mapResult(ok(5), (v) => v * 2);
    expect(isOk(r) && r.value).toBe(10);
  });

  it("mapResult passes through error", () => {
    const e = appError("INTERNAL_ERROR", "x");
    const r = mapResult(err(e), (v: number) => v * 2);
    expect(isErr(r) && r.error.code).toBe("INTERNAL_ERROR");
  });

  it("flatMapResult chains results", () => {
    const r = flatMapResult(ok(5), (v) => ok(v + 1));
    expect(isOk(r) && r.value).toBe(6);
  });

  it("flatMapResult stops on error", () => {
    const e = appError("VAULT_NOT_INITIALIZED", "missing");
    const r = flatMapResult(err(e), (v: number) => ok(v + 1));
    expect(isErr(r)).toBe(true);
  });

  it("unwrap returns value on ok", () => {
    expect(unwrap(ok("hello"))).toBe("hello");
  });

  it("unwrap throws on err", () => {
    expect(() => unwrap(err(appError("INTERNAL_ERROR", "fail")))).toThrow();
  });
});

describe("errorMessage", () => {
  it("uses the message of an Error", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
  });

  it("stringifies anything else", () => {
    expect(errorMessage("plain")).toBe("plain");
    expect(errorMessage(42)).toBe("42");
    expect(errorMessage(undefined)).toBe("undefined");
  });
});
