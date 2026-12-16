import type { KnowledgePatch } from "@alexandria/contracts";
import { hashContent, VaultPath } from "@alexandria/domain";
import type { KnowledgeVaultPort } from "../ports.js";

/** Record what the target held when staged, so a later commit can refuse drift. */
export async function withBaseHash(
  patch: KnowledgePatch,
  vault: KnowledgeVaultPort | undefined,
): Promise<KnowledgePatch> {
  if (patch.op === "create" || vault === undefined) return patch;
  const path = VaultPath.safeParse(patch.targetPath);
  if (!path.success) return patch;
  const current = await vault.getRawPage(path.data);
  if (!current.ok || current.value === undefined) return patch;
  return { ...patch, baseContentHash: hashContent(current.value) };
}
