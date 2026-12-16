import type {
  KnowledgePage,
  KnowledgePatch,
  ResearchRun,
} from "@alexandria/contracts";
import { KnowledgePatchSchema, PatchOp } from "@alexandria/contracts";
import type { PageId } from "@alexandria/domain";
import {
  GitLifecyclePhase,
  KnowledgeState,
  newPatchId,
  PageKind,
  PageStatus,
} from "@alexandria/domain";
import { serializePage } from "@alexandria/vault";

const LOG_EXCERPT_CHARS = 4_096;
const MS_PER_SECOND = 1_000;

export interface FinishedRun {
  run: ResearchRun;
  durationMs: number;
  /** Set when the container was killed for running too long. */
  timeoutMs: number | undefined;
}

function seconds(ms: number): string {
  return `${(ms / MS_PER_SECOND).toFixed(1)}s`;
}

function metricsTable({ metrics }: ResearchRun): string {
  if (metrics.length === 0) return "";
  const rows = metrics.map(
    (m) =>
      `| ${m.name} | ${m.value}${m.unit ? ` ${m.unit}` : ""} | ${m.step ?? "-"} |`,
  );
  return `\n\n## Metrics\n\n| Metric | Value | Step |\n|--------|-------|------|\n${rows.join("\n")}`;
}

function renderBody({ run, durationMs, timeoutMs }: FinishedRun): string {
  const exit =
    timeoutMs === undefined
      ? run.exitCode
      : `none — timed out after ${seconds(timeoutMs)}`;
  return `# ${run.name}

${run.description}

**Status:** ${run.status}  
**Image:** \`${run.runner}\`  
**Duration:** ${seconds(durationMs)}  
**Exit Code:** ${exit}
${metricsTable(run)}

## Logs

\`\`\`
${run.logs.slice(0, LOG_EXCERPT_CHARS)}
\`\`\`
`;
}

/** The staged wiki page describing a finished run. */
export function reportPatch(
  finished: FinishedRun,
  pageId: PageId,
  wikiPath: string,
): KnowledgePatch {
  const { run } = finished;
  const { startedAt, finishedAt = startedAt } = run;
  const body = renderBody(finished);
  const page: KnowledgePage = {
    id: pageId,
    schemaVersion: 1,
    kind: PageKind.enum.run,
    status: PageStatus.enum.published,
    title: run.name,
    tags: ["research", "run"],
    sourceIds: [],
    claimIds: [],
    createdAt: startedAt,
    updatedAt: finishedAt,
    vaultPath: wikiPath,
    body,
    wordCount: body.trim().split(/\s+/).filter(Boolean).length,
  };

  return KnowledgePatchSchema.parse({
    id: newPatchId(),
    schemaVersion: 1,
    op: PatchOp.enum.create,
    state: KnowledgeState.enum.staged,
    phase: GitLifecyclePhase.enum.research,
    targetPath: wikiPath,
    proposedContent: serializePage(page),
    rationale: `Auto-generated wiki page for research run: ${run.name}`,
    createdAt: startedAt,
    updatedAt: finishedAt,
  });
}
