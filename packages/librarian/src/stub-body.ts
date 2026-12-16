import type { KnowledgePage } from "@alexandria/contracts";

export function expandStubBody(page: KnowledgePage): string {
  const existing = page.body.trim();
  const lead =
    existing.length > 0
      ? existing
      : `${page.title} is a knowledge page that needs further development.`;

  const tagLine =
    page.tags.length > 0
      ? page.tags.map((t) => `- Related: ${t}`).join("\n")
      : "- Related: _(add tags)_";

  const openQuestions = [
    `- What are the core claims about ${page.title}?`,
    "- Which primary sources support those claims?",
    "- How does this relate to neighboring concepts in the vault?",
  ].join("\n");

  return [
    lead,
    "",
    "## Overview",
    "",
    `**${page.title}** — expand this section with a concise definition and scope.`,
    "",
    "## Key points",
    "",
    `- Summary seed: ${lead.split(/[.!?]/)[0]?.trim() ?? page.title}`,
    "- Evidence: _(link sources)_",
    "- Status: draft stub pending curation",
    "",
    "## Open questions",
    "",
    openQuestions,
    "",
    "## See also",
    "",
    tagLine,
    "",
  ].join("\n");
}
