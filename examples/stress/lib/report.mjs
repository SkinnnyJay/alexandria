const NS_PER_MS = 1e6;
const MS_PER_SECOND = 1_000;

export function say(line) {
  process.stdout.write(`${line}\n`);
}

let failures = 0;
export const timings = [];

export const failureCount = () => failures;

export function heading(title) {
  say(`\x1b[1m${title}\x1b[0m`);
}

export function phase(title) {
  say(`\n\x1b[1m${title}\x1b[0m`);
}

export function check(label, condition, detail = "") {
  if (condition) {
    say(`  \x1b[32m✓\x1b[0m ${label}`);
  } else {
    failures++;
    say(`  \x1b[31m✗\x1b[0m ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

export async function timed(label, fn) {
  const started = process.hrtime.bigint();
  const result = await fn();
  const ms = Number(process.hrtime.bigint() - started) / NS_PER_MS;
  timings.push({ label, ms });
  return result;
}

function perSecond(count, ms) {
  return (count / (ms / MS_PER_SECOND)).toFixed(1);
}

export function printTimings({ docs, concurrency, patches }) {
  phase("Timings");
  const width = Math.max(...timings.map((t) => t.label.length));
  for (const { label, ms } of timings) {
    say(`  ${label.padEnd(width)}  ${(ms / MS_PER_SECOND).toFixed(2)}s`);
  }
  const intake = timings.find((t) => t.label === "intake (concurrent)");
  const approve = timings.find((t) => t.label === "patch:approve (serial)");
  if (intake)
    say(
      `\n  intake throughput   ${perSecond(docs, intake.ms)} docs/s at concurrency ${concurrency}`,
    );
  if (approve)
    say(`  commit throughput   ${perSecond(patches, approve.ms)} commits/s`);
}
