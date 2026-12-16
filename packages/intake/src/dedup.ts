/**
 * Content hashing for deduplication.
 *
 * @packageDocumentation
 */
import { ENCODING } from "./encoding.js";
import { createHash } from "node:crypto";

/** Returns the SHA-256 hex digest of the input text (UTF-8 encoded). */
export function computeContentHash(text: string): string {
  return createHash("sha256").update(text, ENCODING).digest("hex");
}
