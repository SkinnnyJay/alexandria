/**
 * Policy: approval rules for the Alexandria platform.
 *
 * Capability gating for plugins is enforced by `policyLevel` in
 * `@alexandria/plugin-sdk` (and host config helpers). Per-plugin grant
 * stores remain a future worker-tier concern (ADR-005 / ADR-011).
 *
 * @packageDocumentation
 */
import type { GitLifecyclePhase } from "@alexandria/domain";

// ── Auto-approval policy ───────────────────────────────────────────────────────

export type ApprovalPolicy =
  "human" | "auto-approve-librarian" | "auto-approve-all";

export function shouldAutoApprove(
  phase: GitLifecyclePhase,
  policy: ApprovalPolicy,
): boolean {
  if (policy === "auto-approve-all") return true;
  if (policy === "auto-approve-librarian" && phase === "librarian") return true;
  return false;
}
