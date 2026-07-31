#!/usr/bin/env node
/**
 * Alexandria CLI — thin Commander transport.
 *
 * @packageDocumentation
 */
import { Command } from "commander";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { initLogger, createLogger } from "@alexandria/observability";
import { tryLoadConfig, createDefaultConfig } from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";
import {
  intakeSource,
  searchKnowledge,
  searchAndAssemble,
  approveAndCommit,
  rejectPatch,
  initVault,
  runLibrarian,
  syncIndex,
  runExperiment,
  answerQuestion,
  verifyAnswer,
  inferSourceKind,
} from "@alexandria/application";
import {
  SourceDescriptor,
  PatchId,
  DEFAULT_LIBRARIAN_MAX_CANDIDATES,
} from "@alexandria/contracts";
import { ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import { createContainer, withSession, isMainModule } from "@alexandria/runtime";

const program = new Command();

program
  .name("alex")
  .description("Alexandria knowledge platform CLI")
  .version("0.1.0")
  .option("--vault <path>", "Override vault path")
  .option("--log-level <level>", "Log level: trace|debug|info|warn|error", "info")
  .option("--dry-run", "Show what would be done without making changes");

function getLogger() {
  const opts = program.opts<{ logLevel: string }>();
  initLogger({ level: opts.logLevel, name: "alex" });
  return createLogger("cli");
}

function resolveConfig(): AlexandriaConfig {
  const opts = program.opts<{ vault?: string }>();
  const searchDir = process.cwd();
  const base =
    tryLoadConfig(searchDir) ?? createDefaultConfig(opts.vault ?? searchDir);
  if (opts.vault) {
    return {
      ...base,
      vault: { ...base.vault, path: resolve(opts.vault) },
    };
  }
  return base;
}

async function getContainer() {
  const config = resolveConfig();
  return { container: await createContainer(config), config };
}

program
  .command("vault:init <path>")
  .description("Initialize a new Alexandria vault")
  .action(async (vaultPath: string) => {
    const log = getLogger();
    const config = createDefaultConfig(resolve(vaultPath));
    const container = await createContainer(config);
    const result = await initVault(resolve(vaultPath), { writer: container.writer });
    if (!result.ok) {
      log.error({ error: result.error }, "vault:init failed");
      process.exit(1);
    }
    console.warn(`✓ Vault initialized at: ${resolve(vaultPath)}`);
  });

program
  .command("intake <uri>")
  .description("Acquire a source URI into the vault")
  .option("--trust <level>", "Trust: untrusted|standard|trusted", "standard")
  .option("--title <title>", "Optional title override")
  .action(async (uri: string, cmdOpts: { trust: string; title?: string }) => {
    const log = getLogger();
    const { container, config } = await getContainer();

    const descriptor = SourceDescriptor.parse({
      kind: inferSourceKind(uri),
      uri,
      trust: cmdOpts.trust,
      ...(cmdOpts.title !== undefined ? { title: cmdOpts.title } : {}),
    });

    const result = await withSession(
      container.sessions,
      "cli",
      "intake",
      { uri, trust: cmdOpts.trust, title: cmdOpts.title },
      () =>
        intakeSource(descriptor, {
          intake: container.intake,
          compiler: container.compiler,
          sources: container.sources,
          patches: container.patches,
          approvalMode: config.approvalMode,
        }),
      async (patch, sessionId) => {
        const sourceId = patch.sourceIds[0];
        if (sourceId !== undefined) {
          await container.sessions.appendEvent(sessionId, {
            kind: "source-acquired",
            sourceId,
            uri,
          });
        }
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-staged",
          patchId: patch.id,
          targetPath: patch.targetPath,
        });
      },
    );

    if (!result.ok) {
      log.error({ error: result.error }, "intake failed");
      process.exit(1);
    }

    console.warn(`✓ Patch created: ${result.value.id}`);
    console.warn(`  Path: ${result.value.targetPath}`);
    console.warn(`  State: ${result.value.state}`);
    console.warn(`  Claims: ${result.value.claimIds.length}`);
    console.warn(`  Sources: ${result.value.sourceIds.length}`);
  });

program
  .command("search <query>")
  .description("Search the knowledge vault")
  .option("-k, --top-k <n>", "Number of results", "8")
  .option("--context", "Assemble context for LLM (include body excerpts)")
  .action(async (query: string, cmdOpts: { topK: string; context?: boolean }) => {
    const log = getLogger();
    const { container, config } = await getContainer();
    const topK = parseInt(cmdOpts.topK, 10);
    const retrievalQuery = {
      query,
      topK,
      vectorWeight: config.search.defaultVectorWeight,
      minScore: 0,
    };

    if (cmdOpts.context) {
      const result = await withSession(
        container.sessions,
        "cli",
        "search",
        { query, topK, context: true },
        () => searchAndAssemble(retrievalQuery, { search: container.search }),
      );
      if (!result.ok) { log.error(result.error); process.exit(1); }
      console.warn(result.value.contextText);
      console.warn("\n" + result.value.citationFooter);
      return;
    }

    const result = await withSession(
      container.sessions,
      "cli",
      "search",
      { query, topK },
      () => searchKnowledge(retrievalQuery, { search: container.search }),
    );
    if (!result.ok) { log.error(result.error); process.exit(1); }

    if (result.value.hits.length === 0) {
      console.warn("No results found.");
      return;
    }

    for (const hit of result.value.hits) {
      console.warn(`[${hit.score.toFixed(3)}] ${hit.title} — ${hit.vaultPath}`);
      console.warn(`       ${hit.excerpt.slice(0, 120).replace(/\n/g, " ")}`);
    }
    console.warn(`\n${result.value.hits.length} results in ${result.value.durationMs}ms`);
  });

program
  .command("answer <question>")
  .description("Answer a question from vault context with citations")
  .option("--verify", "Run citation coverage check")
  .action(async (question: string, cmdOpts: { verify?: boolean }) => {
    const log = getLogger();
    const { container, config } = await getContainer();
    const result = await withSession(
      container.sessions,
      "cli",
      "answer",
      { question, verify: cmdOpts.verify === true },
      () =>
        answerQuestion(
          question,
          {
            search: container.search,
            ...(container.llm !== undefined ? { llm: container.llm } : {}),
          },
          {
            topK: config.search.defaultTopK,
            vectorWeight: config.search.defaultVectorWeight,
          },
          { model: config.llm.model },
        ),
    );
    if (!result.ok) { log.error(result.error); process.exit(1); }

    console.warn(result.value.answer);
    console.warn(`\n(${result.value.mode})`);
    console.warn("Citations:");
    for (const c of result.value.citations) console.warn(`  ${c}`);

    if (cmdOpts.verify) {
      const v = await verifyAnswer(result.value.answer, result.value.context);
      if (v.ok) {
        console.warn(`\nVerify: supported=${v.value.supported} coverage=${v.value.citationCoverage.toFixed(2)}`);
      }
    }
  });

program
  .command("patch:list")
  .description("List staged patches awaiting approval")
  .action(async () => {
    const log = getLogger();
    const { container } = await getContainer();

    const result = await container.patches.listPatchesByState("staged");
    if (!result.ok) { log.error(result.error); process.exit(1); }

    if (result.value.length === 0) {
      console.warn("No staged patches.");
      return;
    }

    for (const patch of result.value) {
      console.warn(`${patch.id}  ${patch.op.padEnd(8)}  ${patch.targetPath}`);
      console.warn(`  ${patch.rationale.slice(0, 80)}`);
    }
  });

program
  .command("patch:approve <patchId>")
  .description("Approve a staged patch (commits it to the vault)")
  .option("--reason <reason>", "Approval reason", "manual approval")
  .action(async (patchId: string, cmdOpts: { reason: string }) => {
    const log = getLogger();
    const { container } = await getContainer();

    const id = PatchId.safeParse(patchId);
    if (!id.success) {
      console.error(`Invalid patch ID: ${patchId}`);
      process.exit(1);
    }

    type ApproveCliOutcome =
      | {
          patchId: string;
          commitSha: string;
          indexWarning?: string;
          partial: false;
        }
      | {
          patchId: string;
          commitSha: string;
          indexWarning: string;
          partial: true;
        };

    const result = await withSession(
      container.sessions,
      "cli",
      "patch:approve",
      { patchId: id.data, reason: cmdOpts.reason },
      async (sessionId): Promise<Result<ApproveCliOutcome>> => {
        const ar = await approveAndCommit(
          id.data,
          "human",
          cmdOpts.reason,
          {
            patches: container.patches,
            writer: container.writer,
            vault: container.vault,
            search: container.search,
            decisions: container.decisions,
          },
          { sessionId, commit: true },
        );
        if (!ar.ok) return ar;
        if (!ar.value.committed) {
          return ok({
            patchId: id.data,
            commitSha: "",
            indexWarning: `Approved but commit failed: ${ar.value.commitError}`,
            partial: true as const,
          });
        }
        return ok({
          patchId: id.data,
          commitSha: ar.value.commitSha,
          ...(ar.value.indexWarning !== undefined
            ? { indexWarning: ar.value.indexWarning }
            : {}),
          partial: false as const,
        });
      },
      async (value, sessionId) => {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-approved",
          patchId: value.patchId,
          approver: "human",
        });
        if (!value.partial && value.commitSha) {
          await container.sessions.appendEvent(sessionId, {
            kind: "patch-committed",
            patchId: value.patchId,
            commitSha: value.commitSha,
          });
        }
      },
    );
    if (!result.ok) { log.error(result.error); process.exit(1); }

    if (result.value.partial) {
      console.warn(`⚠ Patch approved but not committed: ${result.value.indexWarning}`);
      process.exit(1);
    }
    console.warn(`✓ Patch committed: ${result.value.commitSha.slice(0, 8)}`);
    if (result.value.indexWarning) {
      console.warn(`⚠ ${result.value.indexWarning}`);
    }
  });

program
  .command("patch:reject <patchId>")
  .description("Reject a staged patch")
  .option("--reason <reason>", "Rejection reason", "manual rejection")
  .action(async (patchId: string, cmdOpts: { reason: string }) => {
    const log = getLogger();
    const { container } = await getContainer();

    const id = PatchId.safeParse(patchId);
    if (!id.success) {
      console.error(`Invalid patch ID: ${patchId}`);
      process.exit(1);
    }

    const result = await withSession(
      container.sessions,
      "cli",
      "patch:reject",
      { patchId: id.data, reason: cmdOpts.reason },
      (sessionId) =>
        rejectPatch(
          id.data,
          "human",
          cmdOpts.reason,
          {
            patches: container.patches,
            saveDecision: (d) => container.decisions.save(d),
          },
          { sessionId },
        ),
      async (_decision, sessionId) => {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-rejected",
          patchId: id.data,
          reason: cmdOpts.reason,
        });
      },
    );
    if (!result.ok) { log.error(result.error); process.exit(1); }
    console.warn(`✓ Patch rejected: ${patchId}`);
  });

program
  .command("librarian:run")
  .description("Run the Librarian maintenance pass")
  .option("--dry-run", "Show candidates without applying patches")
  .option("--max-candidates <n>", "Max candidates to process", String(DEFAULT_LIBRARIAN_MAX_CANDIDATES))
  .action(async (cmdOpts: { dryRun?: boolean; maxCandidates: string }) => {
    const log = getLogger();
    const { container, config } = await getContainer();

    const result = await withSession(
      container.sessions,
      "cli",
      "librarian:run",
      {
        dryRun: cmdOpts.dryRun === true,
        maxCandidates: parseInt(cmdOpts.maxCandidates, 10),
      },
      () =>
        runLibrarian(
          {
            vault: container.vault,
            librarian: container.librarian,
            patches: container.patches,
            approvalMode: config.approvalMode,
          },
          {
            ...(cmdOpts.dryRun !== undefined ? { dryRun: cmdOpts.dryRun } : {}),
            maxCandidates: parseInt(cmdOpts.maxCandidates, 10),
          },
        ),
    );
    if (!result.ok) { log.error(result.error); process.exit(1); }

    const { candidatesFound, patchesGenerated, patchesSaved } = result.value;
    console.warn(`Librarian run complete`);
    console.warn(`  Candidates found: ${candidatesFound}`);
    console.warn(`  Patches generated: ${patchesGenerated}`);
    console.warn(`  Patches saved: ${patchesSaved}${cmdOpts.dryRun ? " (dry run)" : ""}`);
  });

program
  .command("index:rebuild")
  .description("Rebuild the search index from the vault")
  .action(async () => {
    const log = getLogger();
    const { container } = await getContainer();

    const result = await withSession(
      container.sessions,
      "cli",
      "index:rebuild",
      {},
      () => syncIndex({ vault: container.vault, search: container.search }),
    );
    if (!result.ok) { log.error(result.error); process.exit(1); }

    console.warn(`✓ Indexed ${result.value.indexed} pages`);
  });

program
  .command("research:run <image>")
  .description("Run a LabWiki Docker experiment")
  .requiredOption("--name <name>", "Experiment name")
  .option("--description <desc>", "Experiment description", "")
  .action(async (image: string, cmdOpts: { name: string; description: string }) => {
    const log = getLogger();
    const { container } = await getContainer();

    const result = await withSession(
      container.sessions,
      "cli",
      "research:run",
      { image, name: cmdOpts.name },
      () =>
        runExperiment(
          { name: cmdOpts.name, description: cmdOpts.description, image },
          { research: container.research, patches: container.patches },
        ),
    );
    if (!result.ok) { log.error(result.error); process.exit(1); }

    const { run, patch } = result.value;
    console.warn(`✓ Run ${run.id} — status: ${run.status}`);
    console.warn(`  Metrics: ${run.metrics.length}`);
    if (run.metrics.length > 0) {
      for (const m of run.metrics) console.warn(`    ${m.name}: ${m.value}`);
    }
    console.warn(`  Wiki patch staged: ${patch.targetPath}`);
  });

program
  .command("eval")
  .description("Run retrieval evaluation suite against the vault")
  .option("--fixture <path>", "JSON fixture of {query, relevantPaths}[]")
  .action(async (cmdOpts: { fixture?: string }) => {
    const log = getLogger();
    const { container, config } = await getContainer();
    const { buildRetrievalEvalSuite, runEvalSuite } = await import(
      "@alexandria/evaluation"
    );
    const { readFile } = await import("node:fs/promises");

    const fixturePath =
      cmdOpts.fixture ??
      fileURLToPath(
        new URL(
          "../../../packages/evaluation/fixtures/retrieval-basic.json",
          import.meta.url,
        ),
      );

    let cases: Array<{ query: string; relevantPaths: string[] }>;
    try {
      cases = JSON.parse(await readFile(fixturePath, "utf-8")) as Array<{
        query: string;
        relevantPaths: string[];
      }>;
    } catch (e) {
      log.error({ err: e, fixturePath }, "Failed to load eval fixture");
      process.exit(1);
    }

    const suite = buildRetrievalEvalSuite(
      cases,
      async (query) => {
        const r = await container.search.search(query);
        if (!r.ok) throw new Error(r.error.message);
        return r.value;
      },
      {
        topK: config.search.defaultTopK,
        thresholds: { mrr: 0.1, recallAtK: 0.1 },
      },
    );

    const report = await runEvalSuite(suite);
    if (!report.ok) {
      log.error(report.error);
      process.exit(1);
    }
    console.warn(JSON.stringify(report.value, null, 2));
    process.exit(report.value.passed ? 0 : 1);
  });

export { program };

if (isMainModule(import.meta.url)) {
  program.parse(process.argv);
}
