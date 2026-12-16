import { existsSync } from "node:fs";
import { join } from "node:path";
import { CONCURRENCY, COMMAND, DOCS } from "../lib/config.mjs";
import {
  ALL_PATCH_IDS_RE,
  intakeArgs,
  makeDoc,
  padded,
  PATCH_ID_RE,
  writeDoc,
} from "../lib/docs.mjs";
import { check, heading, phase, timed } from "../lib/report.mjs";
import { initVault, pool } from "../lib/shell.mjs";

export async function createVault({ vault }) {
  heading("Phase 0 — vault init");
  await timed("vault:init", () => initVault(vault));
  check("vault is a git repository", existsSync(join(vault, ".git")));
}

export function generateSources({ docsDir }) {
  const paths = [];
  for (let i = 0; i < DOCS; i++) {
    const p = join(docsDir, `doc-${padded(i)}.txt`);
    writeDoc(p, makeDoc(i));
    paths.push(p);
  }
  check(`generated ${DOCS} source documents`, paths.length === DOCS);
  return paths;
}

async function checkStaged({ run }, patchIds) {
  const listed = await run([COMMAND.patchList]);
  const listedIds = new Set(listed.match(ALL_PATCH_IDS_RE) ?? []);
  const intakeIds = new Set(patchIds);
  const missing = [...intakeIds].filter((id) => !listedIds.has(id));
  check(
    `patch:list reports exactly the staged patches (${listedIds.size}/${intakeIds.size})`,
    listedIds.size === intakeIds.size && missing.length === 0,
    missing.length ? `missing ${missing.length}` : `set size mismatch`,
  );
}

export async function ingest(context, paths) {
  const { run } = context;
  phase(`Phase 1 — ${DOCS} intakes at concurrency ${CONCURRENCY}`);
  const outputs = await timed("intake (concurrent)", () =>
    pool(
      paths.map((p) => () => run(intakeArgs(p))),
      CONCURRENCY,
    ),
  );
  const patchIds = outputs
    .map((output) => output.match(PATCH_ID_RE)?.[1])
    .filter(Boolean);
  check(
    `every intake produced a patch (${patchIds.length}/${DOCS})`,
    patchIds.length === DOCS,
    `${DOCS - patchIds.length} lost`,
  );
  check(
    "every patch id is unique",
    new Set(patchIds).size === patchIds.length,
    `${patchIds.length - new Set(patchIds).size} duplicates`,
  );
  await checkStaged(context, patchIds);
  return patchIds;
}
