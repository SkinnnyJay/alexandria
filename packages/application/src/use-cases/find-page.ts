import type { KnowledgePage } from "@alexandria/contracts";
import type { SourceId } from "@alexandria/domain";
import {
  GitLifecyclePhase,
  KnowledgeState,
  VaultPath,
} from "@alexandria/domain";
import type { KnowledgeVaultPort, PatchStorePort } from "../ports.js";

// Look up via the committed compile patch: a hand-written page may cite the same source
// and must not be overwritten.
export async function findPageForSource(
  sourceId: SourceId,
  vault: KnowledgeVaultPort | undefined,
  patches: PatchStorePort,
): Promise<KnowledgePage | undefined> {
  if (vault === undefined) return undefined;

  const committed = await patches.listPatchesByState(
    KnowledgeState.enum.committed,
  );
  if (!committed.ok) return undefined;

  const produced = committed.value
    .filter(
      (p) =>
        p.phase === GitLifecyclePhase.enum.compile &&
        p.sourceIds.includes(sourceId),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (produced === undefined) return undefined;

  const path = VaultPath.safeParse(produced.targetPath);
  if (!path.success) return undefined;

  const page = await vault.getPage(path.data);
  return page.ok ? page.value : undefined;
}
