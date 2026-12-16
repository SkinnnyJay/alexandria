import { readFile } from "node:fs/promises";

// Thresholds are floor(measured) - 1. Ratchet up, never down.
const thresholds = {
  statements: 66,
  lines: 66,
  branches: 69,
  functions: 87,
};

const summary = JSON.parse(
  await readFile(
    new URL("../coverage/coverage-summary.json", import.meta.url),
    "utf-8",
  ),
).total;

const failures = Object.entries(thresholds).flatMap(([metric, minimum]) => {
  const actual = summary[metric]?.pct;
  if (typeof actual !== "number") {
    return [`Coverage summary is missing '${metric}'.`];
  }
  return actual < minimum
    ? [`${metric}: ${actual}% is below the required ${minimum}%.`]
    : [];
});

if (failures.length > 0) {
  console.error(`Coverage gate failed:\n${failures.join("\n")}`);
  process.exitCode = 1;
} else {
  const passed = Object.entries(thresholds)
    .map(([metric]) => `${metric}=${summary[metric].pct}%`)
    .join(", ");
  process.stdout.write(`Coverage gate passed: ${passed}\n`);
}
