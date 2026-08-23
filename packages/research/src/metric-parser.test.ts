import { describe, it, expect } from "vitest";
import { parseMetrics } from "./metric-parser.js";

describe("parseMetrics", () => {
  it("parses JSON metric lines", () => {
    const output = `
{"metric": "accuracy", "value": 0.92, "step": 10}
{"metric": "loss", "value": 0.34, "step": 10}
    `.trim();

    const metrics = parseMetrics(output);
    expect(metrics).toHaveLength(2);
    expect(metrics[0]).toMatchObject({
      name: "accuracy",
      value: 0.92,
      step: 10,
    });
    expect(metrics[1]).toMatchObject({ name: "loss", value: 0.34, step: 10 });
  });

  it("parses key=value patterns as fallback", () => {
    const output = "accuracy=0.92 loss=0.34";
    const metrics = parseMetrics(output);
    expect(metrics.length).toBeGreaterThanOrEqual(1);
    const acc = metrics.find((m) => m.name === "accuracy");
    expect(acc?.value).toBe(0.92);
  });

  it("parses colon metrics and applies a sibling step without emitting step itself", () => {
    const metrics = parseMetrics("accuracy: 0.92\nloss=0.34 step=10");

    expect(metrics).toEqual([
      { name: "accuracy", value: 0.92 },
      { name: "loss", value: 0.34, step: 10 },
    ]);
  });

  it("returns empty array for no matches", () => {
    expect(parseMetrics("no metrics here")).toEqual([]);
  });

  it("deduplicates metrics by name+step", () => {
    const output = `
{"metric": "accuracy", "value": 0.92, "step": 10}
{"metric": "accuracy", "value": 0.92, "step": 10}
    `.trim();
    const metrics = parseMetrics(output);
    expect(metrics).toHaveLength(1);
  });

  it("parses metrics without step", () => {
    const output = `{"metric": "final_score", "value": 0.88}`;
    const metrics = parseMetrics(output);
    expect(metrics[0]?.step).toBeUndefined();
  });
});
