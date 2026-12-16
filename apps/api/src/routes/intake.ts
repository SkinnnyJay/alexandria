import { inferSourceKind, intakeSource } from "@alexandria/application";
import { SourceDescriptor } from "@alexandria/contracts";
import { ErrorCode } from "@alexandria/errors";
import { withSession } from "@alexandria/runtime";
import type { Context } from "hono";
import { failure, HTTP_STATUS, readJson, refuse, TRANSPORT } from "../http.js";
import type { RouteContext } from "../route-context.js";

interface IntakeBody {
  uri?: string;
  trust?: string;
  title?: string;
}

function runIntake(
  { container, config }: RouteContext,
  descriptor: SourceDescriptor,
  body: IntakeBody,
) {
  return withSession(container.sessions, TRANSPORT, "POST /intake", body, () =>
    intakeSource(descriptor, {
      intake: container.intake,
      compiler: container.compiler,
      sources: container.sources,
      patches: container.patches,
      approvalMode: config.approvalMode,
      writer: container.writer,
      vault: container.vault,
      search: container.search,
      decisions: container.decisions,
    }),
  );
}

export function intakeHandler(
  context: RouteContext,
  allowIntake: () => boolean,
) {
  return async (c: Context) => {
    if (!allowIntake()) {
      return refuse(
        c,
        ErrorCode.enum.RATE_LIMITED,
        "Intake rate limit exceeded",
        HTTP_STATUS.tooManyRequests,
      );
    }
    const body = await readJson<IntakeBody>(c);
    if (body === undefined) {
      return refuse(c, ErrorCode.enum.VALIDATION_FAILED, "Invalid JSON body");
    }
    if (!body.uri || typeof body.uri !== "string") {
      return refuse(c, ErrorCode.enum.VALIDATION_FAILED, "uri is required");
    }
    const parsed = SourceDescriptor.safeParse({
      kind: inferSourceKind(body.uri),
      uri: body.uri,
      trust: body.trust ?? "standard",
      ...(body.title !== undefined ? { title: body.title } : {}),
    });
    if (!parsed.success) {
      return refuse(
        c,
        ErrorCode.enum.SOURCE_UNSUPPORTED_TYPE,
        parsed.error.issues[0]?.message ?? "Invalid source descriptor",
      );
    }
    const result = await runIntake(context, parsed.data, body);
    if (!result.ok) return failure(c, result.error);
    return c.json(result.value, HTTP_STATUS.created);
  };
}
