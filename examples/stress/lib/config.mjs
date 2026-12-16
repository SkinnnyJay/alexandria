import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_DOCS = 40;
const DEFAULT_CONCURRENCY = 8;
const REPO_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
);

export const CLI = join(REPO_ROOT, "apps", "cli", "dist", "index.js");
export const DOCS = Number(process.env.STRESS_DOCS ?? DEFAULT_DOCS);
export const CONCURRENCY = Number(
  process.env.STRESS_CONCURRENCY ?? DEFAULT_CONCURRENCY,
);
export const KEEP = process.env.STRESS_KEEP === "1";

export const ENCODING = "utf-8";
/** How much of a failing command's output a check quotes. */
export const SHORT_QUOTE = 120;
export const QUOTE = 160;
export const LONG_QUOTE = 200;

export const COMMAND = {
  intake: "intake",
  librarian: "librarian:run",
  patchApprove: "patch:approve",
  patchList: "patch:list",
  patchShow: "patch:show",
  search: "search",
};
