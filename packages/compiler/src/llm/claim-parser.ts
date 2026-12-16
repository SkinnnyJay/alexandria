import { DEFAULT_CLAIM_CONFIDENCE } from "@alexandria/contracts";
import { ClaimStatus } from "@alexandria/domain";
import { z } from "zod";

const ClaimItemSchema = z.object({
  statement: z.string().min(1),
  confidence: z.number().min(0).max(1).default(DEFAULT_CLAIM_CONFIDENCE),
  status: ClaimStatus.default(ClaimStatus.enum.supported),
});

export type ClaimItem = z.infer<typeof ClaimItemSchema>;

export function extractClaimItems(text: string): ClaimItem[] | null {
  const fenceMatch = /```json\s*([\s\S]*?)```/.exec(text);
  const fencedJson = fenceMatch?.[1];
  const candidate = fencedJson !== undefined ? fencedJson.trim() : text;

  const start = candidate.indexOf("[");
  const end = candidate.lastIndexOf("]");
  if (start === -1 || end === -1 || end <= start) return null;

  try {
    const parsed: unknown = JSON.parse(candidate.slice(start, end + 1));
    const arr = z.array(z.unknown()).safeParse(parsed);
    if (!arr.success) return null;

    const items = arr.data.flatMap((raw) => {
      const item = ClaimItemSchema.safeParse(raw);
      return item.success ? [item.data] : [];
    });
    return items.length > 0 ? items : null;
  } catch {
    return null;
  }
}
