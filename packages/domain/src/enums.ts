/**
 * Domain enumerations: page kinds, lifecycle states, and trust levels.
 *
 * @packageDocumentation
 */
import { z } from "zod";

// ── Page ───────────────────────────────────────────────────────────────────────

export const PageKind = z.enum([
  "concept", // an idea, technology, or abstract topic
  "entity", // a named person, organization, project, or product
  "synthesis", // a distilled summary across multiple sources
  "run", // a research experiment run record
  "notebook", // informal working notes or scratch space
]);
export type PageKind = z.infer<typeof PageKind>;

export const PageStatus = z.enum([
  "draft", // being authored, not yet published
  "published", // canonical and findable
  "archived", // retained for history, not actively maintained
]);
export type PageStatus = z.infer<typeof PageStatus>;

// ── Knowledge lifecycle ─────────────────────────────────────────────────────────

/**
 * The states a patch actually passes through. Kept to what the pipeline
 * produces: a state no code can reach is a state `patch:list --state` offers
 * and never fills.
 */
export const KnowledgeState = z.enum([
  "staged", // patch proposed, awaiting review
  "approved", // human or auto-policy approved
  "committed", // written to Git vault
  "rejected", // rejected by a human or by policy
]);
export type KnowledgeState = z.infer<typeof KnowledgeState>;

// ── Claim ──────────────────────────────────────────────────────────────────────

export const ClaimStatus = z.enum([
  "supported", // evidence supports the claim
  "disputed", // evidence exists on both sides
  "unsupported", // no evidence found
  "retracted", // previously supported, now contradicted
]);
export type ClaimStatus = z.infer<typeof ClaimStatus>;

// ── Source trust ───────────────────────────────────────────────────────────────

export const TrustLevel = z.enum([
  "untrusted", // external / unknown origin (default for web)
  "standard", // verified and acknowledged source
  "trusted", // high-confidence, operator-designated
]);
export type TrustLevel = z.infer<typeof TrustLevel>;

// ── Approval decision ──────────────────────────────────────────────────────────

export const ApprovalOutcome = z.enum(["approved", "rejected"]);
export type ApprovalOutcome = z.infer<typeof ApprovalOutcome>;

// ── Vault path ─────────────────────────────────────────────────────────────────

/** A path relative to the vault root. Never absolute; never contains '..' */
export const VaultPath = z
  .string()
  .min(1)
  .refine(
    (p) => !p.startsWith("/") && !p.includes("..") && !p.includes("\\"),
    "VaultPath must be relative and must not contain '..' or backslashes",
  );
export type VaultPath = z.infer<typeof VaultPath>;

// ── Workflow capability ────────────────────────────────────────────────────────

export const Capability = z.enum([
  "network",
  "filesystem:read",
  "filesystem:write:staging",
  "process:docker",
  "model:invoke",
]);
export type Capability = z.infer<typeof Capability>;

// ── Git lifecycle phases ───────────────────────────────────────────────────────

/** Commit-message prefix and auto-approval key; one per patch producer. */
export const GitLifecyclePhase = z.enum([
  "compile",
  "wiki",
  "research",
  "librarian",
  "system",
]);
export type GitLifecyclePhase = z.infer<typeof GitLifecyclePhase>;
