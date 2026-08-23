/**
 * Content hashing for optimistic concurrency on vault pages.
 *
 * @packageDocumentation
 */
import { createHash } from "node:crypto";

/** SHA-256 of `content`, lowercase hex. */
export function hashContent(content: string): string {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}
