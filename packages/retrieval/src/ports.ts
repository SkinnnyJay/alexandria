/**
 * Port interfaces for the retrieval package.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type { PageId } from "@alexandria/domain";
import type {
  KnowledgePage,
  RetrievalQuery,
  RetrievalResult,
} from "@alexandria/contracts";

export interface SearchIndexPort {
  index(page: KnowledgePage): Promise<Result<void>>;
  removeFromIndex(pageId: PageId): Promise<Result<void>>;
  search(query: RetrievalQuery): Promise<Result<RetrievalResult>>;
  /** Rebuild FTS structures from the index store (not a vault re-sync). */
  rebuild(): Promise<Result<{ indexed: number }>>;
  /** Drop all indexed rows before a full vault → index rebuild. */
  clearAll(): Promise<Result<void>>;
}
