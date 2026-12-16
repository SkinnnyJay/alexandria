import { resolve } from "node:path";
import {
  assertLlmKeysPresent,
  createDefaultConfig,
  tryLoadConfig,
} from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";
import { PatchId } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import { createLogger, initLogger } from "@alexandria/observability";
import { createContainer } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { Command } from "commander";

export const TRANSPORT = "cli";
export const EXIT_FAILURE = 1;
export const RATIONALE_WIDTH = 80;
export const REASON_FLAG = "--reason <reason>";

export type Logger = ReturnType<typeof createLogger>;

export function parsePositiveInteger(raw: string, optionName: string): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${optionName} must be a positive integer`);
  }
  return value;
}

export function truncate(text: string, width: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
}

export function collectRepeated(value: string, previous: string[]): string[] {
  return [...previous, value];
}

export function orExit<T>(
  result: Result<T>,
  log: Logger,
  failureMessage?: string,
): T {
  if (result.ok) return result.value;
  if (failureMessage === undefined) log.error(result.error);
  else log.error({ error: result.error }, failureMessage);
  return process.exit(EXIT_FAILURE);
}

export function parsePatchId(raw: string): PatchId {
  const id = PatchId.safeParse(raw);
  if (id.success) return id.data;
  console.error(`Invalid patch ID: ${raw}`);
  return process.exit(EXIT_FAILURE);
}

export interface CliContext {
  program: Command;
  getLogger(): Logger;
  getContainer(options?: { needsProviders?: boolean }): Promise<{
    container: AlexandriaContainer;
    config: AlexandriaConfig;
  }>;
  closeContainers(): Promise<void>;
}

function resolveConfig(program: Command): AlexandriaConfig {
  const opts = program.opts<{ vault?: string }>();
  const searchDir = process.cwd();
  const base =
    tryLoadConfig(searchDir) ?? createDefaultConfig(opts.vault ?? searchDir);
  return opts.vault
    ? { ...base, vault: { ...base.vault, path: resolve(opts.vault) } }
    : base;
}

export function createCliContext(program: Command): CliContext {
  const openContainers: AlexandriaContainer[] = [];
  return {
    program,
    getLogger() {
      const opts = program.opts<{ logLevel: string }>();
      initLogger({ level: opts.logLevel, name: "alex" });
      return createLogger(TRANSPORT);
    },
    async getContainer({ needsProviders = false } = {}) {
      const config = resolveConfig(program);
      if (needsProviders) assertLlmKeysPresent(config);
      const container = await createContainer(config);
      openContainers.push(container);
      return { container, config };
    },
    async closeContainers() {
      const opened = openContainers.splice(0, openContainers.length);
      await Promise.allSettled(opened.map((c) => c.close()));
    },
  };
}
