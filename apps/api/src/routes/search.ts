import { searchKnowledge } from "@alexandria/application";
import {
  MAX_SEARCH_QUERY_CHARS,
  MAX_SEARCH_TOP_K,
  PageKind,
} from "@alexandria/contracts";
import { ErrorCode } from "@alexandria/errors";
import { withSession } from "@alexandria/runtime";
import type { Context } from "hono";
import { failure, refuse, TRANSPORT } from "../http.js";
import type { RouteContext } from "../route-context.js";

interface SearchRequest {
  q: string;
  topK: number;
  tags: string[];
  kinds: PageKind[];
}

/** Returns the parsed request, or the reason it was refused. */
function parseRequest(c: Context, defaultTopK: number): SearchRequest | string {
  const q = c.req.query("q") ?? "";
  const topKRaw = c.req.query("topK");
  const topK = topKRaw ? Number(topKRaw) : defaultTopK;
  if (q.trim().length === 0 || q.length > MAX_SEARCH_QUERY_CHARS) {
    return `q must contain 1-${MAX_SEARCH_QUERY_CHARS} characters`;
  }
  if (!Number.isInteger(topK) || topK < 1 || topK > MAX_SEARCH_TOP_K) {
    return `topK must be an integer from 1 to ${MAX_SEARCH_TOP_K}`;
  }
  const tags = c.req.queries("tag") ?? [];
  const parsedKinds = (c.req.queries("kind") ?? []).map((k) =>
    PageKind.safeParse(k),
  );
  if (parsedKinds.some((k) => !k.success)) {
    return `kind must be one of: ${PageKind.options.join(", ")}`;
  }
  const kinds = parsedKinds.flatMap((k) => (k.success ? [k.data] : []));
  return { q, topK, tags, kinds };
}

export function searchHandler({ container, config }: RouteContext) {
  return async (c: Context) => {
    const request = parseRequest(c, config.search.defaultTopK);
    if (typeof request === "string") {
      return refuse(c, ErrorCode.enum.VALIDATION_FAILED, request);
    }
    const { q, topK, tags, kinds } = request;
    const result = await withSession(
      container.sessions,
      TRANSPORT,
      "GET /search",
      { q, topK },
      () =>
        searchKnowledge(
          {
            query: q,
            topK,
            vectorWeight: config.search.defaultVectorWeight,
            minScore: 0,
            ...(tags.length > 0 ? { tags } : {}),
            ...(kinds.length > 0 ? { kinds } : {}),
          },
          { search: container.search },
        ),
    );
    if (!result.ok) return failure(c, result.error);
    return c.json(result.value);
  };
}
