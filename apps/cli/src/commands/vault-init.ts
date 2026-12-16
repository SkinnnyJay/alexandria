import { resolve } from "node:path";
import { initVault } from "@alexandria/application";
import { createDefaultConfig } from "@alexandria/config";
import { createContainer } from "@alexandria/runtime";
import type { CliContext } from "../context.js";
import { orExit } from "../context.js";

export function registerVaultInit({ program, getLogger }: CliContext): void {
  program
    .command("vault:init <path>")
    .description("Initialize a new Alexandria vault")
    .action(async (vaultPath: string) => {
      const log = getLogger();
      const config = createDefaultConfig(resolve(vaultPath));
      const container = await createContainer(config);
      const result = await initVault(resolve(vaultPath), {
        writer: container.writer,
      });
      orExit(result, log, "vault:init failed");
      console.warn(`✓ Vault initialized at: ${resolve(vaultPath)}`);
    });
}
