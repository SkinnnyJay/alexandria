import { answerQuestion, verifyAnswer } from "@alexandria/application";
import type { AlexandriaConfig } from "@alexandria/config";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { CliContext, Logger } from "../context.js";
import {
  EXIT_FAILURE,
  orExit,
  RATIONALE_WIDTH,
  TRANSPORT,
  truncate,
} from "../context.js";

const COVERAGE_DECIMALS = 2;

type Answered = Extract<
  Awaited<ReturnType<typeof answerQuestion>>,
  { ok: true }
>["value"];

function askQuestion(
  container: AlexandriaContainer,
  config: AlexandriaConfig,
  question: string,
  verify: boolean,
) {
  return withSession(
    container.sessions,
    TRANSPORT,
    "answer",
    { question, verify },
    () =>
      answerQuestion(
        question,
        {
          search: container.search,
          ...(container.llm !== undefined ? { llm: container.llm } : {}),
        },
        {
          topK: config.search.defaultTopK,
          vectorWeight: config.search.defaultVectorWeight,
        },
        { model: config.llm.model },
      ),
  );
}

function printAnswer(answered: Answered): void {
  console.warn(answered.answer);
  const fallback =
    answered.fallbackReason !== undefined
      ? ` — LLM unavailable: ${answered.fallbackReason}`
      : "";
  console.warn(`\n(${answered.mode}${fallback})`);
  console.warn("Citations:");
  for (const c of answered.citations) console.warn(`  ${c}`);
}

async function printVerification(
  answered: Answered,
  log: Logger,
): Promise<void> {
  const v = await verifyAnswer(answered.answer, answered.context);
  if (!v.ok) {
    log.error(v.error, "verification failed");
    process.exit(EXIT_FAILURE);
  }
  const coverage = v.value.citationCoverage.toFixed(COVERAGE_DECIMALS);
  console.warn(`\nVerify: supported=${v.value.supported} coverage=${coverage}`);
  if (v.value.unsupportedClaims.length === 0) return;
  console.warn("Unsupported:");
  for (const claim of v.value.unsupportedClaims) {
    console.warn(`  - ${truncate(claim, RATIONALE_WIDTH)}`);
  }
}

export function registerAnswer(context: CliContext): void {
  context.program
    .command("answer <question>")
    .description("Answer a question from vault context with citations")
    .option("--verify", "Run citation coverage check")
    .action(async (question: string, options: { verify?: boolean }) => {
      const log = context.getLogger();
      const { container, config } = await context.getContainer({
        needsProviders: true,
      });
      const result = await askQuestion(
        container,
        config,
        question,
        options.verify === true,
      );
      const answered = orExit(result, log);
      printAnswer(answered);
      if (options.verify) await printVerification(answered, log);
    });
}
