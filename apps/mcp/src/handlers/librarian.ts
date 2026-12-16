import { runLibrarian } from "@alexandria/application";
import { withSession } from "@alexandria/runtime";
import { errorContent, jsonResult } from "../results.js";
import { LibrarianInput } from "../schemas.js";
import type { ToolCall } from "../tool-call.js";
import { TRANSPORT } from "../tool-call.js";

export async function handleLibrarian({ container, name, rawArgs }: ToolCall) {
  const input = LibrarianInput.parse(rawArgs);
  const r = await withSession(container.sessions, TRANSPORT, name, input, () =>
    runLibrarian(
      {
        vault: container.vault,
        librarian: container.librarian,
        patches: container.patches,
        approvalMode: container.config.approvalMode,
        writer: container.writer,
        search: container.search,
        decisions: container.decisions,
      },
      { dryRun: input.dryRun, maxCandidates: input.maxCandidates },
    ),
  );
  if (!r.ok) return errorContent(r.error);
  return jsonResult({
    candidatesFound: r.value.candidatesFound,
    patchesGenerated: r.value.patchesGenerated,
    patchesSaved: r.value.patchesSaved,
    skipped: r.value.skipped,
    saveErrors: r.value.saveErrors,
    dryRun: input.dryRun,
  });
}
