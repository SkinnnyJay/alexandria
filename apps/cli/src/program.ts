import { createRequire } from "node:module";
import { Command } from "commander";
import { registerAnswer } from "./commands/answer.js";
import {
  registerClaims,
  registerPatchHistory,
  registerSession,
} from "./commands/audit.js";
import { registerEval } from "./commands/eval.js";
import { registerIndexRebuild } from "./commands/index-rebuild.js";
import { registerIntake } from "./commands/intake.js";
import { registerLibrarian } from "./commands/librarian.js";
import { registerPatchList, registerSources } from "./commands/listings.js";
import { registerPageArchive } from "./commands/page-archive.js";
import { registerPatchApprove } from "./commands/patch-approve.js";
import { registerPatchCommit } from "./commands/patch-commit.js";
import { registerPatchReject } from "./commands/patch-reject.js";
import { registerPatchShow } from "./commands/patch-show.js";
import { registerResearch } from "./commands/research.js";
import { registerSearch } from "./commands/search.js";
import { registerVaultInit } from "./commands/vault-init.js";
import type { CliContext } from "./context.js";
import { createCliContext } from "./context.js";
import { attachCommandProbe } from "./probe.js";

const { version: CLI_VERSION } = createRequire(import.meta.url)(
  "../package.json",
) as { version: string };

// Registration order is the order `alex --help` lists commands in.
const COMMANDS: ReadonlyArray<(context: CliContext) => void> = [
  registerVaultInit,
  registerIntake,
  registerSearch,
  registerAnswer,
  registerPatchList,
  registerSources,
  registerPageArchive,
  registerPatchShow,
  registerPatchCommit,
  registerPatchApprove,
  registerPatchReject,
  registerSession,
  registerPatchHistory,
  registerClaims,
  registerLibrarian,
  registerIndexRebuild,
  registerResearch,
  registerEval,
];

export function buildProgram(): CliContext {
  const program = new Command();
  program
    .name("alex")
    .description("Alexandria knowledge platform CLI")
    .version(CLI_VERSION)
    .option("--vault <path>", "Override vault path")
    .option(
      "--log-level <level>",
      "Log level: trace|debug|info|warn|error",
      "info",
    );
  attachCommandProbe(program);
  const context = createCliContext(program);
  for (const register of COMMANDS) register(context);
  return context;
}
