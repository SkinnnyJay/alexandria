/**
 * Composition root: creates concrete adapters and returns them as typed ports.
 *
 * @packageDocumentation
 */
import { GitVaultAdapter } from "@alexandria/adapter-git";
import { SpendLedger } from "@alexandria/adapter-llm";
import type {
  ClaimStorePort,
  CompilerPort,
  DecisionStorePort,
  IntakePort,
  KnowledgeVaultPort,
  KnowledgeWriterPort,
  LibrarianPort,
  LlmPort,
  PatchStorePort,
  ResearchPort,
  SearchPort,
  SessionStorePort,
  SourceStorePort,
  WorkflowRunStorePort,
} from "@alexandria/application";
import type { AlexandriaConfig } from "@alexandria/config";
import { initLogger, isLoggerInitialized } from "@alexandria/observability";
import { PluginRegistry } from "@alexandria/plugin-sdk";
import { createSearchPort } from "@alexandria/retrieval";
import { createCompiler } from "./compose/compiler.js";
import { createLibrarianPort } from "./compose/librarian-port.js";
import { logger } from "./compose/logger.js";
import { loadPlugins } from "./compose/plugins.js";
import { createResearchPort } from "./compose/research-port.js";
import { createSearchIndex } from "./compose/search-index.js";
import { createAdapterRegistry, createIntakePort } from "./compose/sources.js";
import type { Stores } from "./compose/stores.js";
import { openStores } from "./compose/stores.js";

export interface AlexandriaContainer {
  vault: KnowledgeVaultPort;
  writer: KnowledgeWriterPort;
  patches: PatchStorePort;
  sources: SourceStorePort;
  sessions: SessionStorePort;
  decisions: DecisionStorePort;
  claims: ClaimStorePort;
  workflowRuns: WorkflowRunStorePort;
  intake: IntakePort;
  compiler: CompilerPort;
  search: SearchPort;
  librarian: LibrarianPort;
  research: ResearchPort;
  plugins: PluginRegistry;
  /** Present only when llm.enabled + budget + policy allow. */
  llm?: LlmPort;
  config: AlexandriaConfig;
  /** Release plugin hooks and the shared SQLite connection. Idempotent. */
  close(): Promise<void>;
}

function createResources(config: AlexandriaConfig) {
  const stores = openStores(config.vault.path);
  const git = new GitVaultAdapter(config.vault);
  const plugins = new PluginRegistry();
  const spendLedger = new SpendLedger(config.llm.budgetUsd);
  const index = createSearchIndex(config, stores.db, spendLedger);
  let closed = false;
  const release = async (): Promise<void> => {
    try {
      const failures = await plugins.unloadAll();
      for (const failure of failures) {
        logger.warn({ failure }, "Plugin onUnload failed");
      }
    } finally {
      index.close();
    }
  };
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await release();
  };
  return { stores, git, plugins, spendLedger, index, release, close };
}

function storePorts(stores: Stores) {
  return {
    patches: stores.patches,
    sources: stores.sources,
    sessions: stores.sessions,
    decisions: stores.decisions,
    claims: stores.claims,
    workflowRuns: stores.workflowRuns,
  };
}

export async function createContainer(
  config: AlexandriaConfig,
): Promise<AlexandriaContainer> {
  // config.logLevel is only a default; do not override a level the transport already set.
  if (!isLoggerInitialized()) {
    initLogger({ level: config.logLevel });
  }
  const { stores, git, plugins, spendLedger, index, release, close } =
    createResources(config);
  const adapters = createAdapterRegistry(config, stores.sources);
  const { compiler, llm } = createCompiler(
    config,
    spendLedger,
    stores.workflowRuns,
  );
  const search: SearchPort = createSearchPort({
    index,
    vault: git,
    defaultTopK: config.search.defaultTopK,
  });
  const librarian = createLibrarianPort(plugins, stores.claims);
  const intake = createIntakePort(config, adapters);
  const research = createResearchPort(config);

  const pluginFailure = await loadPlugins(config, plugins, adapters);
  if (pluginFailure !== undefined) {
    await release();
    throw new Error(pluginFailure);
  }

  logger.info(
    {
      vaultPath: config.vault.path,
      dbPath: stores.dbPath,
      policyLevel: config.policyLevel,
    },
    "Alexandria container initialized",
  );

  return {
    vault: git,
    writer: git,
    ...storePorts(stores),
    intake,
    compiler,
    search,
    librarian,
    research,
    plugins,
    ...(llm !== undefined ? { llm } : {}),
    config,
    close,
  };
}
