import type { Claim, Evidence } from "@alexandria/contracts";
import { newClaimId } from "@alexandria/domain";
import type { Result } from "@alexandria/errors";
import { appError, ErrorCode, err, ok } from "@alexandria/errors";
import type { ClaimItem } from "./claim-parser.js";

/** Attribute model claims to evidence, round-robin. */
export function toClaims(
  items: ClaimItem[],
  evidence: Evidence[],
): Result<Claim[]> {
  const now = new Date().toISOString();
  const claims: Claim[] = [];
  for (const [i, item] of items.entries()) {
    const evd = evidence[i % evidence.length];
    if (evd === undefined) {
      return err(
        appError(
          ErrorCode.enum.LLM_INVALID_RESPONSE,
          "Evidence selection failed",
        ),
      );
    }
    claims.push({
      id: newClaimId(),
      schemaVersion: 1 as const,
      statement: item.statement.trim(),
      status: item.status,
      evidenceIds: [evd.id],
      confidence: item.confidence,
      tags: [],
      extractedAt: now,
      updatedAt: now,
    });
  }
  return ok(claims);
}
