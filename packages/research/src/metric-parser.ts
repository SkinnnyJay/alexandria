/**
 * Metric parsing: extracts structured metrics from experiment stdout/stderr.
 * Supports JSON lines, key=value pairs, and common ML metric patterns.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import type { ResearchMetric } from "@alexandria/contracts";

const JSON_METRIC_RE =
  /\{"metric"\s*:\s*"([^"]+)"\s*,\s*"value"\s*:\s*([0-9.eE+-]+)(?:\s*,\s*"step"\s*:\s*([0-9]+))?/g;
const KV_METRIC_RE =
  /\b([A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z_][A-Za-z0-9_]*)*)\s*=\s*([0-9]+\.?[0-9]*(?:[eE][+-]?[0-9]+)?)\b/g;
const COLON_METRIC_RE =
  /\b([A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z_][A-Za-z0-9_]*)*)\s*:\s*([0-9]+\.?[0-9]*(?:[eE][+-]?[0-9]+)?)\b/g;

const JsonMetricLine = z.object({
  metric: z.string(),
  value: z.number(),
  step: z.number().int().nonnegative().optional(),
  unit: z.string().optional(),
});

const SKIPPED_NAMES = new Set([
  "MLFLOW_RUN_ID",
  "PATH",
  "HOME",
  "USER",
  "TERM",
  "SHELL",
  "step",
]);

const DECIMAL_RADIX = 10;

/** Keeps the first metric seen for each name and step. */
class MetricSet {
  readonly metrics: ResearchMetric[] = [];
  private readonly seen = new Set<string>();

  add(metric: ResearchMetric): void {
    const key = `${metric.name}:${metric.step ?? ""}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.metrics.push(metric);
  }
}

function addJsonLines(lines: string[], found: MetricSet): void {
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JsonMetricLine.safeParse(JSON.parse(trimmed));
      if (!parsed.success) continue;
      const { metric, value, unit, step } = parsed.data;
      found.add({ name: metric, value, unit, step });
    } catch {
      // Not a JSON line; the patterns below may still match it.
    }
  }
}

function addEmbeddedJson(output: string, found: MetricSet): void {
  for (const match of output.matchAll(JSON_METRIC_RE)) {
    const name = match[1] ?? "";
    const value = Number.parseFloat(match[2] ?? "0");
    const step =
      match[3] !== undefined
        ? Number.parseInt(match[3], DECIMAL_RADIX)
        : undefined;
    if (!Number.isNaN(value)) found.add({ name, value, step });
  }
}

function addPairs(line: string, found: MetricSet): void {
  const stepText = /\bstep\s*=\s*(\d+)\b/i.exec(line)?.[1];
  const step =
    stepText !== undefined
      ? Number.parseInt(stepText, DECIMAL_RADIX)
      : undefined;
  const matches = [
    ...line.matchAll(KV_METRIC_RE),
    ...line.matchAll(COLON_METRIC_RE),
  ];
  for (const match of matches) {
    const name = match[1] ?? "";
    const value = Number.parseFloat(match[2] ?? "0");
    if (SKIPPED_NAMES.has(name) || Number.isNaN(value)) continue;
    found.add({ name, value, ...(step !== undefined ? { step } : {}) });
  }
}

export function parseMetrics(output: string): ResearchMetric[] {
  const found = new MetricSet();
  const lines = output.split("\n");
  addJsonLines(lines, found);
  if (found.metrics.length === 0) addEmbeddedJson(output, found);
  if (found.metrics.length === 0) {
    for (const line of lines) addPairs(line, found);
  }
  return found.metrics;
}
