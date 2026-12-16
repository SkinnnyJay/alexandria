/**
 * MCP tool input schemas (Zod) — shared by handlers and contract tests.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import {
  DEFAULT_LIBRARIAN_MAX_CANDIDATES,
  DEFAULT_SEARCH_TOP_K,
  TrustLevel,
  MAX_SEARCH_FILTER_VALUES,
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TAG_CHARS,
  KnowledgeState,
  PageKind,
  MAX_SEARCH_TOP_K,
} from "@alexandria/contracts";

export const SearchInput = z.object({
  query: z.string().min(1).max(MAX_SEARCH_QUERY_CHARS),
  topK: z
    .number()
    .int()
    .positive()
    .max(MAX_SEARCH_TOP_K)
    .default(DEFAULT_SEARCH_TOP_K),
  tags: z
    .array(z.string().min(1).max(MAX_SEARCH_TAG_CHARS))
    .max(MAX_SEARCH_FILTER_VALUES)
    .optional(),
  kinds: z.array(PageKind).max(MAX_SEARCH_FILTER_VALUES).optional(),
  assembleContext: z.boolean().default(false),
});
export type SearchInput = z.infer<typeof SearchInput>;

export const IntakeInput = z.object({
  uri: z.string().min(1),
  trust: TrustLevel.default(TrustLevel.enum.standard),
  title: z.string().optional(),
});
export type IntakeInput = z.infer<typeof IntakeInput>;

export const LibrarianInput = z.object({
  dryRun: z.boolean().default(false),
  maxCandidates: z
    .number()
    .int()
    .positive()
    .default(DEFAULT_LIBRARIAN_MAX_CANDIDATES),
});

export const ApprovePatchInput = z.object({
  patchId: z.string().min(1),
  reason: z.string().default("approved via MCP"),
  autoCommit: z.boolean().default(true),
});

/** Which patches to list; defaults to the review queue. */
export const ReviewStatusInput = z.object({
  state: KnowledgeState.default(KnowledgeState.enum.staged),
});

/** Read one patch for review — diff by default, full content on request. */
export const ShowPatchInput = z.object({
  patchId: z.string().min(1),
  includeContent: z.boolean().default(false),
});

export const RejectPatchInput = z.object({
  patchId: z.string().min(1),
  reason: z.string().default("rejected via MCP"),
});

export const AnswerInput = z.object({
  question: z.string().min(1).max(MAX_SEARCH_QUERY_CHARS),
  topK: z.number().int().positive().max(MAX_SEARCH_TOP_K).optional(),
});

/** Exactly one of sessionId / patchId — session history or patch decisions. */
export const AuditInput = z
  .object({
    sessionId: z.string().min(1).optional(),
    patchId: z.string().min(1).optional(),
  })
  .refine((v) => (v.sessionId === undefined) !== (v.patchId === undefined), {
    message: "Provide exactly one of sessionId or patchId",
  });

export const ResearchInput = z.object({
  image: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
  /** Environment variables for the container, as `KEY=VALUE`. */
  env: z.array(z.string().min(1)).optional(),
  /** Bind mounts for the container, as `HOST:CONTAINER`. */
  volumes: z.array(z.string().min(1)).optional(),
  /** Kill the container after this many milliseconds. */
  timeoutMs: z.number().int().positive().optional(),
});

export type LibrarianInput = z.infer<typeof LibrarianInput>;

export type ApprovePatchInput = z.infer<typeof ApprovePatchInput>;

export type AuditInput = z.infer<typeof AuditInput>;
