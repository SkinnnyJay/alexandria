import { describe, expect, it } from "vitest";
import { newPageId } from "@alexandria/domain";
import { runEvalSuite } from "./harness.js";
import { buildRetrievalEvalSuite } from "./retrieval-eval.js";

function result(paths: string[]) {
  return {
    query: "test",
    hits: paths.map((vaultPath, index) => ({
      pageId: newPageId(),
      vaultPath,
      title: vaultPath,
      excerpt: "",
      score: 1 / (index + 1),
      tags: [],
      sourceIds: [],
    })),
    totalFound: paths.length,
    durationMs: 0,
    usedVector: false,
  };
}

describe("retrieval evaluation suites", () => {
  it("computes precision, recall, and reciprocal rank using the configured cutoff", async () => {
    const suite = buildRetrievalEvalSuite(
      [{ query: "q", relevantPaths: ["relevant.md", "also-relevant.md"] }],
      async () => result(["irrelevant.md", "relevant.md", "also-relevant.md"]),
      { topK: 2, thresholds: { precisionAtK: 0.5, recallAtK: 0.5, mrr: 0.5 } },
    );

    const report = await runEvalSuite(suite);
    expect(report).toMatchObject({ ok: true });
    if (!report.ok) return;
    expect(report.value.metrics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "precision@2", value: 0.5 }),
        expect.objectContaining({ name: "recall@2", value: 0.5 }),
        expect.objectContaining({ name: "mrr", value: 0.5 }),
      ]),
    );
    expect(report.value.passed).toBe(true);
  });
});
