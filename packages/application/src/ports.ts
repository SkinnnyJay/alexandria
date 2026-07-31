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
  getHeadSha(): Promise<Result<string>>;
}

export interface KnowledgeWriterPort {
  commitPatch(patch: StagedPatch): Promise<Result<{ commitSha: string }>>;
  initVault(path: string): Promise<Result<void>>;
}

// ── Session ───────────────────────────────────────────────────────────────────

export interface SessionStorePort {
  createSession(
    transport: Session["transport"],
  ): Promise<Result<Session>>;
  getSession(id: SessionId): Promise<Result<Session>>;
  appendEvent(
    sessionId: SessionId,
    event: SessionEventKind,
  ): Promise<Result<SessionEvent>>;
  getEvents(sessionId: SessionId): Promise<Result<SessionEvent[]>>;
  endSession(id: SessionId): Promise<Result<Session>>;
}

// ── Source ────────────────────────────────────────────────────────────────────

export interface SourceStorePort {
  upsertSource(source: Source): Promise<Result<Source>>;
  getSource(id: SourceId): Promise<Result<Source>>;
  findSourceByUri(uri: string): Promise<Result<Source | undefined>>;
  findByContentHash(hash: string): Promise<Result<SourceRevision | undefined>>;
  putRevision(revision: SourceRevision): Promise<Result<void>>;
}

// ── Patch ─────────────────────────────────────────────────────────────────────

export interface PatchStorePort {
  savePatch(patch: KnowledgePatch): Promise<Result<KnowledgePatch>>;
  getPatch(id: PatchId): Promise<Result<KnowledgePatch>>;
  listPatchesByState(
    state: KnowledgeState,
  ): Promise<Result<KnowledgePatch[]>>;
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

export interface CompilerPort {
  extractEvidence(revision: SourceRevision): Promise<Result<Evidence[]>>;
  extractClaims(evidence: Evidence[]): Promise<Result<Claim[]>>;
  generatePatch(
    claims: Claim[],
    existingPage?: KnowledgePage,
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
export interface EmbeddingPort {
  embed(texts: string[]): Promise<Result<number[][]>>;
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
  runExperiment(
    input: ResearchExperimentInput,
  ): Promise<
    Result<{
      run: ResearchRun;
      patch: KnowledgePatch;
    }>
  >;
}
