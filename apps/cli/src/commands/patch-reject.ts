import { rejectPatch } from "@alexandria/application";
import { ApprovalActor } from "@alexandria/contracts";
import { withSession } from "@alexandria/runtime";
import type { CliContext } from "../context.js";
import { orExit, parsePatchId, REASON_FLAG, TRANSPORT } from "../context.js";

export function registerPatchReject(context: CliContext): void {
  context.program
    .command("patch:reject <patchId>")
    .description("Reject a staged patch")
    .option(REASON_FLAG, "Rejection reason", "manual rejection")
    .action(async (patchId: string, options: { reason: string }) => {
      const log = context.getLogger();
      const { container } = await context.getContainer();
      const id = parsePatchId(patchId);
      const result = await withSession(
        container.sessions,
        TRANSPORT,
        "patch:reject",
        { patchId: id, reason: options.reason },
        (sessionId) =>
          rejectPatch(
            id,
            ApprovalActor.enum.human,
            options.reason,
            {
              patches: container.patches,
              saveDecision: (d) => container.decisions.save(d),
            },
            { sessionId },
          ),
        async (_decision, sessionId) => {
          await container.sessions.appendEvent(sessionId, {
            kind: "patch-rejected",
            patchId: id,
            reason: options.reason,
          });
        },
      );
      orExit(result, log);
      console.warn(`✓ Patch rejected: ${patchId}`);
    });
}
