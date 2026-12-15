/**
 * Metric parsing: extracts structured metrics from experiment stdout/stderr.
 * Supports JSON lines, key=value pairs, and common ML metric patterns.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import type { ResearchMetric } from "@alexandria/contracts";

const JSON_METRIC_RE =
  /\{"metric"\s*:\s*"([^"]+)"\s*,\s*"value"\s*:\s*([0-9.eE+\-]+)(?:\s*,\s*"step"\s*:\s*([0-9]+))?/g;
const KV_METRIC_RE =
  /\b([A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z_][A-Za-z0-9_]*)*)\s*=\s*([0-9]+\.?[0-9]*(?:[eE][+\-]?[0-9]+)?)\b/g;
const COLON_METRIC_RE =
  /\b([A-Za-z_][A-Za-z0-9_]*(?:\/[A-Za-z_][A-Za-z0-9_]*)*)\s*:\s*([0-9]+\.?[0-9]*(?:[eE][+\-]?[0-9]+)?)\b/g;

const JsonMetricLine = z.object({
  metric: z.string(),
  value: z.number(),
  step: z.number().int().nonnegative().optional(),
  unit: z.string().optional(),
});

export function parseMetrics(output: string): ResearchMetric[] {
  const metrics: ResearchMetric[] = [];
  const seen = new Set<string>();

  const lines = output.split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    try {
      const parsed = JsonMetricLine.safeParse(JSON.parse(trimmed));
      if (parsed.success) {
        const key = `${parsed.data.metric}:${parsed.data.step ?? ""}`;
        if (!seen.has(key)) {
          seen.add(key);
          metrics.push({
            name: parsed.data.metric,
            value: parsed.data.value,
            unit: parsed.data.unit,
            step: parsed.data.step,
          });
        }
      }
    } catch {}
  }

  if (metrics.length === 0) {
    for (const match of output.matchAll(JSON_METRIC_RE)) {
      const name = match[1] ?? "";
      const value = parseFloat(match[2] ?? "0");
      const step = match[3] !== undefined ? parseInt(match[3], 10) : undefined;
      if (!isNaN(value)) {
        const key = `${name}:${step ?? ""}`;
        if (!seen.has(key)) {
          seen.add(key);
          metrics.push({ name, value, step });
        }
      }
    }
  }

  const SKIP = new Set([
    "MLFLOW_RUN_ID",
    "PATH",
    "HOME",
    "USER",
    "TERM",
    "SHELL",
    "step",
  ]);
  if (metrics.length === 0) {
    for (const line of lines) {
      const stepMatch = /\bstep\s*=\s*(\d+)\b/i.exec(line);
      const step =
        stepMatch?.[1] !== undefined ? parseInt(stepMatch[1], 10) : undefined;
      const matches = [
        ...line.matchAll(KV_METRIC_RE),
        ...line.matchAll(COLON_METRIC_RE),
      ];
      for (const match of matches) {
        const name = match[1] ?? "";
        const value = parseFloat(match[2] ?? "0");
        const key = `${name}:${step ?? ""}`;
        if (!SKIP.has(name) && !isNaN(value) && !seen.has(key)) {
          seen.add(key);
          metrics.push({
            name,
            value,
            ...(step !== undefined ? { step } : {}),
          });
        }
      }
    }
  }

  return metrics;
}
