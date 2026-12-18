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

/** Maximum metadata values accepted by a single retrieval filter. */
export const MAX_SEARCH_FILTER_VALUES = 16;

/** Maximum characters in one retrieval tag filter. */
export const MAX_SEARCH_TAG_CHARS = 128;

/** Default vector weight for hybrid search (0 = lexical, 1 = vector). */
export const DEFAULT_VECTOR_WEIGHT = 0.5;

/** Default dimensions for the deterministic offline embedding provider. */
export const DEFAULT_HASH_EMBEDDING_DIMENSIONS = 384;

/** Maximum characters included when indexing a page embedding. */
export const MAX_EMBEDDING_INPUT_CHARS = 4_000;

/** Maximum WebSocket message payload accepted by the transport. */
export const MAX_WS_PAYLOAD_BYTES = 65_536;

/** Maximum HTTP request body accepted by the API (1 MiB). */
export const MAX_HTTP_BODY_BYTES = 1_048_576;

/**
 * Requests one WebSocket client may have in flight at once.
 *
 * `maxPayload` bounds how large a single message is, not how many are
 * handled concurrently, so without this a client writing faster than the
 * server answers grows its memory without limit. Excess requests are refused
 * rather than queued, because queueing is the same leak with an extra step.
 */
export const MAX_WS_INFLIGHT_PER_SOCKET = 32;

/** Default max bytes for source acquisition. */
export const DEFAULT_MAX_SOURCE_BYTES = 2_097_152;

/**
 * Most source text a compiled page will carry, in characters.
 *
 * A source may be up to `DEFAULT_MAX_SOURCE_BYTES`; embedding all of it in a
 * page would put a 2 MB Markdown file in Git, index it whole into FTS5, and
 * leave the librarian flagging it `too-long` forever. Roughly
 * `LONG_PAGE_WORD_THRESHOLD` words at ~6 characters each, so a full page sits
 * just under the "too long" line rather than past it.
 */
export const MAX_PAGE_SOURCE_CHARS = 30_000;

/**
 * Most claims the deterministic compiler will extract from one source.
 *
 * Extraction takes the opening sentence of each 500-word chunk, so a 1 MB
 * document yields ~400 of them — a numbered list that is no longer a summary,
 * and 400 ids in the page's frontmatter. The claims are a digest; the full
 * text is in the page body and the source revision.
 */
export const MAX_CLAIMS_PER_PAGE = 50;

/** Default network fetch timeout. */
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;

/** Default deadline for one LLM completion or embedding call. */
export const DEFAULT_LLM_CALL_TIMEOUT_MS = 120_000;

/** Default deadline for one plugin's onLoad hook. */
export const DEFAULT_PLUGIN_LOAD_TIMEOUT_MS = 30_000;

/** Max HTTP redirects when fetching. */
export const MAX_FETCH_REDIRECTS = 10;

/** Default vault write lock timeout. */
export const DEFAULT_LOCK_TIMEOUT_SEC = 30;

/** Default Ollama OpenAI-compatible API base URL. */
export const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434/v1";
