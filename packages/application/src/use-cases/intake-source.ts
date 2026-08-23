/**
 * intakeSource: acquire a URI, compile it into a KnowledgePatch, and persist the patch.
 *
 * Pipeline: acquire → upsert source → put revision → extract evidence → claims → patch → save
 *
 * When `approvalMode` auto-approves this phase the patch is also committed, so
 * `auto-approve-*` reaches Git rather than parking a patch in a state no
 * transport lists.
 *
 * @packageDocumentation
 */
import { basename } from "node:path";
import type { Result } from "@alexandria/errors";
import { ok, err, appError } from "@alexandria/errors";
import type {
  KnowledgePage,
  KnowledgePatch,
  SourceDescriptor,
} from "@alexandria/contracts";
import type { SourceId } from "@alexandria/domain";
import { VaultPath, hashContent } from "@alexandria/domain";
import { shouldAutoApprove } from "@alexandria/policy";
import type { ApprovalPolicy } from "@alexandria/policy";
import type {
  IntakePort,
  CompilerPort,
  SourceStorePort,
  PatchStorePort,
  KnowledgeWriterPort,
  KnowledgeVaultPort,
  SearchPort,
  DecisionStorePort,
} from "../ports.js";
import { approveAndCommit } from "./approve-and-commit.js";

export interface IntakeSourcePorts {
  intake: IntakePort;
  compiler: CompilerPort;
  sources: SourceStorePort;
  patches: PatchStorePort;
  /** Optional approval policy — when auto, approves and commits in one pass. */
  approvalMode?: ApprovalPolicy;
  /** Required for the auto-approve path; unused under `human` approval. */
  writer?: KnowledgeWriterPort;
  vault?: KnowledgeVaultPort;
  search?: SearchPort;
  decisions?: DecisionStorePort;
}

/**
 * A readable page title from a URI: the file's basename, or the URL's last
 * path segment, minus the extension. Beats "Synthesized Knowledge Page" for
 * every real source, and keeps two different files from colliding on one title.
 */
function titleFromUri(uri: string): string | undefined {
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

/**
 * The page a previous intake of this source produced, if there is one.
 *
 * Found through the committed patch that created it, not by scanning pages for
 * one that cites the source: a hand-written page may legitimately cite the
 * same source, and overwriting *that* would destroy work Alexandria never
 * authored. Only `compile`-phase patches count — a librarian or research patch
 * touching the page did not create it.
 *
 * Returns undefined when the page has since been deleted, so an archived page
 * is re-created rather than resurrected in place.
 */
async function findPageForSource(
  sourceId: SourceId,
  vault: KnowledgeVaultPort | undefined,
  patches: PatchStorePort,
): Promise<KnowledgePage | undefined> {
  if (vault === undefined) return undefined;

  const committed = await patches.listPatchesByState("committed");
  if (!committed.ok) return undefined;

  const produced = committed.value
    .filter((p) => p.phase === "compile" && p.sourceIds.includes(sourceId))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  if (produced === undefined) return undefined;

  const path = VaultPath.safeParse(produced.targetPath);
  if (!path.success) return undefined;

  const page = await vault.getPage(path.data);
  return page.ok ? page.value : undefined;
}

/**
 * Record the bytes this patch was built against, so `commitPatch` can refuse
 * if the page moves on before approval. Creates have no base.
 */
async function withBaseHash(
  patch: KnowledgePatch,
  vault: KnowledgeVaultPort | undefined,
): Promise<KnowledgePatch> {
  if (patch.op === "create" || vault === undefined) return patch;
  const path = VaultPath.safeParse(patch.targetPath);
  if (!path.success) return patch;
  const current = await vault.getRawPage(path.data);
  if (!current.ok || current.value === undefined) return patch;
  return { ...patch, baseContentHash: hashContent(current.value) };
}

/** The page's existing sources plus this one, without duplicates. */
function mergeSourceIds(
  existing: SourceId[] | undefined,
  sourceId: SourceId,
): SourceId[] {
  return [...new Set([...(existing ?? []), sourceId])];
}

/**
 * The document's own title: the first ATX heading, if it leads the text.
 *
 * Blank lines and HTML comments are skipped, because provenance is commonly
 * written above the title as a comment. Anything else ends the search — a `#`
 * further down is a section heading, not the subject of the page.
 */
function headingFromText(text: string): string | undefined {
  for (const line of text.slice(0, 2000).split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (trimmed.startsWith("<!--")) continue;
    const heading = /^#{1,2}\s+(.+)$/.exec(trimmed);
    return heading === null ? undefined : heading[1]?.trim() || undefined;
  }
  return undefined;
}

export async function intakeSource(
  descriptor: SourceDescriptor,
  ports: IntakeSourcePorts,
): Promise<Result<KnowledgePatch>> {
  const acquired = await ports.intake.acquire(descriptor);
  if (!acquired.ok) return acquired;

  const { source, revision } = acquired.value;

  const sourceResult = await ports.sources.upsertSource(source);
  if (!sourceResult.ok) return sourceResult;

  // Persist revision after source row exists (FK). Dedup may return an existing
  // revision — putRevision is idempotent (INSERT OR REPLACE).
  const revisionWithSource = { ...revision, sourceId: source.id };
  const revStored = await ports.sources.putRevision(revisionWithSource);
  if (!revStored.ok) return revStored;

  const evidenceResult =
    await ports.compiler.extractEvidence(revisionWithSource);
  if (!evidenceResult.ok) return evidenceResult;

  const claimsResult = await ports.compiler.extractClaims(evidenceResult.value);
  if (!claimsResult.ok) return claimsResult;

  // Re-ingesting a URI updates the page it produced rather than creating a
  // second one. `upsertSource` is keyed on the URI, so the same source id
  // comes back on every intake of the same document; without this, ingesting
  // a file twice leaves two pages that the librarian then flags as duplicates.
  const existingPage = await findPageForSource(
    source.id,
    ports.vault,
    ports.patches,
  );

  // Title and sourceIds go *into* the compiler: it serializes the frontmatter,
  // so anything applied to the returned record would be absent from the bytes
  // that get committed.
  // Explicit --title first, then the document's own heading, then the
  // filename. A Markdown source states its title in its H1; deriving one from
  // the filename instead produced slugs like "141-r-1199-d902031d" for a
  // document whose first line reads "# 141 R 1199", and made every page title
  // unique by construction so duplicate detection could never fire.
  const title =
    source.title ??
    headingFromText(revisionWithSource.rawText) ??
    titleFromUri(source.uri);
  const patchResult = await ports.compiler.generatePatch(
    claimsResult.value,
    existingPage,
    {
      ...(title !== undefined ? { title } : {}),
      sourceIds: mergeSourceIds(existingPage?.sourceIds, source.id),
      sourceText: revisionWithSource.rawText,
    },
  );
  if (!patchResult.ok) return patchResult;

  // An update rewrites an existing page wholesale, so it needs the same
  // conflict guard the librarian's patches get — otherwise a re-intake
  // silently reverts anything written since the last one.
  const staged = await withBaseHash(patchResult.value, ports.vault);

  const saved = await ports.patches.savePatch(staged);
  if (!saved.ok) return saved;

  const policy = ports.approvalMode ?? "human";
  const { writer, vault, search, decisions } = ports;
  if (
    !shouldAutoApprove(saved.value.phase, policy) ||
    writer === undefined ||
    vault === undefined ||
    search === undefined
  ) {
    return saved;
  }

  const committed = await approveAndCommit(
    saved.value.id,
    "policy",
    `auto-approved by approvalMode=${policy}`,
    {
      patches: ports.patches,
      writer,
      vault,
      search,
      ...(decisions !== undefined ? { decisions } : {}),
    },
    { policyRule: `approvalMode=${policy}` },
  );
  if (!committed.ok) return committed;
  // `approveAndCommit` reports a *commit* failure inside an ok Result — only
  // an *approval* failure comes back as err. Checking `!committed.ok` alone
  // would report success for a patch that never reached Git.
  if (committed.value.commit.status === "failed") {
    const { error } = committed.value.commit;
    return err(
      appError(
        error.code,
        `Patch ${saved.value.id} was approved but the commit failed: ` +
          `${error.message}. Retry with \`patch:commit ${saved.value.id}\`.`,
        error.details ?? {},
      ),
    );
  }

  // Report the patch as it now stands (approved, or committed with its sha)
  // rather than the staged snapshot the caller would otherwise see.
  const reread = await ports.patches.getPatch(saved.value.id);
  return reread.ok ? reread : ok(saved.value);
}
