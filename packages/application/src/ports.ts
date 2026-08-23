/**
 * Application port interfaces — the hexagonal architecture boundary.
 * Adapters (Git, SQLite, etc.) implement these; use cases depend on them.
 *
 * @packageDocumentation
 */
import type { Result } from "@alexandria/errors";
import type {
  VaultPath,
  PatchId,
  PageId,
  SessionId,
  KnowledgeState,
  PageKind,
  SourceId,
  DecisionId,
  ClaimId,
  WorkflowRunId,
} from "@alexandria/domain";
import type {
  KnowledgePage,
  StagedPatch,
  KnowledgePatch,
  Session,
  SessionEvent,
  SessionEventKind,
  Source,
  SourceRevision,
  SourceDescriptor,
  Evidence,
  Claim,
  WorkflowRun,
  RetrievalQuery,
  RetrievalResult,
  AssembledContext,
  ModelRequest,
  ModelResponse,
  ResearchRun,
  Decision,
  VaultClaim,
} from "@alexandria/contracts";

// ── Vault ─────────────────────────────────────────────────────────────────────

export interface KnowledgeVaultPort {
  getPage(path: VaultPath): Promise<Result<KnowledgePage>>;
  listPages(filter?: {
    kind?: PageKind;
    tags?: string[];
  }): Promise<Result<KnowledgePage[]>>;
  pageExists(path: VaultPath): Promise<boolean>;
  /**
   * The bytes currently at `path`, or undefined when nothing is there.
   *
   * `getPage` returns a parsed page; re-serializing that is not the file. A
   * review diff has to be against what is actually on disk, or every
   * normalization the writer applies is invisible to the reviewer.
   */
  getRawPage(path: VaultPath): Promise<Result<string | undefined>>;
  getHeadSha(): Promise<Result<string>>;
}

export interface KnowledgeWriterPort {
  commitPatch(patch: StagedPatch): Promise<Result<{ commitSha: string }>>;
  initVault(path: string): Promise<Result<void>>;
}

// ── Session ───────────────────────────────────────────────────────────────────

export interface SessionStorePort {
  createSession(transport: Session["transport"]): Promise<Result<Session>>;
  getSession(id: SessionId): Promise<Result<Session>>;
  appendEvent(
    sessionId: SessionId,
    event: SessionEventKind,
  ): Promise<Result<SessionEvent>>;
  getEvents(sessionId: SessionId): Promise<Result<SessionEvent[]>>;
  /** Add one tool call's LLM spend to the session totals. */
  recordUsage(
    id: SessionId,
    usage: { tokens: number; costUsd: number },
  ): Promise<Result<void>>;
  endSession(id: SessionId): Promise<Result<Session>>;
}

// ── Source ────────────────────────────────────────────────────────────────────

export interface SourceStorePort {
  upsertSource(source: Source): Promise<Result<Source>>;
  getSource(id: SourceId): Promise<Result<Source>>;
  findSourceByUri(uri: string): Promise<Result<Source | undefined>>;
  /** Every source ever ingested, newest first. */
  listSources(limit?: number): Promise<Result<Source[]>>;
  findByContentHash(hash: string): Promise<Result<SourceRevision | undefined>>;
  putRevision(revision: SourceRevision): Promise<Result<void>>;
}

// ── Patch ─────────────────────────────────────────────────────────────────────

export interface PatchStorePort {
  savePatch(patch: KnowledgePatch): Promise<Result<KnowledgePatch>>;
  getPatch(id: PatchId): Promise<Result<KnowledgePatch>>;
  listPatchesByState(state: KnowledgeState): Promise<Result<KnowledgePatch[]>>;
  updatePatchState(
    id: PatchId,
    state: KnowledgeState,
    update?: Partial<KnowledgePatch>,
  ): Promise<Result<KnowledgePatch>>;
}

// ── Intake ────────────────────────────────────────────────────────────────────

export interface IntakePort {
  acquire(
    descriptor: SourceDescriptor,
  ): Promise<Result<{ source: Source; revision: SourceRevision }>>;
}

// ── Compiler ──────────────────────────────────────────────────────────────────

/**
 * Page facts the compiler cannot derive from claims alone.
 *
 * These have to reach the compiler rather than be patched onto the returned
 * record, because the compiler serializes the page's frontmatter — anything
 * applied afterwards would be missing from the bytes that get committed.
 */
export interface PatchHints {
  /** Human-readable page title; falls back to a generated one when absent. */
  title?: string;
  /** Sources this page is synthesized from, written into `sourceIds`. */
  sourceIds?: SourceId[];
  /**
   * The ingested text this page is compiled from.
   *
   * Claims carry only one sentence per chunk, so a page built from claims
   * alone drops most of the document — it commits cleanly and then cannot be
   * found by search. The page body is the knowledge artifact; this is what
   * goes in it.
   */
  sourceText?: string;
}

export interface CompilerPort {
  extractEvidence(revision: SourceRevision): Promise<Result<Evidence[]>>;
  extractClaims(evidence: Evidence[]): Promise<Result<Claim[]>>;
  generatePatch(
    claims: Claim[],
    existingPage?: KnowledgePage,
    hints?: PatchHints,
  ): Promise<Result<KnowledgePatch>>;
}

// ── Search ────────────────────────────────────────────────────────────────────

export interface SearchPort {
  search(query: RetrievalQuery): Promise<Result<RetrievalResult>>;
  searchAndAssemble(
    query: RetrievalQuery,
    maxContextTokens?: number,
  ): Promise<Result<AssembledContext>>;
  indexPage(page: KnowledgePage): Promise<Result<void>>;
  removeFromIndex(pageId: PageId): Promise<Result<void>>;
  rebuildIndex(): Promise<Result<{ indexed: number }>>;
}

/** Deterministic or API-backed text embeddings for hybrid vector search. */
/**
 * A batch of vectors plus what the provider charged for them.
 *
 * `tokens` is absent for local providers (hash embedding costs nothing), and
 * present for metered ones — without it, embedding spend is invisible to both
 * the session ledger and the budget cap.
 */
export interface EmbeddingBatch {
  vectors: number[][];
  tokens?: number;
}

export interface EmbeddingPort {
  embed(texts: string[]): Promise<Result<EmbeddingBatch>>;
  readonly dimensions: number;
  /** Stable id for index meta / mismatch detection (e.g. hash-embedding, text-embedding-3-small). */
  readonly model: string;
  /** Embedding algorithm family (e.g. hash-fnv1a, openai). */
  readonly algorithm: string;
}

// ── Decisions / Claims ────────────────────────────────────────────────────────

export interface DecisionStorePort {
  save(decision: Decision): Promise<Result<Decision>>;
  get(id: DecisionId): Promise<Result<Decision>>;
  listByPatch(patchId: PatchId): Promise<Result<Decision[]>>;
}

export interface ClaimStorePort {
  upsert(claim: VaultClaim): Promise<Result<VaultClaim>>;
  /**
   * Write many claims as one unit.
   *
   * Separate from `upsert` because the difference is not stylistic: a page
   * yields around twenty claims and the librarian rewrites every page's
   * claims on each pass, so a vault of eight thousand pages replays roughly
   * a hundred and seventy thousand of these. One statement per row inside one
   * transaction measured 5x faster than a fresh statement and a fresh
   * transaction per row.
   */
  upsertMany(claims: VaultClaim[]): Promise<Result<{ upserted: number }>>;
  get(id: ClaimId): Promise<Result<VaultClaim>>;
  listByPage(pageId: PageId): Promise<Result<VaultClaim[]>>;
  listAll(): Promise<Result<VaultClaim[]>>;
  deleteByPage(pageId: PageId): Promise<Result<void>>;
}

// ── Librarian ─────────────────────────────────────────────────────────────────

export interface LibrarianPort {
  runPass(
    pages: KnowledgePage[],
    options?: {
      maxCandidates?: number;
      dryRun?: boolean;
      /** Plugin-supplied maintenance workflows (B1b) */
      extraWorkflows?: Array<{
        name: string;
        handles: string[];
        run: (candidate: unknown) => Promise<Result<unknown>>;
      }>;
    },
  ): Promise<
    Result<{
      candidatesFound: number;
      patchesGenerated: number;
      patches: KnowledgePatch[];
      skipped: number;
    }>
  >;
}

// ── Workflow runs ─────────────────────────────────────────────────────────────

/**
 * The per-run LLM ledger (ADR-0011). `KnowledgePatch.workflowRunId` points
 * here, so a reviewer can ask what a patch cost to generate and how many
 * attempts it took.
 */
export interface WorkflowRunStorePort {
  save(run: WorkflowRun): Promise<Result<WorkflowRun>>;
  get(id: WorkflowRunId): Promise<Result<WorkflowRun>>;
}

// ── LLM ──────────────────────────────────────────────────────────────────────

export interface LlmPort {
  complete(request: ModelRequest): Promise<Result<ModelResponse>>;
}

// ── Research ──────────────────────────────────────────────────────────────────

export interface ResearchExperimentInput {
  name: string;
  description: string;
  image: string;
  config?: Record<string, unknown>;
  env?: string[];
  volumes?: string[];
  timeoutMs?: number;
}

export interface ResearchPort {
  runExperiment(input: ResearchExperimentInput): Promise<
    Result<{
      run: ResearchRun;
      patch: KnowledgePatch;
    }>
  >;
}
