#!/usr/bin/env node
/**
 * Alexandria stress + correctness demo.
 *
 * This is not a benchmark. It is an end-to-end proof that the system's central
 * architectural claims hold under load:
 *
 *   1. Concurrent writers serialise safely      — the vault mutex + lock file
 *   2. Every approved patch becomes a commit    — no silent drops
 *   3. SQLite is genuinely derived from Git     — delete it, rebuild, same answers
 *   4. Search stays correct while writes happen — no torn reads
 *
 * Phase 3 is the important one. ADR-001 says Git is the source of truth and
 * SQLite is a rebuildable read model. This demo deletes the database and proves
 * it, rather than taking the ADR's word for it.
 *
 * Usage:
 *   pnpm run stress
 *   STRESS_DOCS=200 STRESS_CONCURRENCY=16 pnpm run stress
 *   STRESS_KEEP=1 pnpm run stress      # keep the vault for inspection
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  readFileSync,
  mkdirSync,
  existsSync,
  realpathSync,
} from "node:fs";
import { join, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const execFileAsync = promisify(execFile);

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const CLI = join(REPO_ROOT, "apps", "cli", "dist", "index.js");

const DOCS = Number(process.env.STRESS_DOCS ?? 40);
const CONCURRENCY = Number(process.env.STRESS_CONCURRENCY ?? 8);
const KEEP = process.env.STRESS_KEEP === "1";

// Distinctive tokens so a search hit is unambiguous rather than a fuzzy match.
const TOPICS = [
  "photosynthesis",
  "cryptography",
  "metallurgy",
  "cartography",
  "seismology",
  "linguistics",
  "hydrodynamics",
  "entomology",
  "archaeology",
  "thermodynamics",
];

// ── tiny harness ──────────────────────────────────────────────────────────────

let failures = 0;
const timings = [];

function check(label, condition, detail = "") {
  if (condition) {
    console.log(`  \x1b[32m✓\x1b[0m ${label}`);
  } else {
    failures++;
    console.log(`  \x1b[31m✗\x1b[0m ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

async function timed(label, fn) {
  const started = process.hrtime.bigint();
  const result = await fn();
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  timings.push({ label, ms });
  return result;
}

/**
 * Run the CLI. Returns combined output; throws with context on non-zero exit.
 *
 * `cwd` matters: the FileAdapter's allowlisted roots are the vault path and
 * `process.cwd()` (see packages/runtime/src/bootstrap.ts), so the source
 * documents must live under one of them. We run from the workdir, which holds
 * both `vault/` and `docs/`.
 */
async function alex(vault, args, { allowFailure = false, cwd } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [CLI, "--vault", vault, "--log-level", "error", ...args],
      { maxBuffer: 32 * 1024 * 1024, cwd },
    );
    return stdout + stderr;
  } catch (e) {
    if (allowFailure) return `${e.stdout ?? ""}${e.stderr ?? ""}`;
    throw new Error(
      `alex ${args.join(" ")} failed (exit ${e.code}):\n${e.stdout ?? ""}${e.stderr ?? ""}`,
    );
  }
}

async function git(vault, args) {
  const { stdout } = await execFileAsync("git", ["-C", vault, ...args], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
}

/** Run `tasks` with at most `limit` in flight. Preserves input order. */
async function pool(tasks, limit) {
  const results = new Array(tasks.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    async () => {
      for (;;) {
        const i = next++;
        if (i >= tasks.length) return;
        results[i] = await tasks[i]();
      }
    },
  );
  await Promise.all(workers);
  return results;
}

const PATCH_ID_RE = /Patch created: (kp_[0-9A-HJKMNP-TV-Z]{26})/;

function extractPatchId(output) {
  return output.match(PATCH_ID_RE)?.[1];
}

// ── document generation ───────────────────────────────────────────────────────

function makeDoc(i) {
  const topic = TOPICS[i % TOPICS.length];
  // A unique, unmistakable token per document.
  const marker = `stressmarker${String(i).padStart(4, "0")}`;
  // A second token, deliberately buried past the opening sentence. The offline
  // compiler used to keep only the first sentence of each chunk, so a document
  // could commit cleanly and be unfindable by anything but its first line —
  // and a marker in sentence one would not have caught it.
  const buried = `buriedmarker${String(i).padStart(4, "0")}`;
  const filler = Array.from(
    { length: 12 },
    (_, p) =>
      `Paragraph ${p} concerning ${topic}. The study of ${topic} informs how ` +
      `practitioners reason about structure, evidence, and revision over time. ` +
      `Records are kept so later readers can reconstruct the argument.`,
  ).join("\n\n");
  return (
    `Notes on ${topic}, record ${marker}.\n\n` +
    `${filler}\n\nThe deep detail is tagged ${buried} for retrieval.\n\n` +
    `Canonical marker: ${marker}.\n`
  );
}

// ── phases ────────────────────────────────────────────────────────────────────

async function main() {
  if (!existsSync(CLI)) {
    console.error(`CLI not built at ${CLI}\nRun: pnpm run build`);
    process.exit(1);
  }

  // realpath matters on macOS: $TMPDIR is /var/folders/... which is a symlink to
  // /private/var/folders/.... process.cwd() reports the resolved form, and the
  // FileAdapter compares source paths against it literally — so hand it paths
  // that are already canonical or every intake is rejected as out-of-allowlist.
  const workdir = realpathSync(
    mkdtempSync(join(tmpdir(), "alexandria-stress-")),
  );
  const vault = join(workdir, "vault");
  const docsDir = join(workdir, "docs");
  mkdirSync(docsDir, { recursive: true });

  console.log(`\n\x1b[1mAlexandria stress demo\x1b[0m`);
  console.log(`  docs=${DOCS} concurrency=${CONCURRENCY}`);
  console.log(`  workdir=${workdir}\n`);

  // Every CLI invocation runs from the workdir so the FileAdapter allowlist
  // covers docs/ as well as vault/.
  const run = (args, opts = {}) => alex(vault, args, { cwd: workdir, ...opts });

  try {
    // ── Phase 0: init ────────────────────────────────────────────────────────
    console.log("\x1b[1mPhase 0 — vault init\x1b[0m");
    await timed("vault:init", () =>
      execFileAsync(process.execPath, [
        CLI,
        "--log-level",
        "error",
        "vault:init",
        vault,
      ]),
    );
    check("vault is a git repository", existsSync(join(vault, ".git")));

    const paths = [];
    for (let i = 0; i < DOCS; i++) {
      const p = join(docsDir, `doc-${String(i).padStart(4, "0")}.txt`);
      writeFileSync(p, makeDoc(i), "utf-8");
      paths.push(p);
    }
    check(`generated ${DOCS} source documents`, paths.length === DOCS);

    // ── Phase 1: concurrent intake ───────────────────────────────────────────
    // Every intake writes to SQLite and reads the vault. This is where a
    // broken lock or a shared-connection bug shows up as a lost patch.
    console.log(
      `\n\x1b[1mPhase 1 — ${DOCS} intakes at concurrency ${CONCURRENCY}\x1b[0m`,
    );
    const intakeOutputs = await timed("intake (concurrent)", () =>
      pool(
        paths.map((p) => () => run(["intake", p, "--trust", "standard"])),
        CONCURRENCY,
      ),
    );
    const patchIds = intakeOutputs.map(extractPatchId).filter(Boolean);
    check(
      `every intake produced a patch (${patchIds.length}/${DOCS})`,
      patchIds.length === DOCS,
      `${DOCS - patchIds.length} lost`,
    );
    check(
      "every patch id is unique",
      new Set(patchIds).size === patchIds.length,
      `${patchIds.length - new Set(patchIds).size} duplicates`,
    );

    // Compare id SETS, not occurrence counts — patch:list prints the id in both
    // the header line and the rationale line for each patch.
    const listed = await run(["patch:list"]);
    const listedIds = new Set(listed.match(/kp_[0-9A-HJKMNP-TV-Z]{26}/g) ?? []);
    const intakeIds = new Set(patchIds);
    const missing = [...intakeIds].filter((id) => !listedIds.has(id));
    check(
      `patch:list reports exactly the staged patches (${listedIds.size}/${intakeIds.size})`,
      listedIds.size === intakeIds.size && missing.length === 0,
      missing.length ? `missing ${missing.length}` : `set size mismatch`,
    );

    // ── Phase 2: approve — the git commit path ───────────────────────────────
    // Serial by necessity: each approval takes the vault write lock.
    console.log(
      `\n\x1b[1mPhase 2 — approving ${patchIds.length} patches (git commits)\x1b[0m`,
    );
    const commitsBefore = Number(
      await git(vault, ["rev-list", "--count", "HEAD"]),
    );
    await timed("patch:approve (serial)", async () => {
      for (const id of patchIds) {
        await run(["patch:approve", id, "--reason", "stress demo"]);
      }
    });
    const commitsAfter = Number(
      await git(vault, ["rev-list", "--count", "HEAD"]),
    );
    check(
      `each approval produced exactly one commit (+${commitsAfter - commitsBefore})`,
      commitsAfter - commitsBefore === patchIds.length,
      `expected +${patchIds.length}`,
    );

    const status = await git(vault, ["status", "--porcelain"]);
    check(
      "working tree is clean after commits",
      status === "",
      status.slice(0, 200),
    );

    const remaining = await run(["patch:list"]);
    check("no patches left staged", /No staged patches/.test(remaining));

    // ── Phase 3: search correctness ──────────────────────────────────────────
    console.log("\n\x1b[1mPhase 3 — search correctness\x1b[0m");
    const sampleIdx = [
      0,
      Math.floor(DOCS / 3),
      Math.floor((DOCS * 2) / 3),
      DOCS - 1,
    ].filter((i, p, a) => i >= 0 && i < DOCS && a.indexOf(i) === p);

    const baseline = new Map();
    await timed("search (sampled)", async () => {
      for (const i of sampleIdx) {
        const marker = `stressmarker${String(i).padStart(4, "0")}`;
        const out = await run(["search", marker, "-k", "5"]);
        baseline.set(marker, out.includes(marker));
      }
    });
    const foundAll = [...baseline.values()].every(Boolean);
    check(
      `every sampled marker is findable (${[...baseline.values()].filter(Boolean).length}/${sampleIdx.length})`,
      foundAll,
    );

    // The real test of "ingested content is searchable": a token buried past
    // the opening sentence. A first-sentence marker passes even when the
    // compiler is discarding the rest of the document.
    let buriedFound = 0;
    for (const i of sampleIdx) {
      const buried = `buriedmarker${String(i).padStart(4, "0")}`;
      if ((await run(["search", buried, "-k", "5"])).includes(buried)) {
        buriedFound++;
      }
    }
    check(
      `content past the first sentence is findable too (${buriedFound}/${sampleIdx.length})`,
      buriedFound === sampleIdx.length,
    );

    // ── Phase 4: concurrent reads during a write ─────────────────────────────
    console.log("\n\x1b[1mPhase 4 — concurrent reads during a write\x1b[0m");
    const extraDoc = join(docsDir, "concurrent.txt");
    writeFileSync(extraDoc, makeDoc(DOCS + 1), "utf-8");
    const readsDuringWrite = await timed("reads during write", async () => {
      // Settle the rejection immediately: the pool below spans many macrotasks,
      // and an unhandled rejection in that window kills the process instead of
      // failing a check.
      const writer = run(["intake", extraDoc, "--trust", "standard"]).then(
        (v) => ({ ok: true, v }),
        (e) => ({ ok: false, e }),
      );
      const readers = await pool(
        sampleIdx.map((i) => async () => {
          const marker = `stressmarker${String(i).padStart(4, "0")}`;
          const out = await run(["search", marker, "-k", "3"]);
          // Assert the reader got back *its own* document, not merely that
          // something came back — a torn read returns the wrong page, not none.
          return out.includes(marker);
        }),
        CONCURRENCY,
      );
      return { readers, write: await writer };
    });
    check(
      `every concurrent read returned its own marker ` +
        `(${readsDuringWrite.readers.filter(Boolean).length}/${sampleIdx.length})`,
      readsDuringWrite.readers.every(Boolean),
    );
    check(
      "the interleaved write also succeeded",
      readsDuringWrite.write.ok,
      String(readsDuringWrite.write.e ?? "").slice(0, 160),
    );

    // ── Phase 5: the architectural claim ─────────────────────────────────────
    // ADR-001: Git is canonical, SQLite is a derived read model. Prove it by
    // destroying the database and rebuilding from the vault.
    console.log("\n\x1b[1mPhase 5 — destroy SQLite, rebuild from Git\x1b[0m");
    const dbPath = join(vault, ".alexandria", "db.sqlite");
    check("read model exists before deletion", existsSync(dbPath));
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${dbPath}${suffix}`, { force: true });
    }
    check("read model deleted", !existsSync(dbPath));

    const rebuildOut = await timed("index:rebuild", () =>
      run(["index:rebuild"]),
    );
    const indexed = Number(/Indexed (\d+)/.exec(rebuildOut)?.[1] ?? -1);
    check(
      `rebuild reported the full page count (${indexed}/${patchIds.length})`,
      indexed === patchIds.length,
      `parsed "${rebuildOut.trim().slice(0, 120)}"`,
    );

    // Assert both that the results match the pre-deletion baseline AND that
    // they are positively found. Comparing to the baseline alone would pass
    // vacuously if nothing had ever been findable.
    let identical = true;
    let foundAfterRebuild = 0;
    for (const [marker, wasFound] of baseline) {
      const out = await run(["search", marker, "-k", "5"]);
      const nowFound = out.includes(marker);
      if (nowFound !== wasFound) identical = false;
      if (nowFound) foundAfterRebuild++;
    }
    check("search results identical after rebuild from Git", identical);
    check(
      `markers still findable from a rebuilt index (${foundAfterRebuild}/${baseline.size})`,
      foundAfterRebuild === baseline.size && baseline.size > 0,
    );

    // ── Phase 6: librarian under load ────────────────────────────────────────
    console.log("\n\x1b[1mPhase 6 — librarian maintenance pass\x1b[0m");
    // No allowFailure: a non-zero exit must fail the demo, not be swallowed.
    // And assert the success line positively — "no output" must not pass.
    const librarian = await timed("librarian:run --dry-run", () =>
      run(["librarian:run", "--dry-run"]),
    );
    check(
      "librarian dry-run reported completion",
      /Librarian run complete/i.test(librarian),
      librarian.trim().slice(0, 200),
    );
    const afterLibrarian = await git(vault, ["status", "--porcelain"]);
    check("dry-run left the vault untouched", afterLibrarian === "");

    // ── Phase 7: review and retirement ───────────────────────────────────────
    // The review surface and the delete path are the two things a knowledge
    // base is unusable without: seeing a change before approving it, and
    // taking a page back out. Phase 5 destroyed the patch rows along with the
    // database, so this phase stages its own — which is itself the honest
    // demonstration of what `index:rebuild` does and does not bring back.
    console.log("\n\x1b[1mPhase 7 — review a diff, then retire a page\x1b[0m");

    const freshDoc = join(docsDir, "phase7-source.txt");
    writeFileSync(
      freshDoc,
      "Reviewing a patch means reading the diff before approving it.\n",
      "utf-8",
    );
    const freshIntake = await run([
      "intake",
      relative(workdir, freshDoc),
      "--trust",
      "standard",
    ]);
    const createId = PATCH_ID_RE.exec(freshIntake)?.[1];
    check("staged a fresh patch to review", createId !== undefined);

    if (createId !== undefined) {
      const createDiff = await run(["patch:show", createId]);
      check(
        "patch:show renders additions for a create",
        createDiff.includes("--- a/") &&
          createDiff.includes("+++ b/") &&
          /^\+id: pg_/m.test(createDiff),
        createDiff.trim().slice(0, 160),
      );
      const full = await run(["patch:show", createId, "--content"]);
      check(
        "--content prints the whole proposed page",
        full.trimStart().startsWith("---") && full.includes("vaultPath:"),
        full.trim().slice(0, 120),
      );
      await run(["patch:approve", createId]);
    }

    const tracked = (await git(vault, ["ls-files", "pages"]))
      .split("\n")
      .filter(Boolean);
    const doomed = tracked[0];
    check("vault has committed pages to retire", doomed !== undefined);

    if (doomed !== undefined) {
      const staged = await run([
        "page:archive",
        doomed,
        "--reason",
        "stress demo retirement",
      ]);
      const deleteId = /Delete patch staged: (kp_[0-9A-HJKMNP-TV-Z]{26})/.exec(
        staged,
      )?.[1];
      check(
        "page:archive staged a delete patch",
        deleteId !== undefined,
        staged.trim().slice(0, 160),
      );

      if (deleteId !== undefined) {
        const deleteDiff = await run(["patch:show", deleteId]);
        check(
          "the delete patch shows the page being removed",
          /^-/m.test(deleteDiff.split("\n").slice(2).join("\n")),
          deleteDiff.trim().slice(0, 160),
        );

        const commitsBeforeDelete = Number(
          await git(vault, ["rev-list", "--count", "HEAD"]),
        );
        await run(["patch:approve", deleteId]);

        check(
          "the page is gone from Git",
          (await git(vault, ["ls-files", "--", doomed])) === "",
        );
        check(
          "the removal is its own commit",
          Number(await git(vault, ["rev-list", "--count", "HEAD"])) ===
            commitsBeforeDelete + 1,
        );
        check(
          "the working tree is clean after the delete",
          (await git(vault, ["status", "--porcelain"])) === "",
        );
        check(
          "exactly one page was removed",
          (await git(vault, ["ls-files", "pages"])).split("\n").filter(Boolean)
            .length ===
            tracked.length - 1,
        );
      }
    }

    // ── Phase 8: two patches, one page ───────────────────────────────────────
    // A patch is a whole-file replacement, so two of them derived from the same
    // page will both apply and the second silently reverts the first.
    console.log(
      "\n\x1b[1mPhase 8 — a stale patch must not revert a fresh one\x1b[0m",
    );

    const contended = "concepts/contended.md";
    mkdirSync(join(vault, "concepts"), { recursive: true });
    writeFileSync(
      join(vault, contended),
      [
        "---",
        "id: pg_01JQZX9K7Y8M4N2P5R6T7V8W9X",
        "kind: concept",
        "status: published",
        "title: Contended",
        "tags: []",
        "sourceIds: []",
        "claimIds: []",
        "createdAt: 2026-01-01T00:00:00.000Z",
        "updatedAt: 2026-01-01T00:00:00.000Z",
        `vaultPath: ${contended}`,
        "schemaVersion: 1",
        "---",
        "Short body that the librarian will want to expand.",
      ].join("\n"),
      "utf-8",
    );
    await git(vault, ["add", "--", contended]);
    await git(vault, [
      "-c",
      "user.name=stress",
      "-c",
      "user.email=stress@test",
      "commit",
      "-qm",
      "seed contended page",
      "--",
      contended,
    ]);

    // Stage a patch, then let someone else write to the page underneath it.
    await run(["librarian:run"]);
    const staged = (await run(["patch:list"]))
      .split("\n")
      .flatMap((l) => /(kp_[0-9A-HJKMNP-TV-Z]{26})/.exec(l)?.[1] ?? []);
    check("librarian staged a patch for the page", staged.length >= 1);

    if (staged.length >= 1) {
      const before = readFileSync(join(vault, contended), "utf-8");
      writeFileSync(
        join(vault, contended),
        before.replace(
          "Short body that the librarian will want to expand.",
          "Someone else rewrote this body while the patch sat in review.",
        ),
        "utf-8",
      );
      await git(vault, ["add", "--", contended]);
      await git(vault, [
        "-c",
        "user.name=other",
        "-c",
        "user.email=other@test",
        "commit",
        "-qm",
        "a concurrent edit",
        "--",
        contended,
      ]);
      const afterOther = readFileSync(join(vault, contended), "utf-8");

      const refused = await run(["patch:approve", staged[0]], {
        allowFailure: true,
      });
      check(
        "the stale patch is refused rather than applied",
        /changed after patch/.test(refused),
        refused.trim().slice(0, 160),
      );
      check(
        "the concurrent edit is still on disk",
        readFileSync(join(vault, contended), "utf-8") === afterOther,
      );
      check(
        "the refusal left the working tree clean",
        (await git(vault, ["status", "--porcelain"])) === "",
      );

      // Re-staging against the new state succeeds — the guard is recoverable.
      await run(["librarian:run"]);
      const fresh = (await run(["patch:list"]))
        .split("\n")
        .flatMap((l) => /(kp_[0-9A-HJKMNP-TV-Z]{26})/.exec(l)?.[1] ?? [])
        .filter((id) => !staged.includes(id));
      check("a re-staged patch is available", fresh.length > 0);
      if (fresh.length > 0) {
        check(
          "and it commits cleanly",
          /Patch committed/.test(await run(["patch:approve", fresh[0]])),
        );
      }
    }

    // ── Report ───────────────────────────────────────────────────────────────
    console.log("\n\x1b[1mTimings\x1b[0m");
    const width = Math.max(...timings.map((t) => t.label.length));
    for (const { label, ms } of timings) {
      console.log(`  ${label.padEnd(width)}  ${(ms / 1000).toFixed(2)}s`);
    }
    const intake = timings.find((t) => t.label === "intake (concurrent)");
    const approve = timings.find((t) => t.label === "patch:approve (serial)");
    if (intake)
      console.log(
        `\n  intake throughput   ${(DOCS / (intake.ms / 1000)).toFixed(1)} docs/s at concurrency ${CONCURRENCY}`,
      );
    if (approve)
      console.log(
        `  commit throughput   ${(patchIds.length / (approve.ms / 1000)).toFixed(1)} commits/s`,
      );

    console.log(
      failures === 0
        ? `\n\x1b[32m\x1b[1mStress demo passed\x1b[0m — ${DOCS} docs, ${commitsAfter - commitsBefore} commits, rebuild and retirement verified.\n`
        : `\n\x1b[31m\x1b[1mStress demo FAILED\x1b[0m — ${failures} check(s) failed.\n`,
    );
  } finally {
    if (KEEP) {
      console.log(`Vault kept at ${workdir}`);
    } else {
      // Never let cleanup mask a real failure. Git leaves read-only objects
      // behind, so retry rather than throwing ENOTEMPTY over the top of the
      // error we actually care about.
      try {
        rmSync(workdir, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      } catch (cleanupError) {
        console.warn(
          `  (cleanup left ${workdir} behind: ${cleanupError.code ?? cleanupError})`,
        );
      }
    }
  }

  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((e) => {
  console.error(`\n\x1b[31mStress demo crashed\x1b[0m\n${e?.stack ?? e}\n`);
  process.exitCode = 1;
});
