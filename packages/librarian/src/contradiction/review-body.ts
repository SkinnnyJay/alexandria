import { createHash } from "node:crypto";
import { pairKey } from "./pairs.js";
import type { ConflictPair } from "./types.js";

const FINGERPRINT_CHARS = 16;
const SCORE_DECIMALS = 2;

function conflictFingerprint(conflicts: ConflictPair[]): string {
  const raw = conflicts.map((c) => pairKey(c.a, c.b)).join(";;");
  return createHash("sha256")
    .update(raw)
    .digest("hex")
    .slice(0, FINGERPRINT_CHARS);
}

export function alreadyListed(
  existingBody: string,
  conflicts: ConflictPair[],
): boolean {
  const fp = conflictFingerprint(conflicts);
  if (existingBody.includes(`<!-- alexandria:contradiction-hash=${fp} -->`)) {
    return true;
  }
  if (existingBody.includes(`<!-- contradiction-fp:`)) {
    return conflicts.every(
      (c) =>
        existingBody.includes(c.a.text) &&
        existingBody.includes(c.b.text) &&
        existingBody.includes(c.a.vaultPath) &&
        existingBody.includes(c.b.vaultPath),
    );
  }
  return false;
}

function fenceClaim(text: string): string {
  // Collapse newlines and neutralize nested quote markers to keep blockquotes safe.
  return text.replace(/\n/g, " ").replace(/^>/gm, "›").replace(/`/g, "'");
}

export function buildReviewBody(conflicts: ConflictPair[]): string {
  const fp = conflictFingerprint(conflicts);
  const sections = conflicts.map((c, i) => {
    return [
      `### ${i + 1}. \`${c.a.vaultPath}\` vs \`${c.b.vaultPath}\``,
      "",
      `- **${c.a.pageTitle.replace(/[`*]/g, "")}** (\`${c.a.vaultPath}\`):`,
      `  > ${fenceClaim(c.a.text)}`,
      `- **${c.b.pageTitle.replace(/[`*]/g, "")}** (\`${c.b.vaultPath}\`):`,
      `  > ${fenceClaim(c.b.text)}`,
      "",
      c.disagreement !== undefined
        ? `_Disagrees on ${c.disagreement} — overlap ${c.jaccard.toFixed(SCORE_DECIMALS)}_`
        : `_Overlap (Jaccard): ${c.jaccard.toFixed(SCORE_DECIMALS)}_`,
    ].join("\n");
  });

  return [
    `<!-- alexandria:contradiction-hash=${fp} -->`,
    "",
    "# Contradiction review",
    "",
    "Detected conflicting claim-like statements across vault pages. Review and resolve manually.",
    "",
    `**Conflicts found:** ${conflicts.length}`,
    "",
    "## Conflicts",
    "",
    ...sections,
  ].join("\n");
}
