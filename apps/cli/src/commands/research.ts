import { runExperiment } from "@alexandria/application";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { CliContext } from "../context.js";
import {
  collectRepeated,
  orExit,
  parsePositiveInteger,
  TRANSPORT,
} from "../context.js";

interface ResearchOptions {
  name: string;
  description: string;
  env: string[];
  volume: string[];
  timeout?: string;
}

function experiment(
  container: AlexandriaContainer,
  image: string,
  options: ResearchOptions,
) {
  const timeoutMs =
    options.timeout === undefined
      ? undefined
      : parsePositiveInteger(options.timeout, "--timeout");
  return withSession(
    container.sessions,
    TRANSPORT,
    "research:run",
    { image, name: options.name },
    () =>
      runExperiment(
        {
          name: options.name,
          description: options.description,
          image,
          ...(options.env.length > 0 ? { env: options.env } : {}),
          ...(options.volume.length > 0 ? { volumes: options.volume } : {}),
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        },
        { research: container.research, patches: container.patches },
      ),
  );
}

export function registerResearch(context: CliContext): void {
  context.program
    .command("research:run <image>")
    .description("Run a LabWiki Docker experiment")
    .requiredOption("--name <name>", "Experiment name")
    .option("--description <desc>", "Experiment description", "")
    .option(
      "--env <KEY=VALUE>",
      "Environment variable for the container (repeatable)",
      collectRepeated,
      [],
    )
    .option(
      "--volume <HOST:CONTAINER>",
      "Bind mount for the container (repeatable)",
      collectRepeated,
      [],
    )
    .option("--timeout <ms>", "Kill the container after this many milliseconds")
    .action(async (image: string, options: ResearchOptions) => {
      const log = context.getLogger();
      const { container } = await context.getContainer();
      const result = await experiment(container, image, options);
      const { run, patch } = orExit(result, log);
      console.warn(`✓ Run ${run.id} — status: ${run.status}`);
      console.warn(`  Metrics: ${run.metrics.length}`);
      for (const m of run.metrics) console.warn(`    ${m.name}: ${m.value}`);
      console.warn(`  Wiki patch staged: ${patch.targetPath}`);
    });
}
