import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMAND, ENCODING, QUOTE } from "../lib/config.mjs";
import { ANY_PATCH_ID_RE, writeDoc } from "../lib/docs.mjs";
import { check, phase } from "../lib/report.mjs";
import { commitAs, workingTreeStatus } from "../lib/shell.mjs";

const CONTENDED = "concepts/contended.md";
const ORIGINAL_BODY = "Short body that the librarian will want to expand.";

async function seedPage(vault) {
  mkdirSync(join(vault, "concepts"), { recursive: true });
  writeDoc(
    join(vault, CONTENDED),
    [
      "---",
      "id: pg_01JQZX9K7Y8M4N2P5R6T7V8W9X",
      "kind: concept",
      "status: published",
      "title: Contended",
      "tags: []",
      "sourceIds: []",
      "claimIds: []",
      "createdAt: 2026-01-01T00:00:00.000Z",
      "updatedAt: 2026-01-01T00:00:00.000Z",
      `vaultPath: ${CONTENDED}`,
      "schemaVersion: 1",
      "---",
      ORIGINAL_BODY,
    ].join("\n"),
  );
  await commitAs(vault, "stress", "seed contended page", CONTENDED);
}

async function stagedIds(run) {
  return (await run([COMMAND.patchList]))
    .split("\n")
    .flatMap((line) => ANY_PATCH_ID_RE.exec(line)?.[1] ?? []);
}

const readPage = (vault) => readFileSync(join(vault, CONTENDED), ENCODING);

/** Edit the page behind the staged patch's back, then try to apply it. */
async function refuseStale({ vault, run }, staleId) {
  writeDoc(
    join(vault, CONTENDED),
    readPage(vault).replace(
      ORIGINAL_BODY,
      "Someone else rewrote this body while the patch sat in review.",
    ),
  );
  await commitAs(vault, "other", "a concurrent edit", CONTENDED);
  const afterOther = readPage(vault);

  const refused = await run([COMMAND.patchApprove, staleId], {
    allowFailure: true,
  });
  check(
    "the stale patch is refused rather than applied",
    /changed after patch/.test(refused),
    refused.trim().slice(0, QUOTE),
  );
  check("the concurrent edit is still on disk", readPage(vault) === afterOther);
  check(
    "the refusal left the working tree clean",
    (await workingTreeStatus(vault)) === "",
  );
}

export async function stalePatch(context) {
  const { vault, run } = context;
  phase("Phase 8 — a stale patch must not revert a fresh one");
  await seedPage(vault);
  await run([COMMAND.librarian]);
  const staged = await stagedIds(run);
  check("librarian staged a patch for the page", staged.length >= 1);
  if (staged.length === 0) return;

  await refuseStale(context, staged[0]);

  await run([COMMAND.librarian]);
  const fresh = (await stagedIds(run)).filter((id) => !staged.includes(id));
  check("a re-staged patch is available", fresh.length > 0);
  if (fresh.length > 0) {
    check(
      "and it commits cleanly",
      /Patch committed/.test(await run([COMMAND.patchApprove, fresh[0]])),
    );
  }
}
