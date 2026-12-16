import { inferSourceKind, intakeSource } from "@alexandria/application";
import type { AlexandriaConfig } from "@alexandria/config";
import { SourceDescriptor } from "@alexandria/contracts";
import type { KnowledgePatch } from "@alexandria/contracts";
import { withSession } from "@alexandria/runtime";
import type { AlexandriaContainer } from "@alexandria/runtime";
import type { CliContext, Logger } from "../context.js";
import { EXIT_FAILURE, orExit, TRANSPORT } from "../context.js";

interface IntakeOptions {
  trust: string;
  title?: string;
}

function parseDescriptor(
  uri: string,
  options: IntakeOptions,
  log: Logger,
): SourceDescriptor {
  const parsed = SourceDescriptor.safeParse({
    kind: inferSourceKind(uri),
    uri,
    trust: options.trust,
    ...(options.title !== undefined ? { title: options.title } : {}),
  });
  if (parsed.success) return parsed.data;
  const detail = parsed.error.issues
    .map((i) => `${i.path.join(".") || "input"}: ${i.message}`)
    .join("; ");
  log.error(`Invalid intake arguments — ${detail}`);
  return process.exit(EXIT_FAILURE);
}

function stageIntake(
  container: AlexandriaContainer,
  config: AlexandriaConfig,
  descriptor: SourceDescriptor,
  options: IntakeOptions,
) {
  const { uri } = descriptor;
  return withSession(
    container.sessions,
    TRANSPORT,
    "intake",
    { uri, trust: options.trust, title: options.title },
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
}

function printPatch(patch: KnowledgePatch): void {
  console.warn(`✓ Patch created: ${patch.id}`);
  console.warn(`  Path: ${patch.targetPath}`);
  console.warn(`  State: ${patch.state}`);
  console.warn(`  Claims: ${patch.claimIds.length}`);
  console.warn(`  Sources: ${patch.sourceIds.length}`);
}

export function registerIntake(context: CliContext): void {
  context.program
    .command("intake <uri>")
    .description("Acquire a source URI into the vault")
    .option("--trust <level>", "Trust: untrusted|standard|trusted", "standard")
    .option("--title <title>", "Optional title override")
    .action(async (uri: string, options: IntakeOptions) => {
      const log = context.getLogger();
      const { container, config } = await context.getContainer({
        needsProviders: true,
      });
      const descriptor = parseDescriptor(uri, options, log);
      const result = await stageIntake(container, config, descriptor, options);
      printPatch(orExit(result, log, "intake failed"));
    });
}
