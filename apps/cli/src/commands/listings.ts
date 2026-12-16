import { listPatches, listSources } from "@alexandria/application";
import { KnowledgeState } from "@alexandria/contracts";
import type { CliContext } from "../context.js";
import {
  EXIT_FAILURE,
  orExit,
  parsePositiveInteger,
  RATIONALE_WIDTH,
  truncate,
} from "../context.js";

const OP_WIDTH = 8;
const KIND_WIDTH = 10;
const TRUST_WIDTH = 9;

export function registerPatchList(context: CliContext): void {
  context.program
    .command("patch:list")
    .description("List patches in a lifecycle state (default: staged)")
    .option(
      "--state <state>",
      `Lifecycle state (${KnowledgeState.options.join("|")})`,
      KnowledgeState.enum.staged,
    )
    .action(async (options: { state: string }) => {
      const log = context.getLogger();
      const state = KnowledgeState.safeParse(options.state);
      if (!state.success) {
        console.error(
          `Invalid --state ${options.state}. Expected one of: ${KnowledgeState.options.join(", ")}`,
        );
        process.exit(EXIT_FAILURE);
      }
      const { container } = await context.getContainer();
      const result = await listPatches(
        { patches: container.patches },
        state.data,
      );
      const patches = orExit(result, log);
      if (patches.length === 0) {
        console.warn(`No ${state.data} patches.`);
        return;
      }
      for (const patch of patches) {
        console.warn(
          `${patch.id}  ${patch.op.padEnd(OP_WIDTH)}  ${patch.targetPath}`,
        );
        console.warn(`  ${truncate(patch.rationale, RATIONALE_WIDTH)}`);
      }
    });
}

export function registerSources(context: CliContext): void {
  context.program
    .command("sources")
    .description("List sources ingested into this vault, newest first")
    .option("--limit <n>", "Maximum sources to show", "50")
    .action(async (options: { limit: string }) => {
      const log = context.getLogger();
      const { container } = await context.getContainer();
      const result = await listSources(
        { sources: container.sources },
        parsePositiveInteger(options.limit, "--limit"),
      );
      const sources = orExit(result, log);
      if (sources.length === 0) {
        console.warn("No sources ingested yet.");
        return;
      }
      for (const source of sources) {
        console.warn(
          `${source.id}  ${source.kind.padEnd(KIND_WIDTH)}  ${source.trust.padEnd(TRUST_WIDTH)}  ${source.uri}`,
        );
        if (source.title !== undefined) console.warn(`  ${source.title}`);
      }
    });
}
