/**
 * MCP tool input schemas (Zod) — shared by handlers and contract tests.
 *
 * @packageDocumentation
 */
import { z } from "zod";
import { DEFAULT_LIBRARIAN_MAX_CANDIDATES } from "@alexandria/contracts";

export const SearchInput = z.object({
  query: z.string().min(1),
  topK: z.number().int().positive().default(8),
  tags: z.array(z.string()).optional(),
  assembleContext: z.boolean().default(false),
});
export type SearchInput = z.infer<typeof SearchInput>;

export const IntakeInput = z.object({
  uri: z.string().min(1),
  trust: z.enum(["untrusted", "standard", "trusted"]).default("standard"),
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

export const RejectPatchInput = z.object({
  patchId: z.string().min(1),
  reason: z.string().default("rejected via MCP"),
});

export const AnswerInput = z.object({
  question: z.string().min(1),
  topK: z.number().int().positive().optional(),
});

export const ResearchInput = z.object({
  image: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(""),
});
