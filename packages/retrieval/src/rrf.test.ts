import { describe, it, expect } from "vitest";
import { rrfScore, fuseRankedLists } from "./rrf.js";

describe("rrfScore", () => {
  it("decreases as rank increases", () => {
    expect(rrfScore(1)).toBeGreaterThan(rrfScore(2));
    expect(rrfScore(2)).toBeGreaterThan(rrfScore(3));
  });

  it("uses k=60 by default", () => {
    expect(rrfScore(1)).toBeCloseTo(1 / 61);
    expect(rrfScore(10)).toBeCloseTo(1 / 70);
  });

  it("respects custom k", () => {
    expect(rrfScore(1, 0)).toBe(1);
    expect(rrfScore(1, 10)).toBeCloseTo(1 / 11);
  });
});

describe("fuseRankedLists", () => {
  it("merges items from both lists", () => {
    const lexical = [
      { id: "a", rank: 1 },
      { id: "b", rank: 2 },
    ];
    const vector = [
      { id: "b", rank: 1 },
      { id: "c", rank: 2 },
    ];
    const scores = fuseRankedLists(lexical, vector, 0.5);
    expect(scores.has("a")).toBe(true);
    expect(scores.has("b")).toBe(true);
    expect(scores.has("c")).toBe(true);
  });

  it("items only in lexical list use vector fallback rank", () => {
    const lexical = [{ id: "a", rank: 1 }];
    const vector: { id: string; rank: number }[] = [];
    const scores = fuseRankedLists(lexical, vector, 0.5);
    // vector fallback rank = 0 + 1 = 1, same as lexical rank
    const aScore = scores.get("a");
    expect(aScore).toBeDefined();
    const expected = 0.5 * rrfScore(1) + 0.5 * rrfScore(1);
    expect(aScore ?? 0).toBeCloseTo(expected);
  });

  it("items only in vector list use lexical fallback rank", () => {
    const lexical: { id: string; rank: number }[] = [];
    const vector = [{ id: "b", rank: 1 }];
    const scores = fuseRankedLists(lexical, vector, 0.5);
    const bScore = scores.get("b");
    expect(bScore).toBeDefined();
    const expected = 0.5 * rrfScore(1) + 0.5 * rrfScore(1);
    expect(bScore ?? 0).toBeCloseTo(expected);
  });

  it("vectorWeight=0 uses only lexical scores", () => {
    const lexical = [
      { id: "a", rank: 1 },
      { id: "b", rank: 2 },
    ];
    const vector = [
      { id: "b", rank: 1 },
      { id: "a", rank: 2 },
    ];
    const scores = fuseRankedLists(lexical, vector, 0);
    // With weight=0, only lexical matters → a should score higher than b
    const aScore = scores.get("a");
    const bScore = scores.get("b");
    expect(aScore).toBeDefined();
    expect(bScore).toBeDefined();
    expect(aScore ?? 0).toBeGreaterThan(bScore ?? 0);
  });

  it("vectorWeight=1 uses only vector scores", () => {
    const lexical = [
      { id: "a", rank: 1 },
      { id: "b", rank: 2 },
    ];
    const vector = [
      { id: "b", rank: 1 },
      { id: "a", rank: 2 },
    ];
    const scores = fuseRankedLists(lexical, vector, 1);
    // With weight=1, only vector matters → b should score higher than a
    const bScore = scores.get("b");
    const aScore = scores.get("a");
    expect(bScore).toBeDefined();
    expect(aScore).toBeDefined();
    expect(bScore ?? 0).toBeGreaterThan(aScore ?? 0);
  });

  it("item in both lists gets combined score", () => {
    const lexical = [{ id: "x", rank: 1 }];
    const vector = [{ id: "x", rank: 1 }];
    const scores = fuseRankedLists(lexical, vector, 0.5);
    const expected = 0.5 * rrfScore(1) + 0.5 * rrfScore(1);
    const xScore = scores.get("x");
    expect(xScore).toBeDefined();
    expect(xScore ?? 0).toBeCloseTo(expected);
  });
});
