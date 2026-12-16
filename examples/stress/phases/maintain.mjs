import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { COMMAND, LONG_QUOTE, SHORT_QUOTE } from "../lib/config.mjs";
import { check, phase, timed } from "../lib/report.mjs";
import { workingTreeStatus } from "../lib/shell.mjs";
import { searchResultsMatch } from "./search.mjs";

export async function rebuild(context, patchIds, baseline) {
  const { vault, run } = context;
  phase("Phase 5 — destroy SQLite, rebuild from Git");
  const dbPath = join(vault, ".alexandria", "db.sqlite");
  check("read model exists before deletion", existsSync(dbPath));
  for (const suffix of ["", "-wal", "-shm"]) {
    rmSync(`${dbPath}${suffix}`, { force: true });
  }
  check("read model deleted", !existsSync(dbPath));

  const output = await timed("index:rebuild", () => run(["index:rebuild"]));
  const indexed = Number(/Indexed (\d+)/.exec(output)?.[1] ?? -1);
  check(
    `rebuild reported the full page count (${indexed}/${patchIds.length})`,
    indexed === patchIds.length,
    `parsed "${output.trim().slice(0, SHORT_QUOTE)}"`,
  );
  await searchResultsMatch(context, baseline);
}

export async function librarianDryRun({ vault, run }) {
  phase("Phase 6 — librarian maintenance pass");
  const output = await timed("librarian:run --dry-run", () =>
    run([COMMAND.librarian, "--dry-run"]),
  );
  check(
    "librarian dry-run reported completion",
    /Librarian run complete/i.test(output),
    output.trim().slice(0, LONG_QUOTE),
  );
  check(
    "dry-run left the vault untouched",
    (await workingTreeStatus(vault)) === "",
  );
}
