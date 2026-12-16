/**
 * intakeSource: acquire a URI, compile it into a KnowledgePatch, and persist the patch.
 *
 * Pipeline: acquire → upsert source → put revision → extract evidence → claims → patch → save
 *
 * When `approvalMode` auto-approves this phase the patch is also committed, so
 * `auto-approve-*` reaches Git rather than parking a patch in a state no
 * transport lists.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";
import type { KnowledgePatch, SourceDescriptor } from "@alexandria/contracts";
import type { SourceId } from "@alexandria/domain";
import { shouldAutoApprove } from "@alexandria/policy";
import type { ApprovalPolicy } from "@alexandria/policy";
import type {
  IntakePort,
  CompilerPort,
  SourceStorePort,
  PatchStorePort,
  KnowledgeWriterPort,
  KnowledgeVaultPort,
  SearchPort,
  DecisionStorePort,
} from "../ports.js";
import { commitByPolicy } from "./auto-commit.js";
import { COMMIT_STATUS } from "./commit-status.js";
import { findPageForSource } from "./find-page.js";
import { headingFromText, titleFromUri } from "./page-title.js";
import { withBaseHash } from "./stamp-base.js";

export interface IntakeSourcePorts {
  intake: IntakePort;
  compiler: CompilerPort;
  sources: SourceStorePort;
  patches: PatchStorePort;
  /** Optional approval policy — when auto, approves and commits in one pass. */
  approvalMode?: ApprovalPolicy;
  /** Required for the auto-approve path; unused under `human` approval. */
  writer?: KnowledgeWriterPort;
  vault?: KnowledgeVaultPort;
  search?: SearchPort;
  decisions?: DecisionStorePort;
}

function mergeSourceIds(
  existing: SourceId[] | undefined,
  sourceId: SourceId,
): SourceId[] {
  return [...new Set([...(existing ?? []), sourceId])];
}

/** Acquire, persist the source and revision, and compile them into a patch. */
async function compileSource(
  descriptor: SourceDescriptor,
  ports: IntakeSourcePorts,
): Promise<Result<KnowledgePatch>> {
  const acquired = await ports.intake.acquire(descriptor);
  if (!acquired.ok) return acquired;
  const { source, revision } = acquired.value;

  const sourceResult = await ports.sources.upsertSource(source);
  if (!sourceResult.ok) return sourceResult;

  const revisionWithSource = { ...revision, sourceId: source.id };
  const revStored = await ports.sources.putRevision(revisionWithSource);
  if (!revStored.ok) return revStored;

  const evidence = await ports.compiler.extractEvidence(revisionWithSource);
  if (!evidence.ok) return evidence;
  const claims = await ports.compiler.extractClaims(evidence.value);
  if (!claims.ok) return claims;

  const existingPage = await findPageForSource(
    source.id,
    ports.vault,
    ports.patches,
  );
  const title =
    source.title ??
    headingFromText(revisionWithSource.rawText) ??
    titleFromUri(source.uri);
  return ports.compiler.generatePatch(claims.value, existingPage, {
    ...(title !== undefined ? { title } : {}),
    sourceIds: mergeSourceIds(existingPage?.sourceIds, source.id),
    sourceText: revisionWithSource.rawText,
  });
}

async function autoApprove(
  patch: KnowledgePatch,
  ports: IntakeSourcePorts,
): Promise<Result<KnowledgePatch>> {
  const policy = ports.approvalMode ?? "human";
  const { writer, vault, search, decisions, patches } = ports;
  if (
    !shouldAutoApprove(patch.phase, policy) ||
    writer === undefined ||
    vault === undefined ||
    search === undefined
  ) {
    return ok(patch);
  }

  const committed = await commitByPolicy(patch, policy, {
    patches,
    writer,
    vault,
    search,
    decisions,
  });
  if (!committed.ok) return committed;
  // A commit failure arrives inside an ok Result.
  if (committed.value.commit.status === COMMIT_STATUS.failed) {
    const { error } = committed.value.commit;
    return err(
      appError(
        error.code,
        `Patch ${patch.id} was approved but the commit failed: ` +
          `${error.message}. Retry with \`patch:commit ${patch.id}\`.`,
        error.details ?? {},
      ),
    );
  }

  const reread = await patches.getPatch(patch.id);
  return reread.ok ? reread : ok(patch);
}

export async function intakeSource(
  descriptor: SourceDescriptor,
  ports: IntakeSourcePorts,
): Promise<Result<KnowledgePatch>> {
  const compiled = await compileSource(descriptor, ports);
  if (!compiled.ok) return compiled;

  const staged = await withBaseHash(compiled.value, ports.vault);
  const saved = await ports.patches.savePatch(staged);
  if (!saved.ok) return saved;
  return autoApprove(saved.value, ports);
}
