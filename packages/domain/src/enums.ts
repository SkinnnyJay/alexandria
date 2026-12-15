/**
 * Domain enumerations: page kinds, lifecycle states, and trust levels.
 *
 * @packageDocumentation
 */
import { z } from "zod";

export const PageKind = z.enum([
  "concept",
  "entity",
  "synthesis",
  "run",
  "notebook",
]);
export type PageKind = z.infer<typeof PageKind>;

export const PageStatus = z.enum(["draft", "published", "archived"]);
export type PageStatus = z.infer<typeof PageStatus>;

/**
 * The states a patch actually passes through. Kept to what the pipeline
 * produces: a state no code can reach is a state `patch:list --state` offers
 * and never fills.
 */
export const KnowledgeState = z.enum([
  "staged",
  "approved",
  "committed",
  "rejected",
]);
export type KnowledgeState = z.infer<typeof KnowledgeState>;

export const ClaimStatus = z.enum([
  "supported",
  "disputed",
  "unsupported",
  "retracted",
]);
export type ClaimStatus = z.infer<typeof ClaimStatus>;

export const TrustLevel = z.enum(["untrusted", "standard", "trusted"]);
export type TrustLevel = z.infer<typeof TrustLevel>;

export const ApprovalOutcome = z.enum(["approved", "rejected"]);
export type ApprovalOutcome = z.infer<typeof ApprovalOutcome>;

/** A path relative to the vault root. Never absolute; never contains '..' */
export const VaultPath = z
  .string()
  .min(1)
  .refine(
    (p) => !p.startsWith("/") && !p.includes("..") && !p.includes("\\"),
    "VaultPath must be relative and must not contain '..' or backslashes",
  );
export type VaultPath = z.infer<typeof VaultPath>;

export const Capability = z.enum([
  "network",
  "filesystem:read",
  "filesystem:write:staging",
  "process:docker",
  "model:invoke",
]);
export type Capability = z.infer<typeof Capability>;

/** Commit-message prefix and auto-approval key; one per patch producer. */
export const GitLifecyclePhase = z.enum([
  "compile",
  "wiki",
  "research",
  "librarian",
  "system",
]);
export type GitLifecyclePhase = z.infer<typeof GitLifecyclePhase>;
