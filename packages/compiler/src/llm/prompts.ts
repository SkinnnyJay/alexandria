import type { Claim, Evidence, KnowledgePage } from "@alexandria/contracts";
import type { PatchHints } from "../types.js";

const MAX_PROMPT_EVIDENCE = 20;
const MAX_SOURCE_PROMPT_CHARS = 12_000;
const MAX_EXISTING_BODY_CHARS = 3_000;

export const CLAIMS_SYSTEM_PROMPT = `You are a knowledge extraction specialist. Extract concise, factual claims from evidence passages.
Return ONLY a JSON array. Each element must be an object with:
- "statement": string — a single, standalone factual claim
- "confidence": number 0.0-1.0 — how certain the claim is
- "status": "supported" | "disputed" | "unsupported"

No preamble, no explanation. Just the JSON array.`;

export const PAGE_SYSTEM_PROMPT = `You are a knowledge base author. Write concise, accurate knowledge pages in Markdown.
The page MUST begin with valid YAML frontmatter containing: id, kind, status, title, tags, sourceIds, claimIds, createdAt, updatedAt, vaultPath, schemaVersion.

Use this exact frontmatter structure:
---
id: <page_id>
kind: concept
status: draft
title: <descriptive title>
tags: [<relevant, tags>]
sourceIds: []
claimIds: []
createdAt: <iso_datetime>
updatedAt: <iso_datetime>
vaultPath: <path/to/page.md>
schemaVersion: 1
---

After the frontmatter, write well-organized Markdown content synthesizing the claims. Be concise and accurate.`;

export function claimsPrompt(evidence: Evidence[]): string {
  const excerpts = evidence
    .slice(0, MAX_PROMPT_EVIDENCE)
    .map((e, i) => `[${i + 1}] ${e.excerpt}`)
    .join("\n\n");
  return `Extract factual claims from these evidence passages:\n\n${excerpts}`;
}

export interface PagePromptInput {
  claims: Claim[];
  existingPage: KnowledgePage | undefined;
  hints: PatchHints | undefined;
  pageId: string;
  targetPath: string;
  now: string;
}

export function pagePrompt({
  claims,
  existingPage,
  hints,
  pageId,
  targetPath,
  now,
}: PagePromptInput): string {
  const claimList = claims.map((c) => `- ${c.statement}`).join("\n");
  const sourceContext =
    hints?.sourceText !== undefined && hints.sourceText.trim().length > 0
      ? `\n\nSource material:\n\`\`\`\n${hints.sourceText.slice(0, MAX_SOURCE_PROMPT_CHARS)}\n\`\`\``
      : "";
  const existingContext = existingPage
    ? `\n\nThe page already exists with this content — update and improve it:\n\`\`\`\n${existingPage.body.slice(0, MAX_EXISTING_BODY_CHARS)}\n\`\`\``
    : "";
  const titleLine =
    hints?.title !== undefined ? `\n- title: ${hints.title}` : "";

  return `Create a knowledge page synthesizing these claims:

${claimList}${sourceContext}${existingContext}

Use:
- id: ${pageId}
- createdAt: ${now}
- updatedAt: ${now}
- vaultPath: ${targetPath}${titleLine}`;
}
