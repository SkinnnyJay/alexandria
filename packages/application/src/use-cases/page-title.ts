import { basename } from "node:path";

/** How far into a source to look for its heading. */
const HEADING_SEARCH_CHARS = 2_000;

export function titleFromUri(uri: string): string | undefined {
  let last: string;
  try {
    const url = new URL(uri);
    const segments = url.pathname.split("/").filter(Boolean);
    last = segments[segments.length - 1] ?? url.hostname;
  } catch {
    last = basename(uri);
  }
  const stem = last.replace(/\.[^./\\]+$/, "").trim();
  return stem.length > 0 ? stem : undefined;
}

export function headingFromText(text: string): string | undefined {
  for (const line of text.slice(0, HEADING_SEARCH_CHARS).split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("<!--")) continue;
    const heading = /^#{1,2}\s+(.+)$/.exec(trimmed);
    return heading === null ? undefined : heading[1]?.trim() || undefined;
  }
  return undefined;
}
