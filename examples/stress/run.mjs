#!/usr/bin/env node
/**
 * Alexandria stress + correctness demo.
 *
 * This is not a benchmark. It is an end-to-end proof that the system's central
 * architectural claims hold under load:
 *
 *   1. Concurrent writers serialise safely      — the vault mutex + lock file
 *   2. Every approved patch becomes a commit    — no silent drops
 *   3. Search stays correct while writes happen — no torn reads
 *   4. SQLite is derived from Git               — delete it, rebuild, same answers
 *
 * ADR-001 says Git is the source of truth and SQLite is a rebuildable read
 * model; this demo deletes the database to prove it.
 *
 * Usage:
 *   pnpm run stress
 *   STRESS_DOCS=200 STRESS_CONCURRENCY=16 pnpm run stress
 *   STRESS_KEEP=1 pnpm run stress      # keep the vault for inspection
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLI, CONCURRENCY, DOCS, KEEP } from "./lib/config.mjs";
import { failureCount, phase, printTimings, say } from "./lib/report.mjs";
import { alex } from "./lib/shell.mjs";
import { approveAll } from "./phases/approve.mjs";
import { createVault, generateSources, ingest } from "./phases/ingest.mjs";
import { librarianDryRun, rebuild } from "./phases/maintain.mjs";
import { reviewAndRetire } from "./phases/retire.mjs";
import { readsDuringWrite, searchCorrectness } from "./phases/search.mjs";
import { stalePatch } from "./phases/stale-patch.mjs";

const CLEANUP_RETRIES = 5;
const CLEANUP_RETRY_DELAY_MS = 100;

function createContext() {
  // realpath: macOS $TMPDIR is a symlink, and FileAdapter compares paths literally.
  const workdir = realpathSync(
    mkdtempSync(join(tmpdir(), "alexandria-stress-")),
  );
  const vault = join(workdir, "vault");
  const docsDir = join(workdir, "docs");
  mkdirSync(docsDir, { recursive: true });
  const run = (args, opts = {}) => alex(vault, args, { cwd: workdir, ...opts });
  return { workdir, vault, docsDir, run };
}

async function runPhases(context) {
  await createVault(context);
  const paths = generateSources(context);
  const patchIds = await ingest(context, paths);
  const commits = await approveAll(context, patchIds);
  const { sampled, baseline } = await searchCorrectness(context);
  await readsDuringWrite(context, sampled);
  await rebuild(context, patchIds, baseline);
  await librarianDryRun(context);
  await reviewAndRetire(context);
  await stalePatch(context);

  printTimings({
    docs: DOCS,
    concurrency: CONCURRENCY,
    patches: patchIds.length,
  });
  say(
    failureCount() === 0
      ? `\n\x1b[32m\x1b[1mStress demo passed\x1b[0m — ${DOCS} docs, ${commits} commits, rebuild and retirement verified.\n`
      : `\n\x1b[31m\x1b[1mStress demo FAILED\x1b[0m — ${failureCount()} check(s) failed.\n`,
  );
}

function cleanUp(workdir) {
  if (KEEP) {
    say(`Vault kept at ${workdir}`);
    return;
  }
  try {
    rmSync(workdir, {
      recursive: true,
      force: true,
      maxRetries: CLEANUP_RETRIES,
      retryDelay: CLEANUP_RETRY_DELAY_MS,
    });
  } catch (cleanupError) {
    console.warn(
      `  (cleanup left ${workdir} behind: ${cleanupError.code ?? cleanupError})`,
    );
  }
}

async function main() {
  if (!existsSync(CLI)) {
    console.error(`CLI not built at ${CLI}\nRun: pnpm run build`);
    process.exit(1);
  }
  const context = createContext();

  phase("Alexandria stress demo");
  say(`  docs=${DOCS} concurrency=${CONCURRENCY}`);
  say(`  workdir=${context.workdir}\n`);

  try {
    await runPhases(context);
  } finally {
    cleanUp(context.workdir);
  }
  process.exitCode = failureCount() === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`\n\x1b[31mStress demo crashed\x1b[0m\n${e?.stack ?? e}\n`);
  process.exitCode = 1;
});
