/**
 * intakeSource: acquire a URI, compile it into a KnowledgePatch, and persist the patch.
 *
 * Pipeline: acquire → upsert source → put revision → extract evidence → claims → patch → save
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type { KnowledgePatch, SourceDescriptor } from "@alexandria/contracts";
import { shouldAutoApprove } from "@alexandria/policy";
import type { ApprovalPolicy } from "@alexandria/policy";
import type {
  IntakePort,
  CompilerPort,
  SourceStorePort,
  PatchStorePort,
} from "../ports.js";

export interface IntakeSourcePorts {
  intake: IntakePort;
  compiler: CompilerPort;
  sources: SourceStorePort;
  patches: PatchStorePort;
  /** Optional approval policy — when auto, advances staged → approved */
  approvalMode?: ApprovalPolicy;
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

  // Persist revision after source row exists (FK). Dedup may return an existing
  // revision — putRevision is idempotent (INSERT OR REPLACE).
  const revisionWithSource = { ...revision, sourceId: source.id };
  const revStored = await ports.sources.putRevision(revisionWithSource);
  if (!revStored.ok) return revStored;

  const evidenceResult = await ports.compiler.extractEvidence(revisionWithSource);
  if (!evidenceResult.ok) return evidenceResult;

  const claimsResult = await ports.compiler.extractClaims(evidenceResult.value);
  if (!claimsResult.ok) return claimsResult;

  const patchResult = await ports.compiler.generatePatch(claimsResult.value);
  if (!patchResult.ok) return patchResult;

  let patch: KnowledgePatch = {
    ...patchResult.value,
    sourceIds: [source.id],
  };

  const policy = ports.approvalMode ?? "human";
  if (shouldAutoApprove(patch.phase, policy)) {
    patch = { ...patch, state: "approved" };
  }

  return ports.patches.savePatch(patch);
}
