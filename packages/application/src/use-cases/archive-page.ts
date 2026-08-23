/**
 * archivePage: stage a delete patch for an existing page.
 *
 * `PatchOp.delete` and `SearchPort.removeFromIndex` both existed with nothing
 * able to reach them — there was no way to retire a page. This routes deletion
 * through the same staged → approved → committed path as every other change,
 * so removals are reviewable and land in the audit trail.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { err, appError } from "@alexandria/errors";
import type { KnowledgePatch } from "@alexandria/contracts";
import { KnowledgePatchSchema } from "@alexandria/contracts";
import { newPatchId, VaultPath, hashContent } from "@alexandria/domain";
import type { KnowledgeVaultPort, PatchStorePort } from "../ports.js";

export interface ArchivePagePorts {
  vault: KnowledgeVaultPort;
  patches: PatchStorePort;
}

export async function archivePage(
  path: string,
  reason: string,
  ports: ArchivePagePorts,
): Promise<Result<KnowledgePatch>> {
  const parsedPath = VaultPath.safeParse(path);
  if (!parsedPath.success) {
    return err(appError("VAULT_PATH_VIOLATION", `Invalid vault path: ${path}`));
  }

  // Read the page first: the delete needs its id so the read model can drop
  // the row, and a typo should fail here rather than commit an empty removal.
  const page = await ports.vault.getPage(parsedPath.data);
  if (!page.ok) return page;

  // The delete is against the page as it stands now; if it changes before
  // approval, the commit-time check refuses rather than removing something
  // the reviewer never saw.
  const raw = await ports.vault.getRawPage(parsedPath.data);
  const now = new Date().toISOString();
  const patch = KnowledgePatchSchema.parse({
    id: newPatchId(),
    schemaVersion: 1,
    op: "delete",
    state: "staged",
    phase: "system",
    targetPageId: page.value.id,
    targetPath: parsedPath.data,
    proposedContent: "",
    ...(raw.ok && raw.value !== undefined
      ? { baseContentHash: hashContent(raw.value) }
      : {}),
    rationale: reason,
    sourceIds: page.value.sourceIds,
    claimIds: page.value.claimIds,
    createdAt: now,
    updatedAt: now,
  });

  return ports.patches.savePatch(patch);
}
