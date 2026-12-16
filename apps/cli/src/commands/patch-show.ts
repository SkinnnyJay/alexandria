import { reviewPatch } from "@alexandria/application";
import type { KnowledgePatch } from "@alexandria/contracts";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { CliContext } from "../context.js";
import { orExit, parsePatchId } from "../context.js";

const COST_DECIMALS = 4;

async function printRun(
  container: AlexandriaContainer,
  patch: KnowledgePatch,
): Promise<void> {
  if (patch.workflowRunId === undefined) return;
  const run = await container.workflowRuns.get(patch.workflowRunId);
  if (!run.ok) return;
  const retried = run.value.steps.filter((st) => st.attempt > 1).length;
  const note = retried > 0 ? `, ${retried} retried step(s)` : "";
  console.warn(
    `  Run:       ${run.value.workflowName} ${run.value.status} ` +
      `$${run.value.totalCostUsd.toFixed(COST_DECIMALS)} ` +
      `(${run.value.totalTokensUsed} tokens${note})`,
  );
}

function printHeader(patch: KnowledgePatch): void {
  console.warn(`${patch.id}  ${patch.op}  ${patch.state}`);
  console.warn(`  Path:      ${patch.targetPath}`);
  console.warn(`  Phase:     ${patch.phase}`);
  console.warn(`  Rationale: ${patch.rationale}`);
  if (patch.commitSha !== undefined) {
    console.warn(`  Commit:    ${patch.commitSha}`);
  }
}

// Diff goes to stdout so `patch:show <id> > review.diff` yields a usable file.
function writeBody(diff: string, targetExists: boolean): void {
  if (diff !== "") {
    process.stdout.write(diff);
    return;
  }
  console.warn(
    targetExists
      ? "(no diff — the vault already holds exactly this content)"
      : "(no diff — nothing would be written)",
  );
}

export function registerPatchShow(context: CliContext): void {
  context.program
    .command("patch:show <patchId>")
    .description(
      "Show a patch's diff (and optionally its full proposed content)",
    )
    .option("--content", "Print the whole proposed file instead of the diff")
    .action(async (patchId: string, options: { content?: boolean }) => {
      const log = context.getLogger();
      const id = parsePatchId(patchId);
      const { container } = await context.getContainer();
      const result = await reviewPatch(id, {
        patches: container.patches,
        vault: container.vault,
      });
      const { patch, diff, targetExists } = orExit(result, log);
      printHeader(patch);
      await printRun(container, patch);
      console.warn("");
      if (options.content === true) {
        process.stdout.write(patch.proposedContent);
      } else {
        writeBody(diff, targetExists);
      }
    });
}
