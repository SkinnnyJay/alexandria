import { describe, it, expect } from "vitest";
import { computeContentHash } from "./dedup.js";

describe("computeContentHash", () => {
  it("returns a 64-character hex string", () => {
    const hash = computeContentHash("hello world");
    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns the same hash for the same input", () => {
    const input = "some consistent text";
    expect(computeContentHash(input)).toBe(computeContentHash(input));
  });

  it("returns different hashes for different inputs", () => {
    expect(computeContentHash("foo")).not.toBe(computeContentHash("bar"));
  });

  it("handles empty string", () => {
    const hash = computeContentHash("");
    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });
});
