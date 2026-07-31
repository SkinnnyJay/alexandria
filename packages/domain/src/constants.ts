/**
 * Shared domain constants — single source of truth for thresholds and defaults.
 *
 * @packageDocumentation
 */

/** Pages below this word count are stubs needing expansion. */
export const STUB_WORD_THRESHOLD = 50;

/** Pages above this word count may need splitting. */
export const LONG_PAGE_WORD_THRESHOLD = 5000;

/** Days since last update before a page is considered stale. */
export const STALE_THRESHOLD_DAYS = 90;

/** Default max librarian candidates per pass. */
export const DEFAULT_LIBRARIAN_MAX_CANDIDATES = 50;

/** Default hybrid retrieval top-K. */
export const DEFAULT_SEARCH_TOP_K = 8;

/** Hard cap on retrieval top-K (and KNN k). */
export const MAX_SEARCH_TOP_K = 100;

/** Max characters of a search query that will be embedded / matched. */
export const MAX_SEARCH_QUERY_CHARS = 4_096;

/** Default vector weight for hybrid search (0 = lexical, 1 = vector). */
export const DEFAULT_VECTOR_WEIGHT = 0.5;

/** Default max bytes for source acquisition. */
export const DEFAULT_MAX_SOURCE_BYTES = 2 * 1024 * 1024;

/** Default network fetch timeout. */
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

/** Max HTTP redirects when fetching. */
export const MAX_FETCH_REDIRECTS = 10;

/** Default vault write lock timeout. */
export const DEFAULT_LOCK_TIMEOUT_SEC = 30;

/** Default Ollama OpenAI-compatible API base URL. */
export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434/v1";
