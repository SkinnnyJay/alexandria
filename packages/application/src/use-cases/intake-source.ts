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
import { basename } from "node:path";
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";
import type {
  KnowledgePage,
  KnowledgePatch,
  SourceDescriptor,
} from "@alexandria/contracts";
import type { SourceId } from "@alexandria/domain";
import { VaultPath, hashContent } from "@alexandria/domain";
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
import { approveAndCommit } from "./approve-and-commit.js";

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

function titleFromUri(uri: string): string | undefined {
  let last: string;
  try {
    const url = new URL(uri);
    const segments = url.pathname.split("/").filter(Boolean);
    last = segments[segments.length - 1] ?? url.hostname;
  } catch {
    last = basename(uri);
  }
  const stem = last.replace(/\.[^./\\]+$/, "").trim();
  return stem.length > 0 ? stem : undefined;
}

// Look up via the committed compile patch: a hand-written page may cite the same source
// and must not be overwritten.
async function findPageForSource(
  sourceId: SourceId,
  vault: KnowledgeVaultPort | undefined,
  patches: PatchStorePort,
): Promise<KnowledgePage | undefined> {
  if (vault === undefined) return undefined;

  const committed = await patches.listPatchesByState("committed");
  if (!committed.ok) return undefined;

  const produced = committed.value
    .filter((p) => p.phase === "compile" && p.sourceIds.includes(sourceId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (produced === undefined) return undefined;

  const path = VaultPath.safeParse(produced.targetPath);
  if (!path.success) return undefined;

  const page = await vault.getPage(path.data);
  return page.ok ? page.value : undefined;
}

async function withBaseHash(
  patch: KnowledgePatch,
  vault: KnowledgeVaultPort | undefined,
): Promise<KnowledgePatch> {
  if (patch.op === "create" || vault === undefined) return patch;
  const path = VaultPath.safeParse(patch.targetPath);
  if (!path.success) return patch;
  const current = await vault.getRawPage(path.data);
  if (!current.ok || current.value === undefined) return patch;
  return { ...patch, baseContentHash: hashContent(current.value) };
}

function mergeSourceIds(
  existing: SourceId[] | undefined,
  sourceId: SourceId,
): SourceId[] {
  return [...new Set([...(existing ?? []), sourceId])];
}

function headingFromText(text: string): string | undefined {
  for (const line of text.slice(0, 2000).split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("<!--")) continue;
    const heading = /^#{1,2}\s+(.+)$/.exec(trimmed);
    return heading === null ? undefined : heading[1]?.trim() || undefined;
  }
  return undefined;
}

export async function intakeSource(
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

  const evidenceResult =
    await ports.compiler.extractEvidence(revisionWithSource);
  if (!evidenceResult.ok) return evidenceResult;

  const claimsResult = await ports.compiler.extractClaims(evidenceResult.value);
  if (!claimsResult.ok) return claimsResult;

  const existingPage = await findPageForSource(
    source.id,
    ports.vault,
    ports.patches,
  );

  const title =
    source.title ??
    headingFromText(revisionWithSource.rawText) ??
    titleFromUri(source.uri);
  const patchResult = await ports.compiler.generatePatch(
    claimsResult.value,
    existingPage,
    {
      ...(title !== undefined ? { title } : {}),
      sourceIds: mergeSourceIds(existingPage?.sourceIds, source.id),
      sourceText: revisionWithSource.rawText,
    },
  );
  if (!patchResult.ok) return patchResult;

  const staged = await withBaseHash(patchResult.value, ports.vault);

  const saved = await ports.patches.savePatch(staged);
  if (!saved.ok) return saved;

  const policy = ports.approvalMode ?? "human";
  const { writer, vault, search, decisions } = ports;
  if (
    !shouldAutoApprove(saved.value.phase, policy) ||
    writer === undefined ||
    vault === undefined ||
    search === undefined
  ) {
    return saved;
  }

  const committed = await approveAndCommit(
    saved.value.id,
    "policy",
    `auto-approved by approvalMode=${policy}`,
    {
      patches: ports.patches,
      writer,
      vault,
      search,
      ...(decisions !== undefined ? { decisions } : {}),
    },
    { policyRule: `approvalMode=${policy}` },
  );
  if (!committed.ok) return committed;
  // A commit failure arrives inside an ok Result.
  if (committed.value.commit.status === "failed") {
    const { error } = committed.value.commit;
    return err(
      appError(
        error.code,
        `Patch ${saved.value.id} was approved but the commit failed: ` +
          `${error.message}. Retry with \`patch:commit ${saved.value.id}\`.`,
        error.details ?? {},
      ),
    );
  }

  const reread = await ports.patches.getPatch(saved.value.id);
  return reread.ok ? reread : ok(saved.value);
}
