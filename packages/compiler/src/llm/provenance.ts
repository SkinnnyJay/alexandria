import type { Claim, KnowledgePage } from "@alexandria/contracts";
import { buildPage, parseFrontmatter, serializePage } from "@alexandria/vault";
import type { PatchHints } from "../types.js";

// Never trust model-authored provenance: stamp the caller's values back over it.
export function stampProvenance(
  content: string,
  claims: Claim[],
  hints: PatchHints | undefined,
  existingPage: KnowledgePage | undefined,
): string | null {
  const parsed = parseFrontmatter(content);
  if (!parsed.ok) return null;
  const page = buildPage(parsed.value.frontmatter, parsed.value.body);
  if (!page.ok) return null;
  return serializePage({
    ...page.value,
    ...(hints?.title !== undefined ? { title: hints.title } : {}),
    sourceIds: hints?.sourceIds ?? [],
    claimIds: claims.map((c) => c.id),
    // The model never sees these keys, so re-attach them.
    ...(existingPage?.extraFrontmatter !== undefined
      ? { extraFrontmatter: existingPage.extraFrontmatter }
      : {}),
  });
}
