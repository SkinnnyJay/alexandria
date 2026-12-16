import {
  getSessionHistory,
  listPageClaims,
  listPatchDecisions,
} from "@alexandria/application";
import { PageId } from "@alexandria/contracts";
import type { CliContext } from "../context.js";
import { EXIT_FAILURE, orExit, parsePatchId } from "../context.js";

const COST_DECIMALS = 4;
const SEQUENCE_DIGITS = 3;
const OUTCOME_WIDTH = 8;
const ACTOR_WIDTH = 6;
const POLARITY_WIDTH = 8;
const CONFIDENCE_DECIMALS = 2;

type History = Extract<
  Awaited<ReturnType<typeof getSessionHistory>>,
  { ok: true }
>["value"];

function printHistory({ session, events }: History): void {
  console.warn(`Session ${session.id}`);
  console.warn(`  Transport: ${session.transport}`);
  console.warn(`  Started:   ${session.startedAt}`);
  console.warn(`  Ended:     ${session.endedAt ?? "(open)"}`);
  const cost = session.totalCostUsd.toFixed(COST_DECIMALS);
  console.warn(`  Cost:      $${cost} (${session.totalTokensUsed} tokens)`);

  if (events.length === 0) {
    console.warn("No events.");
    return;
  }
  for (const event of events) {
    const { kind, ...detail } = event.payload;
    const suffix =
      Object.keys(detail).length > 0 ? `  ${JSON.stringify(detail)}` : "";
    const seq = String(event.seq).padStart(SEQUENCE_DIGITS, "0");
    console.warn(`  #${seq}  ${event.occurredAt}  ${kind}${suffix}`);
  }
}

export function registerSession(context: CliContext): void {
  context.program
    .command("session <sessionId>")
    .description("Show a session and its event log")
    .action(async (sessionId: string) => {
      const log = context.getLogger();
      const { container } = await context.getContainer();
      const result = await getSessionHistory(sessionId, {
        sessions: container.sessions,
      });
      printHistory(orExit(result, log));
    });
}

export function registerPatchHistory(context: CliContext): void {
  context.program
    .command("patch:history <patchId>")
    .description("Show the approval/rejection decisions recorded for a patch")
    .action(async (patchId: string) => {
      const log = context.getLogger();
      const { container } = await context.getContainer();
      const id = parsePatchId(patchId);
      const result = await listPatchDecisions(id, {
        decisions: container.decisions,
      });
      const decisions = orExit(result, log);
      if (decisions.length === 0) {
        console.warn("No decisions.");
        return;
      }
      for (const decision of decisions) {
        console.warn(
          `${decision.outcome.padEnd(OUTCOME_WIDTH)}  ${decision.actor.padEnd(ACTOR_WIDTH)}  ${decision.decidedAt}`,
        );
        console.warn(`  ${decision.reason}`);
      }
    });
}

export function registerClaims(context: CliContext): void {
  context.program
    .command("claims <pageId>")
    .description("List the recorded claims for a page")
    .action(async (pageId: string) => {
      const log = context.getLogger();
      const { container } = await context.getContainer();
      const id = PageId.safeParse(pageId);
      if (!id.success) {
        console.error(`Invalid page ID: ${pageId}`);
        process.exit(EXIT_FAILURE);
      }
      const result = await listPageClaims(id.data, {
        claims: container.claims,
      });
      const claims = orExit(result, log);
      if (claims.length === 0) {
        console.warn("No claims.");
        return;
      }
      for (const claim of claims) {
        const confidence = claim.confidence.toFixed(CONFIDENCE_DECIMALS);
        console.warn(
          `${claim.id}  ${claim.polarity.padEnd(POLARITY_WIDTH)}  ${confidence}  ${claim.vaultPath}`,
        );
        console.warn(`  ${claim.statement}`);
      }
    });
}
