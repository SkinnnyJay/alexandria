import { describe, it, expect } from "vitest";
import { estimateCost } from "./vercel-adapter.js";

describe("estimateCost", () => {
  it("uses known model table", () => {
    const cost = estimateCost("claude-sonnet-4-5", 1_000_000, 0);
    expect(cost).toBe(3.0);
  });

  it("uses fallback for unknown models", () => {
    const cost = estimateCost("my-custom-model", 1_000_000, 0, 5);
    expect(cost).toBe(5);
  });

  it("returns NaN for unknown models without fallback (never $0)", () => {
    const cost = estimateCost("my-custom-model", 1_000_000, 1_000_000);
    expect(Number.isNaN(cost)).toBe(true);
    expect(cost).not.toBe(0);
  });
});
