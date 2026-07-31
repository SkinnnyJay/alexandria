/**
 * Infer SourceKind from a URI (shared by transports — avoid duplicated heuristics).
 *
 * @packageDocumentation
 */
import type { SourceKind } from "@alexandria/contracts";

export function inferSourceKind(uri: string): SourceKind {
  const trimmed = uri.trim().toLowerCase();
  if (trimmed.startsWith("https://") || trimmed.startsWith("http://")) {
    return "url";
  }
  return "file";
}
