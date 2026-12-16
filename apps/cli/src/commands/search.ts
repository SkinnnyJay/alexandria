import { searchAndAssemble, searchKnowledge } from "@alexandria/application";
import type { AlexandriaConfig } from "@alexandria/config";
import { DEFAULT_SEARCH_TOP_K, PageKind } from "@alexandria/contracts";
import type { RetrievalQuery } from "@alexandria/contracts";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { CliContext, Logger } from "../context.js";
import {
  collectRepeated,
  EXIT_FAILURE,
  orExit,
  parsePositiveInteger,
  TRANSPORT,
} from "../context.js";

const SCORE_DECIMALS = 3;
const EXCERPT_PREVIEW_CHARS = 120;

interface SearchOptions {
  topK: string;
  context?: boolean;
  tag: string[];
  kind: string[];
}

function parseKinds(raw: string[]): PageKind[] {
  const kinds = raw.map((k) => PageKind.safeParse(k));
  if (kinds.some((k) => !k.success)) {
    console.error(
      `Invalid --kind. Expected one of: ${PageKind.options.join(", ")}`,
    );
    process.exit(EXIT_FAILURE);
  }
  return kinds.flatMap((k) => (k.success ? [k.data] : []));
}

function buildQuery(
  query: string,
  options: SearchOptions,
  config: AlexandriaConfig,
): RetrievalQuery {
  const topK = parsePositiveInteger(options.topK, "--top-k");
  const kinds = parseKinds(options.kind);
  return {
    query,
    topK,
    vectorWeight: config.search.defaultVectorWeight,
    minScore: 0,
    ...(options.tag.length > 0 ? { tags: options.tag } : {}),
    ...(kinds.length > 0 ? { kinds } : {}),
  };
}

async function printContext(
  container: AlexandriaContainer,
  retrieval: RetrievalQuery,
  log: Logger,
): Promise<void> {
  const { query, topK } = retrieval;
  const result = await withSession(
    container.sessions,
    TRANSPORT,
    "search",
    { query, topK, context: true },
    () => searchAndAssemble(retrieval, { search: container.search }),
  );
  const assembled = orExit(result, log);
  console.warn(assembled.contextText);
  console.warn(`\n${assembled.citationFooter}`);
}

async function printHits(
  container: AlexandriaContainer,
  retrieval: RetrievalQuery,
  log: Logger,
): Promise<void> {
  const { query, topK } = retrieval;
  const result = await withSession(
    container.sessions,
    TRANSPORT,
    "search",
    { query, topK },
    () => searchKnowledge(retrieval, { search: container.search }),
  );
  const { hits, durationMs } = orExit(result, log);

  if (hits.length === 0) {
    console.warn("No results found.");
    return;
  }
  for (const hit of hits) {
    const score = hit.score.toFixed(SCORE_DECIMALS);
    console.warn(`[${score}] ${hit.title} — ${hit.vaultPath}`);
    const excerpt = hit.excerpt.slice(0, EXCERPT_PREVIEW_CHARS);
    console.warn(`       ${excerpt.replace(/\n/g, " ")}`);
  }
  console.warn(`\n${hits.length} results in ${durationMs}ms`);
}

export function registerSearch(context: CliContext): void {
  context.program
    .command("search <query>")
    .description("Search the knowledge vault")
    .option(
      "-k, --top-k <n>",
      "Number of results",
      String(DEFAULT_SEARCH_TOP_K),
    )
    .option("--context", "Assemble context for LLM (include body excerpts)")
    .option(
      "--tag <tag>",
      "Only pages carrying this tag (repeatable)",
      collectRepeated,
      [],
    )
    .option(
      "--kind <kind>",
      `Only pages of this kind (${PageKind.options.join("|")}, repeatable)`,
      collectRepeated,
      [],
    )
    .action(async (query: string, options: SearchOptions) => {
      const log = context.getLogger();
      const { container, config } = await context.getContainer({
        needsProviders: true,
      });
      const retrieval = buildQuery(query, options, config);
      const print = options.context ? printContext : printHits;
      await print(container, retrieval, log);
    });
}
