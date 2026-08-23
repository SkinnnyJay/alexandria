/**
 * Composition root: creates concrete adapters and returns them as typed ports.
 *
 * @packageDocumentation
 */
import { join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import type { AlexandriaConfig } from "@alexandria/config";
import {
  isLlmEnabled,
  isDockerAllowed,
  isNetworkAllowed,
} from "@alexandria/config";
import type {
  KnowledgeVaultPort,
  KnowledgeWriterPort,
  SourceStorePort,
  PatchStorePort,
  SessionStorePort,
  DecisionStorePort,
  ClaimStorePort,
  WorkflowRunStorePort,
  IntakePort,
  CompilerPort,
  SearchPort,
  LibrarianPort,
  ResearchPort,
  LlmPort,
} from "@alexandria/application";
import { err, appError, ok } from "@alexandria/errors";
import { KnowledgePatchSchema } from "@alexandria/contracts";
import { GitVaultAdapter } from "@alexandria/adapter-git";
import {
  SqliteSourceStore,
  SqlitePatchStore,
  SqliteSessionStore,
  SqliteDecisionStore,
  SqliteWorkflowRunStore,
  SqliteClaimStore,
  Fts5SearchIndex,
  openDb,
  runMigrations,
} from "@alexandria/adapter-sqlite";
import { createSearchPort } from "@alexandria/retrieval";
import { AdapterRegistry, UrlAdapter, FileAdapter } from "@alexandria/intake";
import { OfflineCompiler, LlmCompiler } from "@alexandria/compiler";
import {
  createLlmPort,
  createEmbeddingPort,
  SpendLedger,
} from "@alexandria/adapter-llm";
import { fetchText } from "@alexandria/adapter-fetch";
import { dockerRun, isDockerAvailable } from "@alexandria/adapter-docker";
import { labWikiRun } from "@alexandria/research";
import { runLibrarian as runLibrarianFn } from "@alexandria/librarian";
import type { MaintenanceWorkflow } from "@alexandria/librarian";
import {
  createLogger,
  initLogger,
  isLoggerInitialized,
} from "@alexandria/observability";
import { PluginRegistry, loadPluginsFromDir } from "@alexandria/plugin-sdk";
import { meterUsage, meterEmbedding } from "./usage-context.js";
import { ALEXANDRIA_VERSION } from "./version.js";

const logger = createLogger("bootstrap");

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

export async function createContainer(
  config: AlexandriaConfig,
): Promise<AlexandriaContainer> {
  // `config.logLevel` is a default, not an override. Every transport sets the
  // level first (the CLI from its `--log-level` flag), and pino child loggers
  // track the root's level dynamically — so re-initialising here would silently
  // undo an explicit user choice.
  if (!isLoggerInitialized()) {
    initLogger({ level: config.logLevel });
  }
  const dbPath = join(config.vault.path, ".alexandria", "db.sqlite");
  mkdirSync(join(config.vault.path, ".alexandria"), { recursive: true });
  const db = openDb(dbPath);
  runMigrations(db);

  const gitAdapter = new GitVaultAdapter(config.vault);
  const sourceStore = new SqliteSourceStore(db);
  const patchStore = new SqlitePatchStore(db);
  const sessionStore = new SqliteSessionStore(db);
  const decisionStore = new SqliteDecisionStore(db);
  const workflowRunStore = new SqliteWorkflowRunStore(db);
  const claimStore = new SqliteClaimStore(db);
  const plugins = new PluginRegistry();

  // EmbeddingPort from config: hash (offline) or openai. Rebuild index after provider/dim change.
  // One cap for everything that costs money in this container: completions
  // charge it through BudgetGuard, embeddings through meterEmbedding.
  const spendLedger = new SpendLedger(config.llm.budgetUsd);

  const enableVector = config.search.enableVector;
  const embedder = enableVector
    ? meterEmbedding(createEmbeddingPort(config.search), {
        ledger: spendLedger,
        ...(config.search.embeddingCostPerMillionTokens !== undefined
          ? {
              costPerMillionTokens: config.search.embeddingCostPerMillionTokens,
            }
          : {}),
      })
    : undefined;
  const ftsIndex =
    enableVector && embedder
      ? new Fts5SearchIndex(db, {
          enableVector: true,
          embedder,
          dimensions: embedder.dimensions,
        })
      : new Fts5SearchIndex(db);

  const failPluginBootstrap = async (message: string): Promise<never> => {
    try {
      await plugins.unloadAll();
    } finally {
      ftsIndex.close();
    }
    throw new Error(message);
  };

  const adapterRegistry = new AdapterRegistry(sourceStore);
  if (isNetworkAllowed(config)) {
    const suffixes = config.fetchAllowedHostSuffixes;
    adapterRegistry.registerAdapter(
      new UrlAdapter((uri, opts) =>
        fetchText(uri, {
          ...opts,
          ...(suffixes.length > 0 ? { allowedHostSuffixes: suffixes } : {}),
        }),
      ),
    );
  }
  adapterRegistry.registerAdapter(
    new FileAdapter({ allowedRoots: [config.vault.path, process.cwd()] }),
  );

  let compiler: CompilerPort;
  let llm: LlmPort | undefined;
  if (isLlmEnabled(config)) {
    try {
      // Metered so each tool call's spend lands on its own session row.
      const llmPort = meterUsage(createLlmPort(config.llm, spendLedger));
      llm = llmPort;
      compiler = new LlmCompiler(
        (req) =>
          llmPort.complete({
            ...req,
            maxTokens: req.maxTokens ?? 4096,
            temperature: req.temperature ?? 0.2,
            messages: req.messages,
          }),
        config.llm.model,
        config.llm.budgetUsd,
        // `KnowledgePatch.workflowRunId` points at these rows; without the
        // sink the id would reference a run that was never written down.
        async (run) => {
          const saved = await workflowRunStore.save(run);
          if (!saved.ok) {
            logger.warn(
              { runId: run.id, error: saved.error },
              "Failed to persist workflow run",
            );
          }
        },
      );
      logger.info(
        { provider: config.llm.provider, model: config.llm.model },
        "Using LlmCompiler",
      );
    } catch {
      compiler = new OfflineCompiler();
      logger.warn("LlmCompiler unavailable — using OfflineCompiler");
    }
  } else {
    compiler = new OfflineCompiler();
    logger.debug("LLM disabled by config/policy — using OfflineCompiler");
  }

  const searchPort: SearchPort = createSearchPort({
    index: ftsIndex,
    vault: gitAdapter,
    defaultTopK: config.search.defaultTopK,
  });

  const librarianPort: LibrarianPort = {
    runPass: (pages, options) => {
      const pluginWorkflows: MaintenanceWorkflow[] = plugins
        .collectWorkflows()
        .map((workflow) => ({
          name: workflow.name,
          handles: workflow.handles,
          run: (candidate) => workflow.run(candidate),
        }));
      const fromOpts: MaintenanceWorkflow[] = (
        options?.extraWorkflows ?? []
      ).map((workflow) => ({
        name: workflow.name,
        handles: workflow.handles,
        run: async (candidate) => {
          const result = await workflow.run(candidate);
          if (!result.ok) return err(result.error);
          if (result.value === null) return ok(null);
          const patch = KnowledgePatchSchema.safeParse(result.value);
          return patch.success
            ? ok(patch.data)
            : err(
                appError(
                  "PATCH_INVALID",
                  `Plugin workflow '${workflow.name}' returned an invalid patch: ${patch.error.message}`,
                ),
              );
        },
      }));
      const extra: MaintenanceWorkflow[] = [...pluginWorkflows, ...fromOpts];
      return runLibrarianFn(pages, {
        ...(options?.maxCandidates !== undefined
          ? { maxCandidates: options.maxCandidates }
          : {}),
        ...(options?.dryRun !== undefined ? { dryRun: options.dryRun } : {}),
        claimStore,
        ...(extra.length > 0 ? { extraWorkflows: extra } : {}),
      });
    },
  };

  const intakePort: IntakePort = {
    acquire: async (descriptor) => {
      if (descriptor.kind === "url" && !isNetworkAllowed(config)) {
        return err(
          appError(
            "POLICY_CAPABILITY_DENIED",
            `Network intake blocked by policyLevel=${config.policyLevel}`,
          ),
        );
      }
      return adapterRegistry.acquire(descriptor);
    },
  };

  const researchPort: ResearchPort = {
    runExperiment: async (input) => {
      if (!isDockerAllowed(config)) {
        return err(
          appError(
            "POLICY_CAPABILITY_DENIED",
            `Docker research blocked by policyLevel=${config.policyLevel}`,
          ),
        );
      }
      return labWikiRun(input, {
        isAvailable: isDockerAvailable,
        run: (opts) =>
          dockerRun({
            ...opts,
            allowedImages: config.dockerAllowedImages,
          }),
      });
    },
  };

  if (config.pluginsDir !== undefined && existsSync(config.pluginsDir)) {
    const loaded = await loadPluginsFromDir(config.pluginsDir, plugins, {
      policyLevel: config.policyLevel,
      hostVersion: ALEXANDRIA_VERSION,
      pluginConfig: config.pluginConfig,
    });
    if (!loaded.ok) {
      logger.warn({ error: loaded.error }, "Plugin directory load failed");
      if (config.pluginsStrict) {
        return failPluginBootstrap(
          `pluginsStrict: plugin directory load failed: ${loaded.error.message}`,
        );
      }
    } else {
      if (loaded.value.errors.length > 0) {
        logger.warn(
          { errors: loaded.value.errors },
          "Some plugins failed to load",
        );
        if (config.pluginsStrict) {
          return failPluginBootstrap(
            `pluginsStrict: ${loaded.value.errors.length} plugin(s) failed: ${loaded.value.errors.join("; ")}`,
          );
        }
      }
      if (loaded.value.loaded.length > 0) {
        logger.info({ plugins: loaded.value.loaded }, "Plugins loaded");
      }
      // B1a: register plugin source adapters into the live intake path
      for (const adapter of plugins.collectSourceAdapters()) {
        adapterRegistry.registerAdapter(adapter);
        logger.info({ kind: adapter.kind }, "Registered plugin source adapter");
      }
    }
  }

  logger.info(
    { vaultPath: config.vault.path, dbPath, policyLevel: config.policyLevel },
    "Alexandria container initialized",
  );

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    try {
      await plugins.unloadAll();
    } finally {
      ftsIndex.close();
    }
  };

  return {
    vault: gitAdapter,
    writer: gitAdapter,
    patches: patchStore,
    sources: sourceStore,
    sessions: sessionStore,
    decisions: decisionStore,
    claims: claimStore,
    workflowRuns: workflowRunStore,
    intake: intakePort,
    compiler,
    search: searchPort,
    librarian: librarianPort,
    research: researchPort,
    plugins,
    ...(llm !== undefined ? { llm } : {}),
    config,
    close,
  };
}
