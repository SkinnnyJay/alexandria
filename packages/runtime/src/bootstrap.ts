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
  IntakePort,
  CompilerPort,
  SearchPort,
  LibrarianPort,
  ResearchPort,
  LlmPort,
} from "@alexandria/application";
import { err, appError } from "@alexandria/errors";
import { GitVaultAdapter } from "@alexandria/adapter-git";
import {
  SqliteSourceStore,
  SqlitePatchStore,
  SqliteSessionStore,
  SqliteDecisionStore,
  SqliteClaimStore,
  Fts5SearchIndex,
  openDb,
  runMigrations,
} from "@alexandria/adapter-sqlite";
import { createSearchPort } from "@alexandria/retrieval";
import { AdapterRegistry, UrlAdapter, FileAdapter } from "@alexandria/intake";
import type { SourceAdapter } from "@alexandria/intake";
import { OfflineCompiler, LlmCompiler } from "@alexandria/compiler";
import {
  createLlmPort,
  createEmbeddingPort,
} from "@alexandria/adapter-llm";
import { fetchText } from "@alexandria/adapter-fetch";
import { dockerRun, isDockerAvailable } from "@alexandria/adapter-docker";
import { labWikiRun } from "@alexandria/research";
import { runLibrarian as runLibrarianFn } from "@alexandria/librarian";
import type { MaintenanceWorkflow } from "@alexandria/librarian";
import { createLogger } from "@alexandria/observability";
import { PluginRegistry, loadPluginsFromDir } from "@alexandria/plugin-sdk";

const logger = createLogger("bootstrap");

export interface AlexandriaContainer {
  vault: KnowledgeVaultPort;
  writer: KnowledgeWriterPort;
  patches: PatchStorePort;
  sources: SourceStorePort;
  sessions: SessionStorePort;
  decisions: DecisionStorePort;
  claims: ClaimStorePort;
  intake: IntakePort;
  compiler: CompilerPort;
  search: SearchPort;
  librarian: LibrarianPort;
  research: ResearchPort;
  plugins: PluginRegistry;
  /** Present only when llm.enabled + budget + policy allow. */
  llm?: LlmPort;
  config: AlexandriaConfig;
}

export async function createContainer(
  config: AlexandriaConfig,
): Promise<AlexandriaContainer> {
  const dbPath = join(config.vault.path, ".alexandria", "db.sqlite");
  mkdirSync(join(config.vault.path, ".alexandria"), { recursive: true });
  const db = openDb(dbPath);
  runMigrations(db);

  const gitAdapter = new GitVaultAdapter(config.vault);
  const sourceStore = new SqliteSourceStore(db);
  const patchStore = new SqlitePatchStore(db);
  const sessionStore = new SqliteSessionStore(db);
  const decisionStore = new SqliteDecisionStore(db);
  const claimStore = new SqliteClaimStore(db);
  const plugins = new PluginRegistry();

  // EmbeddingPort from config: hash (offline) or openai. Rebuild index after provider/dim change.
  const enableVector = config.search.enableVector;
  const embedder = enableVector ? createEmbeddingPort(config.search) : undefined;
  const ftsIndex = enableVector && embedder
    ? new Fts5SearchIndex(db, {
        enableVector: true,
        embedder,
        dimensions: embedder.dimensions,
      })
    : new Fts5SearchIndex(db);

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
      const llmPort = createLlmPort(config.llm);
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
      const pluginWorkflows =
        plugins.collectWorkflows() as unknown as MaintenanceWorkflow[];
      const fromOpts = (options?.extraWorkflows ?? []) as MaintenanceWorkflow[];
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
    });
    if (!loaded.ok) {
      logger.warn({ error: loaded.error }, "Plugin directory load failed");
      if (config.pluginsStrict) {
        throw new Error(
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
          throw new Error(
            `pluginsStrict: ${loaded.value.errors.length} plugin(s) failed: ${loaded.value.errors.join("; ")}`,
          );
        }
      }
      if (loaded.value.loaded.length > 0) {
        logger.info({ plugins: loaded.value.loaded }, "Plugins loaded");
      }
      // B1a: register plugin source adapters into the live intake path
      for (const adapter of plugins.collectSourceAdapters()) {
        adapterRegistry.registerAdapter(adapter as unknown as SourceAdapter);
        logger.info(
          { kind: adapter.kind },
          "Registered plugin source adapter",
        );
      }
    }
  }

  logger.info(
    { vaultPath: config.vault.path, dbPath, policyLevel: config.policyLevel },
    "Alexandria container initialized",
  );

  return {
    vault: gitAdapter,
    writer: gitAdapter,
    patches: patchStore,
    sources: sourceStore,
    sessions: sessionStore,
    decisions: decisionStore,
    claims: claimStore,
    intake: intakePort,
    compiler,
    search: searchPort,
    librarian: librarianPort,
    research: researchPort,
    plugins,
    ...(llm !== undefined ? { llm } : {}),
    config,
  };
}
