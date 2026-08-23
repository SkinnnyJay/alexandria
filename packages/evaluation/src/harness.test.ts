import { describe, it, expect } from "vitest";
import { evalResultPassed } from "@alexandria/contracts";
import { runEvalSuite, checkCiGate } from "./harness.js";
import { runRetrievalGate } from "./retrieval-gate.js";
import type { EvalSuiteDefinition, MetricThreshold } from "./harness.js";

/** Suite reporting a single fixed metric value under a given threshold. */
function makeMetricSuite(
  value: number,
  threshold?: MetricThreshold,
): EvalSuiteDefinition<number, number> {
  return {
    name: "metric-suite",
    suite: "custom",
    cases: [{ id: "case-0", input: 1 }],
    run: async (n) => n,
    judge: async () => ({ latency_ms: value }),
    ...(threshold !== undefined
      ? { thresholds: { latency_ms: threshold } }
      : {}),
  };
}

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

  it("fails an at-most metric whose value exceeds the threshold", async () => {
    const result = await runEvalSuite(
      makeMetricSuite(120, { value: 100, direction: "at-most" }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.metrics[0]?.gate).toEqual({
      threshold: 100,
      direction: "at-most",
      passed: false,
    });
    expect(result.value.passed).toBe(false);
    expect(checkCiGate([result.value])).toBe(false);
  });

  it("passes an at-most metric whose value is within the threshold", async () => {
    const result = await runEvalSuite(
      makeMetricSuite(80, { value: 100, direction: "at-most" }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.metrics[0]?.gate?.passed).toBe(true);
    expect(result.value.passed).toBe(true);
    expect(checkCiGate([result.value])).toBe(true);
  });

  it("treats a bare number threshold as at-least", async () => {
    const below = await runEvalSuite(makeMetricSuite(0.4, 0.8));
    const above = await runEvalSuite(makeMetricSuite(0.9, 0.8));
    if (!below.ok || !above.ok) throw new Error("unexpected");
    expect(below.value.metrics[0]?.gate).toEqual({
      threshold: 0.8,
      direction: "at-least",
      passed: false,
    });
    expect(below.value.passed).toBe(false);
    expect(above.value.metrics[0]?.gate?.passed).toBe(true);
    expect(above.value.passed).toBe(true);
  });

  it("never fails the gate for an ungated metric", async () => {
    const result = await runEvalSuite(makeMetricSuite(999));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.metrics[0]?.gate).toBeUndefined();
    expect(result.value.passed).toBe(true);
    expect(checkCiGate([result.value])).toBe(true);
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

  it("agrees with evalResultPassed on the same metrics", async () => {
    const runs = await Promise.all([
      runEvalSuite(makeSimpleSuite(true)),
      runEvalSuite(makeSimpleSuite(false)),
      runEvalSuite(makeMetricSuite(120, { value: 100, direction: "at-most" })),
      runEvalSuite(makeMetricSuite(80, { value: 100, direction: "at-most" })),
      runEvalSuite(makeMetricSuite(999)),
    ]);

    for (const run of runs) {
      if (!run.ok) throw new Error("unexpected");
      const derived = evalResultPassed(run.value.metrics);
      expect(derived).toBe(run.value.passed);
      expect(checkCiGate([run.value])).toBe(derived);
    }
  });
});

describe("a suite where every case fails", () => {
  it("does not report a pass when nothing could be measured", async () => {
    const result = await runEvalSuite({
      name: "broken",
      suite: "custom",
      cases: [
        { id: "a", input: 1, expected: 1 },
        { id: "b", input: 2, expected: 2 },
      ],
      run: async () => {
        throw new Error("retrieval is down");
      },
      judge: async () => ({ accuracy: 1 }),
      thresholds: { accuracy: 0.9 },
    });

    // Every case threw, so there is no evidence of anything. Reporting
    // `passed: true` here would turn a broken retrieval stack into a green CI.
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toMatch(/no metrics/i);
  });
});

describe("a suite where some cases fail", () => {
  const partiallyBroken = (): EvalSuiteDefinition<number, number> => ({
    name: "half-broken",
    suite: "custom",
    cases: [
      { id: "ok", input: 1, expected: 1 },
      { id: "boom", input: 2, expected: 2 },
    ],
    run: async (input) => {
      if (input === 2) throw new Error("retrieval is down");
      return input;
    },
    judge: async () => ({ accuracy: 1 }),
    thresholds: { accuracy: 0.9 },
  });

  it("counts the failures instead of averaging over the survivors", async () => {
    const result = await runEvalSuite(partiallyBroken());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.casesFailed).toBe(1);
    // The one surviving case scored a perfect 1.0; reporting that as a pass
    // would hide that half the suite never ran.
    expect(result.value.metrics[0]?.value).toBe(1);
    expect(result.value.passed).toBe(false);
  });

  it("fails the CI gate on a case failure, not just a bad score", async () => {
    const result = await runEvalSuite(partiallyBroken());
    if (!result.ok) throw new Error("expected ok");
    expect(checkCiGate([result.value])).toBe(false);
  });
});

describe("runRetrievalGate", () => {
  const cases = [
    { query: "git", relevantPaths: ["concepts/git.md"] },
    { query: "sqlite", relevantPaths: ["concepts/sqlite.md"] },
  ];

  const found = (query: string, path: string) => ({
    query,
    hits: [
      {
        pageId: "pg_01JQZX9K7Y8M4N2P5R6T7V8W9X",
        vaultPath: path,
        title: path,
        excerpt: "",
        score: 1,
        tags: [],
        sourceIds: [],
      },
    ],
    totalFound: 1,
    durationMs: 1,
    usedVector: false,
  });

  it("passes when retrieval finds the relevant pages", async () => {
    const result = await runRetrievalGate(cases, async (q) =>
      found(q.query, `concepts/${q.query}.md`),
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.passed).toBe(true);
    expect(result.value.report.suite).toBe("retrieval");
  });

  it("fails the gate when retrieval returns nothing relevant", async () => {
    const result = await runRetrievalGate(cases, async (q) =>
      found(q.query, "concepts/unrelated.md"),
    );

    if (!result.ok) throw new Error("expected ok");
    expect(result.value.passed).toBe(false);
  });

  it("stamps the commit the evaluation ran against", async () => {
    const sha = "b".repeat(40);
    const result = await runRetrievalGate(
      cases,
      async (q) => found(q.query, `concepts/${q.query}.md`),
      { commitSha: sha },
    );
    if (!result.ok) throw new Error("expected ok");
    expect(result.value.report.commitSha).toBe(sha);
  });

  it("reports an error rather than passing when every case throws", async () => {
    const result = await runRetrievalGate(cases, async () => {
      throw new Error("index is gone");
    });
    expect(result.ok).toBe(false);
  });
});
