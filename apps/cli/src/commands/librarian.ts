import { runLibrarian } from "@alexandria/application";
import type { AlexandriaConfig } from "@alexandria/config";
import { DEFAULT_LIBRARIAN_MAX_CANDIDATES } from "@alexandria/contracts";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { CliContext } from "../context.js";
import {
  EXIT_FAILURE,
  orExit,
  parsePositiveInteger,
  RATIONALE_WIDTH,
  TRANSPORT,
  truncate,
} from "../context.js";

const OP_WIDTH = 6;

interface LibrarianOptions {
  dryRun?: boolean;
  maxCandidates: string;
}

type Report = Extract<
  Awaited<ReturnType<typeof runLibrarian>>,
  { ok: true }
>["value"];

function runPass(
  container: AlexandriaContainer,
  config: AlexandriaConfig,
  options: LibrarianOptions,
) {
  const parseMax = () =>
    parsePositiveInteger(options.maxCandidates, "--max-candidates");
  return withSession(
    container.sessions,
    TRANSPORT,
    "librarian:run",
    { dryRun: options.dryRun === true, maxCandidates: parseMax() },
    () =>
      runLibrarian(
        {
          vault: container.vault,
          librarian: container.librarian,
          patches: container.patches,
          approvalMode: config.approvalMode,
          writer: container.writer,
          search: container.search,
          decisions: container.decisions,
        },
        {
          ...(options.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
          maxCandidates: parseMax(),
        },
      ),
  );
}

function printReport(report: Report, dryRun: boolean | undefined): void {
  console.warn(`Librarian run complete`);
  console.warn(`  Candidates found: ${report.candidatesFound}`);
  console.warn(`  Patches generated: ${report.patchesGenerated}`);
  console.warn(
    `  Patches saved: ${report.patchesSaved}${dryRun ? " (dry run)" : ""}`,
  );
  if (report.skipped > 0) {
    console.warn(
      `  Workflows skipped (failed or unusable output): ${report.skipped}`,
    );
  }
  for (const patch of report.patches) {
    console.warn(`  ${patch.op.padEnd(OP_WIDTH)} ${patch.targetPath}`);
    console.warn(`         ${truncate(patch.rationale, RATIONALE_WIDTH)}`);
  }
}

function exitOnSaveErrors(report: Report): void {
  if (report.saveErrors.length === 0) return;
  console.warn(`\n  ${report.saveErrors.length} patch(es) failed:`);
  for (const failure of report.saveErrors) {
    console.warn(`    ${failure}`);
  }
  process.exit(EXIT_FAILURE);
}

export function registerLibrarian(context: CliContext): void {
  context.program
    .command("librarian:run")
    .description("Run the Librarian maintenance pass")
    .option("--dry-run", "Show candidates without applying patches")
    .option(
      "--max-candidates <n>",
      "Max candidates to process",
      String(DEFAULT_LIBRARIAN_MAX_CANDIDATES),
    )
    .action(async (options: LibrarianOptions) => {
      const log = context.getLogger();
      const { container, config } = await context.getContainer({
        needsProviders: true,
      });
      const result = await runPass(container, config, options);
      const report = orExit(result, log);
      printReport(report, options.dryRun);
      exitOnSaveErrors(report);
    });
}
