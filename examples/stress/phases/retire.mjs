import { join, relative } from "node:path";
import { COMMAND, QUOTE, SHORT_QUOTE } from "../lib/config.mjs";
import {
  DELETE_PATCH_RE,
  intakeArgs,
  PATCH_ID_RE,
  writeDoc,
} from "../lib/docs.mjs";
import { check, phase } from "../lib/report.mjs";
import { commitCount, trackedFiles, workingTreeStatus } from "../lib/shell.mjs";

async function reviewCreate({ run, docsDir, workdir }) {
  const freshDoc = join(docsDir, "phase7-source.txt");
  writeDoc(
    freshDoc,
    "Reviewing a patch means reading the diff before approving it.\n",
  );
  const output = await run(intakeArgs(relative(workdir, freshDoc)));
  const createId = PATCH_ID_RE.exec(output)?.[1];
  check("staged a fresh patch to review", createId !== undefined);
  if (createId === undefined) return;

  const diff = await run([COMMAND.patchShow, createId]);
  check(
    "patch:show renders additions for a create",
    diff.includes("--- a/") &&
      diff.includes("+++ b/") &&
      /^\+id: pg_/m.test(diff),
    diff.trim().slice(0, QUOTE),
  );
  const full = await run([COMMAND.patchShow, createId, "--content"]);
  check(
    "--content prints the whole proposed page",
    full.trimStart().startsWith("---") && full.includes("vaultPath:"),
    full.trim().slice(0, SHORT_QUOTE),
  );
  await run([COMMAND.patchApprove, createId]);
}

async function commitDeletion({ vault, run }, deleteId, doomed, tracked) {
  const diff = await run([COMMAND.patchShow, deleteId]);
  check(
    "the delete patch shows the page being removed",
    /^-/m.test(diff.split("\n").slice(2).join("\n")),
    diff.trim().slice(0, QUOTE),
  );

  const before = await commitCount(vault);
  await run([COMMAND.patchApprove, deleteId]);

  check(
    "the page is gone from Git",
    (await trackedFiles(vault, "--", doomed)).length === 0,
  );
  check(
    "the removal is its own commit",
    (await commitCount(vault)) === before + 1,
  );
  check(
    "the working tree is clean after the delete",
    (await workingTreeStatus(vault)) === "",
  );
  check(
    "exactly one page was removed",
    (await trackedFiles(vault, "pages")).length === tracked.length - 1,
  );
}

export async function reviewAndRetire(context) {
  const { vault, run } = context;
  phase("Phase 7 — review a diff, then retire a page");
  await reviewCreate(context);

  const tracked = await trackedFiles(vault, "pages");
  const doomed = tracked[0];
  check("vault has committed pages to retire", doomed !== undefined);
  if (doomed === undefined) return;

  const staged = await run([
    "page:archive",
    doomed,
    "--reason",
    "stress demo retirement",
  ]);
  const deleteId = DELETE_PATCH_RE.exec(staged)?.[1];
  check(
    "page:archive staged a delete patch",
    deleteId !== undefined,
    staged.trim().slice(0, QUOTE),
  );
  if (deleteId !== undefined) {
    await commitDeletion(context, deleteId, doomed, tracked);
  }
}
