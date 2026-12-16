import { runLibrarian } from "@alexandria/application";
import { DEFAULT_LIBRARIAN_MAX_CANDIDATES } from "@alexandria/contracts";
import { ErrorCode } from "@alexandria/errors";
import { withSession } from "@alexandria/runtime";
import type { Context } from "hono";
import { failure, refuse, TRANSPORT } from "../http.js";
import type { RouteContext } from "../route-context.js";

interface LibrarianBody {
  dryRun?: boolean;
  maxCandidates?: number;
}

/**
 * No body means defaults. A body that cannot be read must not mean a real run,
 * and a dryRun of "true" or 1 would be half-honoured downstream.
 */
function parseBody(text: string): LibrarianBody | undefined {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(text.trim() === "" ? "{}" : text);
  } catch {
    return undefined;
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    ("dryRun" in parsed && typeof parsed.dryRun !== "boolean")
  ) {
    return undefined;
  }
  return parsed as LibrarianBody;
}

export function librarianHandler({ container, config }: RouteContext) {
  return async (c: Context) => {
    const body = parseBody(await c.req.text());
    if (body === undefined) {
      return refuse(
        c,
        ErrorCode.enum.VALIDATION_FAILED,
        "Body must be an object and dryRun a boolean",
      );
    }
    const result = await withSession(
      container.sessions,
      TRANSPORT,
      "POST /librarian/run",
      body,
      () =>
        runLibrarian(
          {
            vault: container.vault,
            librarian: container.librarian,
            patches: container.patches,
            approvalMode: config.approvalMode,
            writer: container.writer,
            search: container.search,
            decisions: container.decisions,
          },
          {
            ...(body.dryRun !== undefined ? { dryRun: body.dryRun } : {}),
            maxCandidates:
              body.maxCandidates ?? DEFAULT_LIBRARIAN_MAX_CANDIDATES,
          },
        ),
    );
    if (!result.ok) return failure(c, result.error);
    return c.json(result.value);
  };
}
