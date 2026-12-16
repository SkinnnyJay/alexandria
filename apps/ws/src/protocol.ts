import {
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TOP_K,
} from "@alexandria/contracts";
import type { ErrorCode } from "@alexandria/errors";
import { z } from "zod";

const SearchMsg = z.object({
  op: z.literal("search"),
  query: z.string().min(1).max(MAX_SEARCH_QUERY_CHARS),
  topK: z.number().int().positive().max(MAX_SEARCH_TOP_K).optional(),
});

const AnswerMsg = z.object({
  op: z.literal("answer"),
  question: z.string().min(1).max(MAX_SEARCH_QUERY_CHARS),
});

export const ClientMsg = z.discriminatedUnion("op", [SearchMsg, AnswerMsg]);
export type SearchMsg = z.infer<typeof SearchMsg>;
export type AnswerMsg = z.infer<typeof AnswerMsg>;

export type WsReply =
  | { ok: true; result: unknown }
  | { ok: false; error: string; code?: ErrorCode };
