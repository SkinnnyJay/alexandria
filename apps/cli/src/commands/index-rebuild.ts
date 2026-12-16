import { syncIndex } from "@alexandria/application";
import { withSession } from "@alexandria/runtime";
import type { CliContext } from "../context.js";
import { orExit, TRANSPORT } from "../context.js";

export function registerIndexRebuild(context: CliContext): void {
  context.program
    .command("index:rebuild")
    .description("Rebuild the search index from the vault")
    .action(async () => {
      const log = context.getLogger();
      const { container } = await context.getContainer({
        needsProviders: true,
      });
      const result = await withSession(
        container.sessions,
        TRANSPORT,
        "index:rebuild",
        {},
        () => syncIndex({ search: container.search }),
      );
      console.warn(`✓ Indexed ${orExit(result, log).indexed} pages`);
    });
}
