/**
 * Minimal unified diff over lines.
 *
 * `KnowledgePatch.diff` is the only thing a reviewer can look at before
 * approving a patch, so it has to hold something real. This is a plain
 * Myers-style LCS over lines with fixed context — enough to review a Markdown
 * page, and not worth a dependency.
 *
 * @packageDocumentation
 */

/** Lines of unchanged context kept either side of a change. */
const CONTEXT_LINES = 3;

/**
 * Ceiling on the LCS table, in cells.
 *
 * The table is O(n·m) — a 12 000-line page diffed against itself costs ~5.8s
 * and ~1GB. Common prefix/suffix trimming keeps the realistic cases (a few
 * edited lines in a large page) far below this, so the cap only catches pages
 * that genuinely differ throughout, where a line-accurate diff is not much use
 * to a reviewer anyway. 4M cells is ~32MB and a few hundred milliseconds.
 */
const MAX_LCS_CELLS = 4_000_000;

/**
 * Length table for the longest common subsequence of `a` and `b`.
 * `lcs[i][j]` is the LCS length of `a[i..]` and `b[j..]`.
 */
function lcsTable(a: string[], b: string[]): number[][] {
  const table: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array<number>(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const row = table[i];
      const next = table[i + 1];
      if (row === undefined || next === undefined) continue;
      row[j] =
        a[i] === b[j]
          ? (next[j + 1] ?? 0) + 1
          : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  return table;
}

type Edit = { sign: " " | "-" | "+"; text: string };

function editScript(a: string[], b: string[]): Edit[] {
  const table = lcsTable(a, b);
  const edits: Edit[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a[i] as string;
    const right = b[j] as string;
    if (left === right) {
      edits.push({ sign: " ", text: left });
      i++;
      j++;
      continue;
    }
    const dropA = table[i + 1]?.[j] ?? 0;
    const dropB = table[i]?.[j + 1] ?? 0;
    if (dropA >= dropB) {
      edits.push({ sign: "-", text: left });
      i++;
    } else {
      edits.push({ sign: "+", text: right });
      j++;
    }
  }
  for (; i < a.length; i++) edits.push({ sign: "-", text: a[i] as string });
  for (; j < b.length; j++) edits.push({ sign: "+", text: b[j] as string });
  return edits;
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  return text.replace(/\n$/, "").split("\n");
}

/**
 * Edits for `a` → `b`, with identical head and tail lines matched off first.
 *
 * The expensive part is quadratic in the length of the region that actually
 * differs, so trimming the shared prefix and suffix turns "two lines appended
 * to a 20 000-line page" from a 1GB allocation into a handful of comparisons.
 */
function diffLines(a: string[], b: string[]): Edit[] {
  let prefix = 0;
  const shortest = Math.min(a.length, b.length);
  while (prefix < shortest && a[prefix] === b[prefix]) prefix++;

  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const coreA = a.slice(prefix, a.length - suffix);
  const coreB = b.slice(prefix, b.length - suffix);

  const core: Edit[] =
    coreA.length * coreB.length > MAX_LCS_CELLS
      ? // Too big to align line by line; report it as a wholesale replacement
        // rather than spending gigabytes to say the same thing more precisely.
        [
          ...coreA.map((text): Edit => ({ sign: "-", text })),
          ...coreB.map((text): Edit => ({ sign: "+", text })),
        ]
      : editScript(coreA, coreB);

  return [
    ...a.slice(0, prefix).map((text): Edit => ({ sign: " ", text })),
    ...core,
    ...a.slice(a.length - suffix).map((text): Edit => ({ sign: " ", text })),
  ];
}

/**
 * A unified diff of `before` → `after`, labelled with `path`.
 *
 * Returns `""` when the two are identical, so an unchanged patch carries an
 * empty diff rather than a header with no hunks.
 */
export function unifiedDiff(
  before: string,
  after: string,
  path: string,
): string {
  if (before === after) return "";

  const a = splitLines(before);
  const b = splitLines(after);
  const edits = diffLines(a, b);
  // Differ only by a trailing newline: nothing a reviewer needs to see.
  if (!edits.some((e) => e.sign !== " ")) return "";

  // Keep only the lines within CONTEXT_LINES of a change.
  const keep = new Array<boolean>(edits.length).fill(false);
  edits.forEach((edit, index) => {
    if (edit.sign === " ") return;
    const from = Math.max(0, index - CONTEXT_LINES);
    const to = Math.min(edits.length - 1, index + CONTEXT_LINES);
    for (let k = from; k <= to; k++) keep[k] = true;
  });

  const lines: string[] = [`--- a/${path}`, `+++ b/${path}`];
  let oldLine = 1;
  let newLine = 1;
  let index = 0;
  while (index < edits.length) {
    if (keep[index] !== true) {
      const edit = edits[index] as Edit;
      if (edit.sign !== "+") oldLine++;
      if (edit.sign !== "-") newLine++;
      index++;
      continue;
    }

    const hunk: Edit[] = [];
    const oldStart = oldLine;
    const newStart = newLine;
    let oldCount = 0;
    let newCount = 0;
    while (index < edits.length && keep[index] === true) {
      const edit = edits[index] as Edit;
      hunk.push(edit);
      if (edit.sign !== "+") {
        oldLine++;
        oldCount++;
      }
      if (edit.sign !== "-") {
        newLine++;
        newCount++;
      }
      index++;
    }
    lines.push(
      `@@ -${oldCount === 0 ? 0 : oldStart},${oldCount} ` +
        `+${newCount === 0 ? 0 : newStart},${newCount} @@`,
    );
    for (const edit of hunk) lines.push(`${edit.sign}${edit.text}`);
  }

  return `${lines.join("\n")}\n`;
}
