/**
 * ADR-0010's parity matrix, enforced.
 *
 * The matrix used to be prose, and prose drifts — `review-status` grew a state
 * filter and the table said nothing. This derives each transport's real
 * operation set from its source and fails when the table disagrees.
 *
 * Source text rather than imports on purpose: no build step, no container, and
 * the registration forms below are the only way to register with each
 * framework, so a change that evades them is a change that should stop CI.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf-8");

/** All matches of `re` group 1, deduplicated, sorted. */
function extract(source, re) {
  return [...new Set([...source.matchAll(re)].map((m) => m[1]))].sort();
}

const cliSource = read("apps/cli/src/index.ts");
const mcpSource = read("apps/mcp/src/index.ts");
const apiSource = read("apps/api/src/server.ts");
const wsSource = read("apps/ws/src/index.ts");
const tuiSource = read("apps/tui/src/index.tsx");

const actual = {
  // `.command("patch:show <patchId>")` → `patch:show`
  cli: extract(cliSource, /\.command\("([a-z:]+)/g),
  // `name: "alexandria/patch:show"` in the TOOLS array
  mcp: extract(mcpSource, /name: "alexandria\/([a-z:-]+)"/g),
  // `app.get("/patches/:id"` → `GET /patches/:id`
  api: [...apiSource.matchAll(/app\.(get|post)\("([^"]+)"/g)]
    .map((m) => `${m[1].toUpperCase()} ${m[2]}`)
    .sort(),
  // `op: z.literal("search")`
  ws: extract(wsSource, /op: z\.literal\("([a-z]+)"\)/g),
  // The TUI has no registry; it wires use cases directly.
  tui: extract(tuiSource, /\b(searchKnowledge|answerQuestion)\(/g).map((n) =>
    n === "searchKnowledge" ? "search" : "answer",
  ),
};

// A regex that stops matching must fail loudly, not silently report parity.
test("the extractors actually found each transport's operations", () => {
  assert.ok(actual.cli.length >= 15, `cli: ${actual.cli.length}`);
  assert.ok(actual.mcp.length >= 9, `mcp: ${actual.mcp.length}`);
  assert.ok(actual.api.length >= 8, `api: ${actual.api.length}`);
  assert.deepEqual(actual.ws, ["answer", "search"]);
  assert.deepEqual(actual.tui.sort(), ["answer", "search"]);
});

/**
 * One row of ADR-0010's table → how to tell whether a transport has it.
 * Adding a capability means adding a row here *and* in the ADR; the two are
 * checked against each other below.
 */
const ROWS = {
  search: {
    cli: () => actual.cli.includes("search"),
    mcp: () => actual.mcp.includes("search"),
    api: () => actual.api.includes("GET /search"),
    tui: () => actual.tui.includes("search"),
    ws: () => actual.ws.includes("search"),
  },
  answer: {
    cli: () => actual.cli.includes("answer"),
    mcp: () => actual.mcp.includes("answer"),
    api: () => actual.api.includes("POST /answer"),
    tui: () => actual.tui.includes("answer"),
    ws: () => actual.ws.includes("answer"),
  },
  intake: {
    cli: () => actual.cli.includes("intake"),
    mcp: () => actual.mcp.includes("intake"),
    api: () => actual.api.includes("POST /intake"),
  },
  "approve (+ commit)": {
    cli: () => actual.cli.includes("patch:approve"),
    mcp: () => actual.mcp.includes("patch:approve"),
    api: () => actual.api.includes("POST /patches/:id/approve"),
  },
  reject: {
    cli: () => actual.cli.includes("patch:reject"),
    mcp: () => actual.mcp.includes("patch:reject"),
    api: () => actual.api.includes("POST /patches/:id/reject"),
  },
  "list patches (any state)": {
    cli: () => actual.cli.includes("patch:list"),
    mcp: () => actual.mcp.includes("review-status"),
    api: () => actual.api.includes("GET /patches"),
  },
  "show a patch's diff": {
    cli: () => actual.cli.includes("patch:show"),
    mcp: () => actual.mcp.includes("patch:show"),
    api: () => actual.api.includes("GET /patches/:id"),
  },
  "commit an approved patch": {
    cli: () => actual.cli.includes("patch:commit"),
  },
  "archive (delete) a page": {
    cli: () => actual.cli.includes("page:archive"),
  },
  "read audit trail": {
    cli: () =>
      actual.cli.includes("session") &&
      actual.cli.includes("patch:history") &&
      actual.cli.includes("claims"),
    mcp: () => actual.mcp.includes("audit"),
  },
  librarian: {
    cli: () => actual.cli.includes("librarian:run"),
    mcp: () => actual.mcp.includes("librarian"),
    api: () => actual.api.includes("POST /librarian/run"),
  },
  research: {
    cli: () => actual.cli.includes("research:run"),
    mcp: () => actual.mcp.includes("research"),
  },
  "vault init / index rebuild / eval": {
    cli: () =>
      actual.cli.includes("vault:init") &&
      actual.cli.includes("index:rebuild") &&
      actual.cli.includes("eval"),
  },
  sources: {
    cli: () => actual.cli.includes("sources"),
  },
};

const TRANSPORTS = ["cli", "mcp", "api", "tui", "ws"];

/** Parse the ADR's markdown table into {row: {transport: boolean}}. */
function declaredMatrix() {
  const adr = read("docs/adr/0010-transport-layer-isolation.md");
  const rows = {};
  for (const line of adr.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    // | Capability | CLI | MCP | API | TUI | WS |  → 8 cells with the edges
    if (cells.length !== 8 || cells[0] !== "") continue;
    const [, capability, ...flags] = cells;
    if (capability === "Capability" || capability.startsWith("---")) continue;
    if (!flags.slice(0, 5).every((f) => f === "yes" || f === "—")) continue;
    rows[capability] = Object.fromEntries(
      TRANSPORTS.map((t, i) => [t, flags[i] === "yes"]),
    );
  }
  return rows;
}

const declared = declaredMatrix();

test("ADR-0010's table lists every capability the checker knows", () => {
  assert.deepEqual(
    Object.keys(declared).sort(),
    Object.keys(ROWS).sort(),
    "the ADR table and scripts/parity.test.mjs disagree on which rows exist",
  );
});

for (const [capability, predicates] of Object.entries(ROWS)) {
  test(`parity: ${capability}`, () => {
    const row = declared[capability];
    assert.ok(row, `ADR-0010 has no row for "${capability}"`);
    for (const transport of TRANSPORTS) {
      const has = (predicates[transport] ?? (() => false))();
      assert.equal(
        has,
        row[transport],
        `${capability} × ${transport}: ADR says ${row[transport] ? "yes" : "—"}, code says ${has ? "yes" : "—"}`,
      );
    }
  });
}

test("every CLI command, MCP tool, and API route is accounted for", () => {
  // Every registered name must appear literally in this file, so adding one
  // without touching the matrix above fails here rather than passing quietly.
  const self = read("scripts/parity.test.mjs");
  for (const name of actual.cli) {
    assert.ok(
      self.includes(`"${name}"`),
      `CLI command "${name}" is not accounted for in the parity matrix`,
    );
  }
  for (const name of actual.mcp) {
    assert.ok(
      self.includes(`"${name}"`),
      `MCP tool "alexandria/${name}" is not accounted for in the parity matrix`,
    );
  }
  for (const route of actual.api) {
    assert.ok(
      self.includes(`"${route}"`) || route === "GET /health",
      `API route "${route}" is not accounted for in the parity matrix`,
    );
  }
});
