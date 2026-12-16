#!/usr/bin/env node
/**
 * Alexandria CLI — thin Commander transport.
 *
 * @packageDocumentation
 */
import { isMainModule } from "@alexandria/runtime";
import { EXIT_FAILURE } from "./context.js";
import { endCommandProbe } from "./probe.js";
import { buildProgram } from "./program.js";

export { parsePositiveInteger } from "./context.js";

const { program, closeContainers } = buildProgram();

if (isMainModule(import.meta.url)) {
  program
    .parseAsync(process.argv)
    .then(
      () => closeContainers(),
      async (e: unknown) => {
        await endCommandProbe("failed");
        await closeContainers();
        const msg = e instanceof Error ? e.message : String(e);
        console.error(`✗ ${msg}`);
        process.exitCode = EXIT_FAILURE;
      },
    )
    .catch(() => {
      process.exitCode = EXIT_FAILURE;
    });
}
