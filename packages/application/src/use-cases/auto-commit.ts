import type { KnowledgePatch } from "@alexandria/contracts";
import { ApprovalActor } from "@alexandria/contracts";
import type { Result } from "@alexandria/errors";
import type { ApprovalPolicy } from "@alexandria/policy";
import type {
  ApproveAndCommitPorts,
  ApproveAndCommitResult,
} from "./approve-and-commit.js";
import { approveAndCommit } from "./approve-and-commit.js";

/** Approve and commit a patch on the configured policy's authority. */
export function commitByPolicy(
  patch: KnowledgePatch,
  policy: ApprovalPolicy,
  ports: Omit<ApproveAndCommitPorts, "decisions"> & {
    decisions?: ApproveAndCommitPorts["decisions"] | undefined;
  },
): Promise<Result<ApproveAndCommitResult>> {
  const { patches, writer, vault, search, decisions } = ports;
  return approveAndCommit(
    patch.id,
    ApprovalActor.enum.policy,
    `auto-approved by approvalMode=${policy}`,
    {
      patches,
      writer,
      vault,
      search,
      ...(decisions !== undefined ? { decisions } : {}),
    },
    { policyRule: `approvalMode=${policy}` },
  );
}
