import { describe, it, expect } from "vitest";
import { runEvalSuite, checkCiGate } from "./harness.js";
import type { EvalSuiteDefinition } from "./harness.js";

function makeSimpleSuite(passed: boolean): EvalSuiteDefinition<number, number> {
  return {
    name: "test-suite",
    suite: "custom",
    cases: [
      { id: "case-0", input: 1, expected: 2 },
      { id: "case-1", input: 2, expected: 4 },
    ],
    run: async (n) => n * (passed ? 2 : 1),
    judge: async (_input, actual, expected) => ({
      accuracy: actual === expected ? 1 : 0,
    }),
    thresholds: { accuracy: 0.8 },
  };
}

describe("runEvalSuite", () => {
  it("aggregates metrics across cases", async () => {
    const result = await runEvalSuite(makeSimpleSuite(true));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.metrics).toHaveLength(1);
      expect(result.value.metrics[0]?.name).toBe("accuracy");
      expect(result.value.metrics[0]?.value).toBe(1);
      expect(result.value.passed).toBe(true);
    }
  });

  it("fails when metrics fall below threshold", async () => {
    const result = await runEvalSuite(makeSimpleSuite(false));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.passed).toBe(false);
      expect(result.value.metrics[0]?.value).toBe(0);
    }
  });

  it("returns error for empty cases", async () => {
    const suite: EvalSuiteDefinition<number, number> = {
      ...makeSimpleSuite(true),
      cases: [],
    };
    const result = await runEvalSuite(suite);
    expect(result.ok).toBe(false);
  });

  it("records durationMs", async () => {
    const result = await runEvalSuite(makeSimpleSuite(true));
    if (result.ok) {
      expect(result.value.durationMs).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("checkCiGate", () => {
  it("returns true when all suites pass", async () => {
    const r = await runEvalSuite(makeSimpleSuite(true));
    if (!r.ok) throw new Error("unexpected");
    expect(checkCiGate([r.value])).toBe(true);
  });

  it("returns false when any suite fails", async () => {
    const r = await runEvalSuite(makeSimpleSuite(false));
    if (!r.ok) throw new Error("unexpected");
    expect(checkCiGate([r.value])).toBe(false);
  });
});
