import { searchAndAssemble, searchKnowledge } from "@alexandria/application";
import { withSession } from "@alexandria/runtime";
import { errorContent, jsonResult, textResult } from "../results.js";
import { SearchInput } from "../schemas.js";
import type { ToolCall } from "../tool-call.js";
import { JSON_INDENT, TRANSPORT } from "../tool-call.js";

export async function handleSearch({ container, name, rawArgs }: ToolCall) {
  const input = SearchInput.parse(rawArgs);
  const query = {
    query: input.query,
    topK: input.topK,
    vectorWeight: container.config.search.defaultVectorWeight,
    minScore: 0,
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.kinds !== undefined ? { kinds: input.kinds } : {}),
  };

  if (input.assembleContext) {
    const r = await withSession(
      container.sessions,
      TRANSPORT,
      name,
      input,
      () => searchAndAssemble(query, { search: container.search }),
    );
    if (!r.ok) return errorContent(r.error);
    return textResult(`${r.value.contextText}\n\n${r.value.citationFooter}`);
  }

  const r = await withSession(container.sessions, TRANSPORT, name, input, () =>
    searchKnowledge(query, { search: container.search }),
  );
  if (!r.ok) return errorContent(r.error);
  return jsonResult(r.value, JSON_INDENT);
}
