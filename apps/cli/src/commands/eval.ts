import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { searchKnowledge } from "@alexandria/application";
import type { CliContext, Logger } from "../context.js";
import { EXIT_FAILURE, orExit } from "../context.js";

const JSON_INDENT = 2;

interface EvalCase {
  query: string;
  relevantPaths: string[];
}

function defaultFixturePath(): string {
  return fileURLToPath(
    new URL(
      "../../../../packages/evaluation/fixtures/retrieval-basic.json",
      import.meta.url,
    ),
  );
}

async function loadCases(
  fixturePath: string,
  log: Logger,
): Promise<EvalCase[]> {
  try {
    return JSON.parse(await readFile(fixturePath, "utf-8")) as EvalCase[];
  } catch (e) {
    log.error({ err: e, fixturePath }, "Failed to load eval fixture");
    return process.exit(EXIT_FAILURE);
  }
}

export function registerEval(context: CliContext): void {
  context.program
    .command("eval")
    .description("Run retrieval evaluation suite against the vault")
    .option("--fixture <path>", "JSON fixture of {query, relevantPaths}[]")
    .action(async (options: { fixture?: string }) => {
      const log = context.getLogger();
      const { container, config } = await context.getContainer({
        needsProviders: true,
      });
      const { runRetrievalGate } = await import("@alexandria/evaluation");
      const cases = await loadCases(
        options.fixture ?? defaultFixturePath(),
        log,
      );
      const head = await container.vault.getHeadSha();
      const result = await runRetrievalGate(
        cases,
        async (query) => {
          const r = await searchKnowledge(query, { search: container.search });
          if (!r.ok) throw new Error(r.error.message);
          return r.value;
        },
        {
          topK: config.search.defaultTopK,
          ...(head.ok && head.value !== "" ? { commitSha: head.value } : {}),
        },
      );
      const gate = orExit(result, log);
      console.warn(JSON.stringify(gate.report, null, JSON_INDENT));
      process.exit(gate.passed ? 0 : EXIT_FAILURE);
    });
}
