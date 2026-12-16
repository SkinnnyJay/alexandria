/**
 * Minimal unified diff over lines.
 *
 * `KnowledgePatch.diff` is the only thing a reviewer can look at before
 * approving a patch, so it has to hold something real. This is a plain
 * LCS over lines with fixed context — enough to review a Markdown
 * page, and not worth a dependency.
 *
 * @packageDocumentation
 */

const CONTEXT_LINES = 3;

const MAX_LCS_CELLS = 4_000_000;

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
      ? [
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

/** Marks every changed line and its surrounding context. */
function contextMask(edits: Edit[]): boolean[] {
  const keep = new Array<boolean>(edits.length).fill(false);
  edits.forEach((edit, index) => {
    if (edit.sign === " ") return;
    const from = Math.max(0, index - CONTEXT_LINES);
    const to = Math.min(edits.length - 1, index + CONTEXT_LINES);
    for (let k = from; k <= to; k++) keep[k] = true;
  });
  return keep;
}

/** Line numbers reached so far on each side. */
interface Cursor {
  oldLine: number;
  newLine: number;
}

function advance(cursor: Cursor, edit: Edit): void {
  if (edit.sign !== "+") cursor.oldLine++;
  if (edit.sign !== "-") cursor.newLine++;
}

function renderHunk(hunk: Edit[], start: Cursor): string[] {
  const oldCount = hunk.filter((edit) => edit.sign !== "+").length;
  const newCount = hunk.filter((edit) => edit.sign !== "-").length;
  return [
    `@@ -${oldCount === 0 ? 0 : start.oldLine},${oldCount} ` +
      `+${newCount === 0 ? 0 : start.newLine},${newCount} @@`,
    ...hunk.map((edit) => `${edit.sign}${edit.text}`),
  ];
}

function renderHunks(edits: Edit[]): string[] {
  const keep = contextMask(edits);
  const cursor: Cursor = { oldLine: 1, newLine: 1 };
  const lines: string[] = [];
  let index = 0;
  while (index < edits.length) {
    if (keep[index] !== true) {
      advance(cursor, edits[index] as Edit);
      index++;
      continue;
    }
    const start = { ...cursor };
    const hunk: Edit[] = [];
    while (index < edits.length && keep[index] === true) {
      const edit = edits[index] as Edit;
      hunk.push(edit);
      advance(cursor, edit);
      index++;
    }
    lines.push(...renderHunk(hunk, start));
  }
  return lines;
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
  if (!edits.some((e) => e.sign !== " ")) return "";

  const lines = [`--- a/${path}`, `+++ b/${path}`, ...renderHunks(edits)];
  return `${lines.join("\n")}\n`;
}
