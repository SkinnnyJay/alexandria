/**
 * @packageDocumentation
 */
export * from "./source.js";
export * from "./page.js";
export * from "./claim.js";
export * from "./vault-claim.js";
export * from "./patch.js";
export * from "./workflow.js";
export * from "./session.js";
export * from "./decision.js";
export * from "./evaluation.js";
export * from "./plugin.js";
export * from "./llm.js";
export * from "./retrieval.js";
export * from "./research.js";

/** Re-export ID schemas/helpers so transports need not import @alexandria/domain. */
export {
  PatchId,
  PageId,
  SourceId,
  VaultPath,
  KnowledgeState,
  PageKind,
  newPatchId,
  newPageId,
  DEFAULT_LIBRARIAN_MAX_CANDIDATES,
  STUB_WORD_THRESHOLD,
  DEFAULT_SEARCH_TOP_K,
  DEFAULT_VECTOR_WEIGHT,
  DEFAULT_HASH_EMBEDDING_DIMENSIONS,
  MAX_EMBEDDING_INPUT_CHARS,
  MAX_SEARCH_FILTER_VALUES,
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TAG_CHARS,
  MAX_SEARCH_TOP_K,
  MAX_WS_PAYLOAD_BYTES,
  MAX_WS_INFLIGHT_PER_SOCKET,
} from "@alexandria/domain";
