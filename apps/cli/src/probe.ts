import { beginProbe } from "@alexandria/observability";
import type { Probe } from "@alexandria/observability";
import type { Command } from "commander";

export type CommandOutcome = "ok" | "failed";

let commandProbe: Probe | null = null;

export async function endCommandProbe(outcome: CommandOutcome): Promise<void> {
  const probe = commandProbe;
  commandProbe = null;
  await probe?.end({ outcome });
}

export function attachCommandProbe(program: Command): void {
  program.hook("preAction", (_thisCommand, actionCommand) => {
    const opts = program.opts<{ vault?: string }>();
    commandProbe = beginProbe(`cli:${actionCommand.name()}`, {
      diskPath: opts.vault ?? process.cwd(),
    });
  });
  program.hook("postAction", async () => {
    await endCommandProbe("ok");
  });
}
