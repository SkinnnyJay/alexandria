import { commitPatch } from "@alexandria/application";
import { withSession } from "@alexandria/runtime";
import type { CliContext } from "../context.js";
import { orExit, parsePatchId, TRANSPORT } from "../context.js";

export function registerPatchCommit(context: CliContext): void {
  context.program
    .command("patch:commit <patchId>")
    .description("Commit an already-approved patch to the vault")
    .action(async (patchId: string) => {
      const log = context.getLogger();
      const id = parsePatchId(patchId);
      const { container } = await context.getContainer();
      const result = await withSession(
        container.sessions,
        TRANSPORT,
        "patch:commit",
        { patchId: id },
        () =>
          commitPatch(id, {
            patches: container.patches,
            writer: container.writer,
            vault: container.vault,
            search: container.search,
          }),
        async (value, sessionId) => {
          await container.sessions.appendEvent(sessionId, {
            kind: "patch-committed",
            patchId: id,
            commitSha: value.commitSha,
          });
        },
      );
      const committed = orExit(result, log);
      console.warn(`✓ Committed ${id}`);
      console.warn(`  Commit: ${committed.commitSha}`);
      if (committed.indexWarning !== undefined) {
        console.warn(`  Index warning: ${committed.indexWarning}`);
      }
    });
}
