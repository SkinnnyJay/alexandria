/**
 * Context assembly: converts retrieval hits + pages into a token-budgeted LLM context block.
 *
 * @packageDocumentation
 */
import type { PageId } from "@alexandria/domain";
import type {
  RetrievalHit,
  AssembledContext,
  ContextChunk,
  KnowledgePage,
} from "@alexandria/contracts";

const DEFAULT_MAX_TOKENS = 6_000;
const CHARS_PER_TOKEN = 4;

function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/**
 * Greedily assemble context from hits within a token budget.
 * Hits must already be ordered by descending score.
 */
export function assembleContext(
  hits: RetrievalHit[],
  pages: Map<PageId, KnowledgePage>,
  maxTokens: number = DEFAULT_MAX_TOKENS,
): AssembledContext {
  const chunks: ContextChunk[] = [];
  let usedTokens = 0;
  let citationIndex = 1;

  for (const hit of hits) {
    const page = pages.get(hit.pageId as PageId);
    if (!page) continue;

    const content = page.body;
    const tokens = estimateTokens(content);
    if (usedTokens + tokens > maxTokens) break;

    usedTokens += tokens;
    chunks.push({
      pageId: hit.pageId as PageId,
      vaultPath: hit.vaultPath,
      title: hit.title,
      content,
      score: hit.score,
      citationIndex,
    });
    citationIndex++;
  }

  const contextText = chunks
    .map((c) => `[${c.citationIndex}] **${c.title}**\n\n${c.content}\n\n---\n`)
    .join("\n");

  const citationFooter = chunks
    .map((c) => `[${c.citationIndex}] ${c.title} — ${c.vaultPath}`)
    .join("\n");

  return {
    contextText,
    chunks,
    estimatedTokens: estimateTokens(contextText),
    citationFooter,
  };
}
