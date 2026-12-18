import {
  DEFAULT_LIBRARIAN_MAX_CANDIDATES,
  DEFAULT_SEARCH_TOP_K,
  KnowledgeState,
  PageKind,
  TrustLevel,
} from "@alexandria/contracts";
import {
  booleanProperty,
  enumProperty,
  numberProperty,
  objectSchema,
  stringArrayProperty,
  stringProperty,
} from "./json-schema.js";

const PATCH_ID_REQUIRED = ["patchId"] as const;

export const TOOLS = [
  {
    name: "alexandria/search",
    description:
      "Search the knowledge vault using hybrid BM25 retrieval. " +
      "Set assembleContext=true to get a formatted context block with citations for LLM injection.",
    inputSchema: objectSchema(
      {
        query: stringProperty("Natural language search query"),
        topK: numberProperty(`Max results (default ${DEFAULT_SEARCH_TOP_K})`),
        tags: stringArrayProperty("Filter by tags (AND)"),
        kinds: stringArrayProperty(
          `Filter by page kind: ${PageKind.options.join(", ")}`,
        ),
        assembleContext: booleanProperty(
          "Return assembled context block with citations",
        ),
      },
      ["query"],
    ),
  },
  {
    name: "alexandria/intake",
    description:
      "Acquire a URL or file path as a knowledge source. " +
      "Fetches content, extracts claims, and stages a KnowledgePatch for review.",
    inputSchema: objectSchema(
      {
        uri: stringProperty("URL or file path to acquire"),
        trust: enumProperty(TrustLevel.options),
        title: stringProperty("Optional title override"),
      },
      ["uri"],
    ),
  },
  {
    name: "alexandria/librarian",
    description:
      "Run the Librarian maintenance pass to detect stale, stub, untagged, or duplicate pages.",
    inputSchema: objectSchema({
      dryRun: booleanProperty("Report candidates without applying patches"),
      maxCandidates: numberProperty(
        `Limit candidates (default ${DEFAULT_LIBRARIAN_MAX_CANDIDATES})`,
      ),
    }),
  },
  {
    name: "alexandria/patch:approve",
    description:
      "Approve a staged patch as an agent; optionally auto-commit. Refused when approvalMode is human.",
    inputSchema: objectSchema(
      {
        patchId: stringProperty(),
        reason: stringProperty(),
        autoCommit: booleanProperty(),
      },
      PATCH_ID_REQUIRED,
    ),
  },
  {
    name: "alexandria/patch:reject",
    description: "Reject a staged patch.",
    inputSchema: objectSchema(
      {
        patchId: stringProperty(),
        reason: stringProperty(),
      },
      PATCH_ID_REQUIRED,
    ),
  },
  {
    name: "alexandria/answer",
    description: "Answer a question from vault context with citations.",
    inputSchema: objectSchema(
      {
        question: stringProperty(),
        topK: numberProperty(),
      },
      ["question"],
    ),
  },
  {
    name: "alexandria/patch:show",
    description:
      "Show a staged patch's unified diff before approving it. " +
      "Set includeContent to also return the full proposed file.",
    inputSchema: objectSchema(
      {
        patchId: stringProperty("Patch to read (kp_ prefixed ULID)"),
        includeContent: booleanProperty(
          "Include the full proposed file content",
        ),
      },
      PATCH_ID_REQUIRED,
    ),
  },
  {
    name: "alexandria/review-status",
    description:
      "List patches in a lifecycle state. Defaults to staged — the review queue.",
    inputSchema: objectSchema({
      state: stringProperty(`One of: ${KnowledgeState.options.join(", ")}`),
    }),
  },
  {
    name: "alexandria/audit",
    description:
      "Read the audit trail. Pass sessionId for a session and its event log, " +
      "or patchId for the decisions recorded against a patch. Exactly one is required.",
    inputSchema: objectSchema({
      sessionId: stringProperty("Session to read (ses_ prefixed ULID)"),
      patchId: stringProperty(
        "Patch whose decisions to read (kp_ prefixed ULID)",
      ),
    }),
  },
  {
    name: "alexandria/research",
    description:
      "Run a Docker research experiment (requires research/public policy).",
    inputSchema: objectSchema(
      {
        image: stringProperty(),
        name: stringProperty(),
        description: stringProperty(),
        env: stringArrayProperty("Environment variables as KEY=VALUE"),
        volumes: stringArrayProperty("Bind mounts as HOST:CONTAINER"),
        timeoutMs: numberProperty(
          "Kill the container after this many milliseconds",
        ),
      },
      ["image", "name"],
    ),
  },
];
