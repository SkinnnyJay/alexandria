/**
 * Build a SearchPort from a SearchIndexPort + vault (assemble + vault rebuild).
 *
 * Keeps composition-root wiring thin: hit→page load and clear-before-reindex
 * live here, not in bootstrap.
 *
 * @packageDocumentation
 */
import type {
  KnowledgePage,
  RetrievalQuery,
  AssembledContext,
  RetrievalHit,
} from "@alexandria/contracts";
import type { KnowledgeVaultPort, SearchPort } from "@alexandria/application";
import type { Result } from "@alexandria/errors";
import { ok, err, appError, ErrorCode } from "@alexandria/errors";
import { VaultPath as VaultPathZod } from "@alexandria/domain";
import type { VaultPath } from "@alexandria/domain";
import { createLogger } from "@alexandria/observability";
import type { SearchIndexPort } from "./ports.js";
import { assembleContext } from "./context-assembler.js";

const logger = createLogger("search-port");

export interface CreateSearchPortOptions {
  index: SearchIndexPort;
  vault: KnowledgeVaultPort;
  defaultTopK: number;
}

async function loadPages(vault: KnowledgeVaultPort, hits: RetrievalHit[]) {
  const pageMap = new Map<string, KnowledgePage>();
  const loadErrors: string[] = [];
  for (const hit of hits) {
    const pathResult = VaultPathZod.safeParse(hit.vaultPath);
    if (!pathResult.success) {
      loadErrors.push(`${hit.pageId}: invalid vaultPath`);
      continue;
    }
    const pageResult = await vault.getPage(pathResult.data as VaultPath);
    if (!pageResult.ok) {
      loadErrors.push(`${hit.pageId}: ${pageResult.error.message}`);
      continue;
    }
    pageMap.set(hit.pageId, pageResult.value);
  }
  return { pageMap, loadErrors };
}

export function createSearchPort(options: CreateSearchPortOptions): SearchPort {
  const { index, vault, defaultTopK } = options;

  const port: SearchPort = {
    search: (query: RetrievalQuery) => index.search(query),

    async searchAndAssemble(
      query: RetrievalQuery,
      maxContextTokens?: number,
    ): Promise<Result<AssembledContext>> {
      const result = await port.search(query);
      if (!result.ok) return result;

      const hits = result.value.hits;
      const { pageMap, loadErrors } = await loadPages(
        vault,
        hits.slice(0, query.topK ?? defaultTopK),
      );

      if (hits.length > 0 && pageMap.size === 0) {
        return err(
          appError(
            ErrorCode.enum.PAGE_NOT_FOUND,
            `Search returned ${hits.length} hit(s) but none could be loaded from the vault`,
            { loadErrors },
          ),
        );
      }

      if (loadErrors.length > 0) {
        logger.warn(
          { loadErrors, loaded: pageMap.size, hits: hits.length },
          "Partial page load during context assembly",
        );
      }

      return ok(assembleContext(hits, pageMap, maxContextTokens));
    },

    indexPage: (page: KnowledgePage) => index.index(page),
    removeFromIndex: (pageId) => index.removeFromIndex(pageId),

    rebuildIndex: async () => {
      const pagesResult = await vault.listPages();
      if (!pagesResult.ok) return pagesResult;

      const cleared = await index.clearAll();
      if (!cleared.ok) return cleared;

      for (const page of pagesResult.value) {
        const indexed = await index.index(page);
        if (!indexed.ok) return indexed;
      }
      return ok({ indexed: pagesResult.value.length });
    },
  };

  return port;
}
