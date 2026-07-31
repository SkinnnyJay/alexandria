/**
 * searchKnowledge: hybrid search returning ranked hits.
 * searchAndAssemble: search + assemble cited context for LLM injection.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type {
  RetrievalQuery,
  RetrievalResult,
  AssembledContext,
} from "@alexandria/contracts";
import type { SearchPort } from "../ports.js";

export async function searchKnowledge(
  query: RetrievalQuery,
  ports: { search: SearchPort },
): Promise<Result<RetrievalResult>> {
  return ports.search.search(query);
}

export async function searchAndAssemble(
  query: RetrievalQuery,
  ports: { search: SearchPort },
  maxContextTokens?: number,
): Promise<Result<AssembledContext>> {
  return ports.search.searchAndAssemble(query, maxContextTokens);
}
