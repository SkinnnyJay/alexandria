import { COMMAND, LONG_QUOTE } from "../lib/config.mjs";
import { check, phase, timed } from "../lib/report.mjs";
import { commitCount, workingTreeStatus } from "../lib/shell.mjs";

/** Returns the number of commits the approvals produced. */
export async function approveAll({ vault, run }, patchIds) {
  phase(`Phase 2 — approving ${patchIds.length} patches (git commits)`);
  const before = await commitCount(vault);
  await timed("patch:approve (serial)", async () => {
    for (const id of patchIds) {
      await run([COMMAND.patchApprove, id, "--reason", "stress demo"]);
    }
  });
  const added = (await commitCount(vault)) - before;
  check(
    `each approval produced exactly one commit (+${added})`,
    added === patchIds.length,
    `expected +${patchIds.length}`,
  );

  const status = await workingTreeStatus(vault);
  check(
    "working tree is clean after commits",
    status === "",
    status.slice(0, LONG_QUOTE),
  );
  const remaining = await run([COMMAND.patchList]);
  check("no patches left staged", /No staged patches/.test(remaining));
  return added;
}
