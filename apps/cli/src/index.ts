#!/usr/bin/env node
/**
 * Alexandria CLI — thin Commander transport.
 *
 * @packageDocumentation
 */
import { Command } from "commander";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  initLogger,
  createLogger,
  beginProbe,
  type Probe,
} from "@alexandria/observability";
import {
  tryLoadConfig,
  createDefaultConfig,
  assertLlmKeysPresent,
} from "@alexandria/config";
import type { AlexandriaConfig } from "@alexandria/config";
import {
  intakeSource,
  searchKnowledge,
  searchAndAssemble,
  approveAndCommit,
  rejectPatch,
  listPatches,
  reviewPatch,
  listSources,
  archivePage,
  commitPatch,
  initVault,
  runLibrarian,
  syncIndex,
  runExperiment,
  answerQuestion,
  verifyAnswer,
  inferSourceKind,
  getSessionHistory,
  listPatchDecisions,
  listPageClaims,
} from "@alexandria/application";
import type { ApproveAndCommitResult } from "@alexandria/application";
import {
  SourceDescriptor,
  PatchId,
  PageId,
  KnowledgeState,
  PageKind,
  DEFAULT_LIBRARIAN_MAX_CANDIDATES,
  DEFAULT_SEARCH_TOP_K,
} from "@alexandria/contracts";
import { ok } from "@alexandria/errors";
import type { Result } from "@alexandria/errors";
import {
  createContainer,
  withSession,
  isMainModule,
} from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";

const { version: CLI_VERSION } = createRequire(import.meta.url)(
  "../package.json",
) as { version: string };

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

function getLogger() {
  const opts = program.opts<{ logLevel: string }>();
  initLogger({ level: opts.logLevel, name: "alex" });
  return createLogger("cli");
}

/**
 * Time every command, and explain the slow ones.
 *
 * One hook pair rather than instrumentation inside each action: a command that
 * takes thirty seconds is worth a resource report whichever command it was,
 * and wiring it per-action guarantees the interesting one is the one nobody
 * wrapped. Reports nothing below the threshold. See `beginProbe`.
 */
let commandProbe: Probe | null = null;

program.hook("preAction", (_thisCommand, actionCommand) => {
  const opts = program.opts<{ vault?: string }>();
  commandProbe = beginProbe(`cli:${actionCommand.name()}`, {
    diskPath: opts.vault ?? process.cwd(),
  });
});

/**
 * End the probe and report if it ran long.
 *
 * Called from the failure path too, because Commander's postAction hook only
 * fires when the action resolves — and a command that is slow and then fails
 * is the one most worth a resource report.
 *
 * Known gap: most actions here signal failure with `process.exit(1)`, which
 * terminates before either hook runs, so those report nothing. Closing it
 * means routing every exit through a graceful path, or a synchronous exit
 * handler that cannot do the async `statfs` and depends on pino's destination
 * being unbuffered. Neither is worth doing incidentally.
 */
async function endCommandProbe(outcome: "ok" | "failed"): Promise<void> {
  const probe = commandProbe;
  commandProbe = null;
  await probe?.end({ outcome });
}

program.hook("postAction", async () => {
  await endCommandProbe("ok");
});

export function parsePositiveInteger(raw: string, optionName: string): number {
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${optionName} must be a positive integer`);
  }
  return value;
}

function resolveConfig(): AlexandriaConfig {
  const opts = program.opts<{ vault?: string }>();
  const searchDir = process.cwd();
  const base =
    tryLoadConfig(searchDir) ?? createDefaultConfig(opts.vault ?? searchDir);
  return opts.vault
    ? { ...base, vault: { ...base.vault, path: resolve(opts.vault) } }
    : base;
}

/**
 * Build the container for a command.
 *
 * `needsProviders` gates the API-key check. Unlike the long-running MCP/API/WS
 * servers — which fail closed at startup because any request might need a
 * provider — the CLI runs one command per process, so a config with
 * `llm.enabled: true` and no key must not stop `patch:list` or `vault:init`.
 * Commands that actually reach an LLM or embedding provider opt in.
 */
/** Column width for one-line rationale summaries in list output. */
const RATIONALE_WIDTH = 80;

/** `text` clipped to `width`, with an ellipsis when it was actually clipped. */
function truncate(text: string, width: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
}

/** Commander collector for repeatable options (`--env A=1 --env B=2`). */
function collectRepeated(value: string, previous: string[]): string[] {
  return [...previous, value];
}

const openContainers: AlexandriaContainer[] = [];

async function getContainer({ needsProviders = false } = {}) {
  const config = resolveConfig();
  if (needsProviders) assertLlmKeysPresent(config);
  const container = await createContainer(config);
  openContainers.push(container);
  return { container, config };
}

/**
 * Release every container this process opened.
 *
 * Each command builds its own, and nothing used to close them — plugin
 * `onUnload` hooks never fired and the SQLite handle stayed open until exit.
 * That also blocks `parseAsync`, which waits for the event loop to drain.
 */
async function closeContainers(): Promise<void> {
  const opened = openContainers.splice(0, openContainers.length);
  await Promise.allSettled(opened.map((c) => c.close()));
}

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
    const { container, config } = await getContainer({ needsProviders: true });

    // safeParse, not parse: a bad --trust should read like a CLI usage error,
    // not a serialized Zod issue array.
    const parsed = SourceDescriptor.safeParse({
      kind: inferSourceKind(uri),
      uri,
      trust: cmdOpts.trust,
      ...(cmdOpts.title !== undefined ? { title: cmdOpts.title } : {}),
    });
    if (!parsed.success) {
      const detail = parsed.error.issues
        .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
        .join("; ");
      log.error(`Invalid intake arguments — ${detail}`);
      process.exit(1);
    }
    const descriptor = parsed.data;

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
          writer: container.writer,
          vault: container.vault,
          search: container.search,
          decisions: container.decisions,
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
  .option("-k, --top-k <n>", "Number of results", String(DEFAULT_SEARCH_TOP_K))
  .option("--context", "Assemble context for LLM (include body excerpts)")
  .option(
    "--tag <tag>",
    "Only pages carrying this tag (repeatable)",
    collectRepeated,
    [],
  )
  .option(
    "--kind <kind>",
    `Only pages of this kind (${PageKind.options.join("|")}, repeatable)`,
    collectRepeated,
    [],
  )
  .action(
    async (
      query: string,
      cmdOpts: {
        topK: string;
        context?: boolean;
        tag: string[];
        kind: string[];
      },
    ) => {
      const log = getLogger();
      const { container, config } = await getContainer({
        needsProviders: true,
      });
      const topK = parsePositiveInteger(cmdOpts.topK, "--top-k");
      const kinds = cmdOpts.kind.map((k) => PageKind.safeParse(k));
      const badKind = kinds.find((k) => !k.success);
      if (badKind !== undefined) {
        console.error(
          `Invalid --kind. Expected one of: ${PageKind.options.join(", ")}`,
        );
        process.exit(1);
      }
      const kindFilter = kinds.flatMap((k) => (k.success ? [k.data] : []));
      const retrievalQuery = {
        query,
        topK,
        vectorWeight: config.search.defaultVectorWeight,
        minScore: 0,
        ...(cmdOpts.tag.length > 0 ? { tags: cmdOpts.tag } : {}),
        ...(kindFilter.length > 0 ? { kinds: kindFilter } : {}),
      };

      if (cmdOpts.context) {
        const result = await withSession(
          container.sessions,
          "cli",
          "search",
          { query, topK, context: true },
          () => searchAndAssemble(retrievalQuery, { search: container.search }),
        );
        if (!result.ok) {
          log.error(result.error);
          process.exit(1);
        }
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
      if (!result.ok) {
        log.error(result.error);
        process.exit(1);
      }

      if (result.value.hits.length === 0) {
        console.warn("No results found.");
        return;
      }

      for (const hit of result.value.hits) {
        console.warn(
          `[${hit.score.toFixed(3)}] ${hit.title} — ${hit.vaultPath}`,
        );
        console.warn(`       ${hit.excerpt.slice(0, 120).replace(/\n/g, " ")}`);
      }
      console.warn(
        `\n${result.value.hits.length} results in ${result.value.durationMs}ms`,
      );
    },
  );

program
  .command("answer <question>")
  .description("Answer a question from vault context with citations")
  .option("--verify", "Run citation coverage check")
  .action(async (question: string, cmdOpts: { verify?: boolean }) => {
    const log = getLogger();
    const { container, config } = await getContainer({ needsProviders: true });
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
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    console.warn(result.value.answer);
    console.warn(
      `\n(${result.value.mode}${
        result.value.fallbackReason !== undefined
          ? ` — LLM unavailable: ${result.value.fallbackReason}`
          : ""
      })`,
    );
    console.warn("Citations:");
    for (const c of result.value.citations) console.warn(`  ${c}`);

    if (cmdOpts.verify) {
      const v = await verifyAnswer(result.value.answer, result.value.context);
      if (!v.ok) {
        // A silent no-op here would read as "verified" to anyone who asked for
        // verification and got no output.
        log.error(v.error, "verification failed");
        process.exit(1);
      }
      console.warn(
        `\nVerify: supported=${v.value.supported} coverage=${v.value.citationCoverage.toFixed(2)}`,
      );
      // Which sentences are unsupported is the reason to run --verify at all.
      if (v.value.unsupportedClaims.length > 0) {
        console.warn("Unsupported:");
        for (const claim of v.value.unsupportedClaims) {
          console.warn(`  - ${truncate(claim, RATIONALE_WIDTH)}`);
        }
      }
    }
  });

program
  .command("patch:list")
  .description("List patches in a lifecycle state (default: staged)")
  .option(
    "--state <state>",
    `Lifecycle state (${KnowledgeState.options.join("|")})`,
    "staged",
  )
  .action(async (cmdOpts: { state: string }) => {
    const log = getLogger();
    const state = KnowledgeState.safeParse(cmdOpts.state);
    if (!state.success) {
      console.error(
        `Invalid --state ${cmdOpts.state}. Expected one of: ${KnowledgeState.options.join(", ")}`,
      );
      process.exit(1);
    }
    const { container } = await getContainer();

    const result = await listPatches(
      { patches: container.patches },
      state.data,
    );
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    if (result.value.length === 0) {
      console.warn(`No ${state.data} patches.`);
      return;
    }

    for (const patch of result.value) {
      console.warn(`${patch.id}  ${patch.op.padEnd(8)}  ${patch.targetPath}`);
      console.warn(`  ${truncate(patch.rationale, RATIONALE_WIDTH)}`);
    }
  });

program
  .command("sources")
  .description("List sources ingested into this vault, newest first")
  .option("--limit <n>", "Maximum sources to show", "50")
  .action(async (cmdOpts: { limit: string }) => {
    const log = getLogger();
    const { container } = await getContainer();

    const result = await listSources(
      { sources: container.sources },
      parsePositiveInteger(cmdOpts.limit, "--limit"),
    );
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    if (result.value.length === 0) {
      console.warn("No sources ingested yet.");
      return;
    }

    for (const source of result.value) {
      console.warn(
        `${source.id}  ${source.kind.padEnd(10)}  ${source.trust.padEnd(9)}  ${source.uri}`,
      );
      if (source.title !== undefined) console.warn(`  ${source.title}`);
    }
  });

program
  .command("page:archive <vaultPath>")
  .description("Stage a delete patch that retires a page from the vault")
  .option("--reason <reason>", "Why the page is being retired", "archived")
  .action(async (vaultPath: string, cmdOpts: { reason: string }) => {
    const log = getLogger();
    const { container } = await getContainer();

    const result = await withSession(
      container.sessions,
      "cli",
      "page:archive",
      { vaultPath, reason: cmdOpts.reason },
      () =>
        archivePage(vaultPath, cmdOpts.reason, {
          vault: container.vault,
          patches: container.patches,
        }),
      async (patch, sessionId) => {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-staged",
          patchId: patch.id,
          targetPath: patch.targetPath,
        });
      },
    );
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    console.warn(`✓ Delete patch staged: ${result.value.id}`);
    console.warn(`  Path: ${result.value.targetPath}`);
    console.warn(
      `  Approve it to remove the page: alex patch:approve ${result.value.id}`,
    );
  });

program
  .command("patch:show <patchId>")
  .description("Show a patch's diff (and optionally its full proposed content)")
  .option("--content", "Print the whole proposed file instead of the diff")
  .action(async (patchId: string, cmdOpts: { content?: boolean }) => {
    const log = getLogger();
    const id = PatchId.safeParse(patchId);
    if (!id.success) {
      console.error(`Invalid patch ID: ${patchId}`);
      process.exit(1);
    }
    const { container } = await getContainer();

    const result = await reviewPatch(id.data, {
      patches: container.patches,
      vault: container.vault,
    });
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    const { patch, diff, targetExists } = result.value;
    console.warn(`${patch.id}  ${patch.op}  ${patch.state}`);
    console.warn(`  Path:      ${patch.targetPath}`);
    console.warn(`  Phase:     ${patch.phase}`);
    console.warn(`  Rationale: ${patch.rationale}`);
    if (patch.commitSha !== undefined) {
      console.warn(`  Commit:    ${patch.commitSha}`);
    }
    if (patch.workflowRunId !== undefined) {
      // What it cost to generate this patch, and whether it took retries.
      const run = await container.workflowRuns.get(patch.workflowRunId);
      if (run.ok) {
        const retried = run.value.steps.filter((st) => st.attempt > 1).length;
        console.warn(
          `  Run:       ${run.value.workflowName} ${run.value.status} ` +
            `$${run.value.totalCostUsd.toFixed(4)} ` +
            `(${run.value.totalTokensUsed} tokens${retried > 0 ? `, ${retried} retried step(s)` : ""})`,
        );
      }
    }
    console.warn("");
    // The diff goes to stdout, unlike every other line here, so that
    // `alex patch:show <id> > review.diff` produces a usable file.
    if (cmdOpts.content === true) {
      process.stdout.write(patch.proposedContent);
    } else if (diff === "") {
      console.warn(
        targetExists
          ? "(no diff — the vault already holds exactly this content)"
          : "(no diff — nothing would be written)",
      );
    } else {
      process.stdout.write(diff);
    }
  });

program
  .command("patch:commit <patchId>")
  .description("Commit an already-approved patch to the vault")
  .action(async (patchId: string) => {
    const log = getLogger();
    const id = PatchId.safeParse(patchId);
    if (!id.success) {
      console.error(`Invalid patch ID: ${patchId}`);
      process.exit(1);
    }
    const { container } = await getContainer();

    const result = await withSession(
      container.sessions,
      "cli",
      "patch:commit",
      { patchId: id.data },
      () =>
        commitPatch(id.data, {
          patches: container.patches,
          writer: container.writer,
          vault: container.vault,
          search: container.search,
        }),
      async (value, sessionId) => {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-committed",
          patchId: id.data,
          commitSha: value.commitSha,
        });
      },
    );
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    console.warn(`✓ Committed ${id.data}`);
    console.warn(`  Commit: ${result.value.commitSha}`);
    if (result.value.indexWarning !== undefined) {
      console.warn(`  Index warning: ${result.value.indexWarning}`);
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

    type ApproveCliOutcome = {
      patchId: string;
      commit: ApproveAndCommitResult["commit"];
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
        return ok({ patchId: id.data, commit: ar.value.commit });
      },
      async (value, sessionId) => {
        await container.sessions.appendEvent(sessionId, {
          kind: "patch-approved",
          patchId: value.patchId,
          approver: "human",
        });
        if (value.commit.status === "committed") {
          await container.sessions.appendEvent(sessionId, {
            kind: "patch-committed",
            patchId: value.patchId,
            commitSha: value.commit.commitSha,
          });
        }
      },
    );
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    const { commit } = result.value;
    if (commit.status !== "committed") {
      const detail =
        commit.status === "failed" ? commit.error.message : "commit skipped";
      console.warn(
        `⚠ Patch approved but not committed: Approved but commit failed: ${detail}`,
      );
      process.exit(1);
    }
    console.warn(`✓ Patch committed: ${commit.commitSha.slice(0, 8)}`);
    if (commit.indexWarning) {
      console.warn(`⚠ ${commit.indexWarning}`);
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
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }
    console.warn(`✓ Patch rejected: ${patchId}`);
  });

program
  .command("session <sessionId>")
  .description("Show a session and its event log")
  .action(async (sessionId: string) => {
    const log = getLogger();
    const { container } = await getContainer();

    const result = await getSessionHistory(sessionId, {
      sessions: container.sessions,
    });
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    const { session, events } = result.value;
    console.warn(`Session ${session.id}`);
    console.warn(`  Transport: ${session.transport}`);
    console.warn(`  Started:   ${session.startedAt}`);
    console.warn(`  Ended:     ${session.endedAt ?? "(open)"}`);
    console.warn(
      `  Cost:      $${session.totalCostUsd.toFixed(4)} (${session.totalTokensUsed} tokens)`,
    );

    if (events.length === 0) {
      console.warn("No events.");
      return;
    }

    for (const event of events) {
      const { kind, ...detail } = event.payload;
      const suffix =
        Object.keys(detail).length > 0 ? `  ${JSON.stringify(detail)}` : "";
      console.warn(
        `  #${String(event.seq).padStart(3, "0")}  ${event.occurredAt}  ${kind}${suffix}`,
      );
    }
  });

program
  .command("patch:history <patchId>")
  .description("Show the approval/rejection decisions recorded for a patch")
  .action(async (patchId: string) => {
    const log = getLogger();
    const { container } = await getContainer();

    const id = PatchId.safeParse(patchId);
    if (!id.success) {
      console.error(`Invalid patch ID: ${patchId}`);
      process.exit(1);
    }

    const result = await listPatchDecisions(id.data, {
      decisions: container.decisions,
    });
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    if (result.value.length === 0) {
      console.warn("No decisions.");
      return;
    }

    for (const decision of result.value) {
      console.warn(
        `${decision.outcome.padEnd(8)}  ${decision.actor.padEnd(6)}  ${decision.decidedAt}`,
      );
      console.warn(`  ${decision.reason}`);
    }
  });

program
  .command("claims <pageId>")
  .description("List the recorded claims for a page")
  .action(async (pageId: string) => {
    const log = getLogger();
    const { container } = await getContainer();

    const id = PageId.safeParse(pageId);
    if (!id.success) {
      console.error(`Invalid page ID: ${pageId}`);
      process.exit(1);
    }

    const result = await listPageClaims(id.data, {
      claims: container.claims,
    });
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    if (result.value.length === 0) {
      console.warn("No claims.");
      return;
    }

    for (const claim of result.value) {
      console.warn(
        `${claim.id}  ${claim.polarity.padEnd(8)}  ${claim.confidence.toFixed(2)}  ${claim.vaultPath}`,
      );
      console.warn(`  ${claim.statement}`);
    }
  });

program
  .command("librarian:run")
  .description("Run the Librarian maintenance pass")
  .option("--dry-run", "Show candidates without applying patches")
  .option(
    "--max-candidates <n>",
    "Max candidates to process",
    String(DEFAULT_LIBRARIAN_MAX_CANDIDATES),
  )
  .action(async (cmdOpts: { dryRun?: boolean; maxCandidates: string }) => {
    const log = getLogger();
    const { container, config } = await getContainer({ needsProviders: true });

    const result = await withSession(
      container.sessions,
      "cli",
      "librarian:run",
      {
        dryRun: cmdOpts.dryRun === true,
        maxCandidates: parsePositiveInteger(
          cmdOpts.maxCandidates,
          "--max-candidates",
        ),
      },
      () =>
        runLibrarian(
          {
            vault: container.vault,
            librarian: container.librarian,
            patches: container.patches,
            approvalMode: config.approvalMode,
            writer: container.writer,
            search: container.search,
            decisions: container.decisions,
          },
          {
            ...(cmdOpts.dryRun !== undefined ? { dryRun: cmdOpts.dryRun } : {}),
            maxCandidates: parsePositiveInteger(
              cmdOpts.maxCandidates,
              "--max-candidates",
            ),
          },
        ),
    );
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    const {
      candidatesFound,
      patchesGenerated,
      patchesSaved,
      skipped,
      patches,
    } = result.value;
    console.warn(`Librarian run complete`);
    console.warn(`  Candidates found: ${candidatesFound}`);
    console.warn(`  Patches generated: ${patchesGenerated}`);
    console.warn(
      `  Patches saved: ${patchesSaved}${cmdOpts.dryRun ? " (dry run)" : ""}`,
    );
    if (skipped > 0) {
      console.warn(
        `  Workflows skipped (failed or unusable output): ${skipped}`,
      );
    }
    // The point of --dry-run is seeing what would change; three integers are
    // not that. The patches are already in hand either way.
    for (const patch of patches) {
      console.warn(`  ${patch.op.padEnd(6)} ${patch.targetPath}`);
      console.warn(`         ${truncate(patch.rationale, RATIONALE_WIDTH)}`);
    }

    // Reported after the successes, not instead of them: a run that commits
    // three patches and fails on a fourth has still done three things the
    // operator needs to know about.
    if (result.value.saveErrors.length > 0) {
      console.warn(`\n  ${result.value.saveErrors.length} patch(es) failed:`);
      for (const failure of result.value.saveErrors) {
        console.warn(`    ${failure}`);
      }
      process.exit(1);
    }
  });

program
  .command("index:rebuild")
  .description("Rebuild the search index from the vault")
  .action(async () => {
    const log = getLogger();
    const { container } = await getContainer({ needsProviders: true });

    const result = await withSession(
      container.sessions,
      "cli",
      "index:rebuild",
      {},
      () => syncIndex({ search: container.search }),
    );
    if (!result.ok) {
      log.error(result.error);
      process.exit(1);
    }

    console.warn(`✓ Indexed ${result.value.indexed} pages`);
  });

program
  .command("research:run <image>")
  .description("Run a LabWiki Docker experiment")
  .requiredOption("--name <name>", "Experiment name")
  .option("--description <desc>", "Experiment description", "")
  .option(
    "--env <KEY=VALUE>",
    "Environment variable for the container (repeatable)",
    collectRepeated,
    [],
  )
  .option(
    "--volume <HOST:CONTAINER>",
    "Bind mount for the container (repeatable)",
    collectRepeated,
    [],
  )
  .option("--timeout <ms>", "Kill the container after this many milliseconds")
  .action(
    async (
      image: string,
      cmdOpts: {
        name: string;
        description: string;
        env: string[];
        volume: string[];
        timeout?: string;
      },
    ) => {
      const log = getLogger();
      const { container } = await getContainer();

      const timeoutMs =
        cmdOpts.timeout === undefined
          ? undefined
          : parsePositiveInteger(cmdOpts.timeout, "--timeout");

      const result = await withSession(
        container.sessions,
        "cli",
        "research:run",
        { image, name: cmdOpts.name },
        () =>
          runExperiment(
            {
              name: cmdOpts.name,
              description: cmdOpts.description,
              image,
              ...(cmdOpts.env.length > 0 ? { env: cmdOpts.env } : {}),
              ...(cmdOpts.volume.length > 0 ? { volumes: cmdOpts.volume } : {}),
              ...(timeoutMs !== undefined ? { timeoutMs } : {}),
            },
            { research: container.research, patches: container.patches },
          ),
      );
      if (!result.ok) {
        log.error(result.error);
        process.exit(1);
      }

      const { run, patch } = result.value;
      console.warn(`✓ Run ${run.id} — status: ${run.status}`);
      console.warn(`  Metrics: ${run.metrics.length}`);
      if (run.metrics.length > 0) {
        for (const m of run.metrics) console.warn(`    ${m.name}: ${m.value}`);
      }
      console.warn(`  Wiki patch staged: ${patch.targetPath}`);
    },
  );

program
  .command("eval")
  .description("Run retrieval evaluation suite against the vault")
  .option("--fixture <path>", "JSON fixture of {query, relevantPaths}[]")
  .action(async (cmdOpts: { fixture?: string }) => {
    const log = getLogger();
    const { container, config } = await getContainer({ needsProviders: true });
    const { runRetrievalGate } = await import("@alexandria/evaluation");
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

    // Stamp the vault HEAD so two eval reports can be compared to each other.
    const head = await container.vault.getHeadSha();

    // Thresholds and the gate decision live in @alexandria/evaluation: they are
    // evaluation policy, and a transport holding them means the next transport
    // to expose `eval` has to duplicate them (ADR-0010).
    const gate = await runRetrievalGate(
      cases,
      async (query) => {
        // Through the use case, not container.search.
        const r = await searchKnowledge(query, { search: container.search });
        if (!r.ok) throw new Error(r.error.message);
        return r.value;
      },
      {
        topK: config.search.defaultTopK,
        ...(head.ok && head.value !== "" ? { commitSha: head.value } : {}),
      },
    );
    if (!gate.ok) {
      log.error(gate.error);
      process.exit(1);
    }

    console.warn(JSON.stringify(gate.value.report, null, 2));
    process.exit(gate.value.passed ? 0 : 1);
  });

export { program };

/**
 * Every command this CLI registers. Exported so the transport-parity check can
 * read the real set instead of trusting ADR-0010's table to stay current.
 */
export function commandNames(): string[] {
  return program.commands.map((c) => c.name());
}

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
        process.exitCode = 1;
      },
    )
    .catch(() => {
      process.exitCode = 1;
    });
}
