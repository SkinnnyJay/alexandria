import { archivePage } from "@alexandria/application";
import { withSession } from "@alexandria/runtime";
import type { CliContext } from "../context.js";
import { orExit, REASON_FLAG, TRANSPORT } from "../context.js";

export function registerPageArchive(context: CliContext): void {
  context.program
    .command("page:archive <vaultPath>")
    .description("Stage a delete patch that retires a page from the vault")
    .option(REASON_FLAG, "Why the page is being retired", "archived")
    .action(async (vaultPath: string, options: { reason: string }) => {
      const log = context.getLogger();
      const { container } = await context.getContainer();
      const result = await withSession(
        container.sessions,
        TRANSPORT,
        "page:archive",
        { vaultPath, reason: options.reason },
        () =>
          archivePage(vaultPath, options.reason, {
            vault: container.vault,
            patches: container.patches,
          }),
        async (patch, sessionId) => {
          await container.sessions.appendEvent(sessionId, {
            kind: "patch-staged",
            patchId: patch.id,
            targetPath: patch.targetPath,
          });
        },
      );
      const patch = orExit(result, log);
      console.warn(`✓ Delete patch staged: ${patch.id}`);
      console.warn(`  Path: ${patch.targetPath}`);
      console.warn(
        `  Approve it to remove the page: alex patch:approve ${patch.id}`,
      );
    });
}
