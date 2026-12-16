/**
 * Fails when a string literal of 4+ characters appears 3 or more times in one
 * package's source. Import paths, type-level literals (including `typeof`
 * comparisons), object keys and tests are not counted.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACES = ["apps", "packages"];
const LOOSE_DIRS = ["scripts", "examples"];
const SOURCE_FILE = /\.(ts|tsx|mjs|cjs|js)$/;
const TEST_FILE = /\.(test|spec)\.[a-z]+$|__tests__/;
const SKIPPED_DIRS = new Set(["node_modules", "dist"]);
const MIN_LENGTH = 4;
const MAX_REPEATS = 2;

function sourceFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return SKIPPED_DIRS.has(entry.name) ? [] : sourceFiles(path);
    }
    return SOURCE_FILE.test(path) && !TEST_FILE.test(path) ? [path] : [];
  });
}

function packageRoots() {
  const workspaces = WORKSPACES.flatMap((group) =>
    readdirSync(join(ROOT, group), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(ROOT, group, entry.name, "src")),
  );
  return [...workspaces, ...LOOSE_DIRS.map((dir) => join(ROOT, dir))];
}

function isModulePath(node) {
  const { parent } = node;
  return (
    ts.isImportDeclaration(parent) ||
    ts.isExportDeclaration(parent) ||
    ts.isExternalModuleReference(parent) ||
    (ts.isCallExpression(parent) &&
      parent.expression.kind === ts.SyntaxKind.ImportKeyword)
  );
}

function isTypeofOperand({ parent }) {
  return (
    ts.isBinaryExpression(parent) &&
    [parent.left, parent.right].some(ts.isTypeOfExpression)
  );
}

function isKey(node) {
  const { parent } = node;
  return (
    (parent.name === node && !ts.isJsxAttribute(parent)) ||
    ts.isComputedPropertyName(parent) ||
    (ts.isElementAccessExpression(parent) && parent.argumentExpression === node)
  );
}

function isCounted(node) {
  return (
    ts.isStringLiteralLike(node) &&
    node.text.length >= MIN_LENGTH &&
    !ts.isLiteralTypeNode(node.parent) &&
    !isModulePath(node) &&
    !isTypeofOperand(node) &&
    !isKey(node)
  );
}

function collect(file, found) {
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const visit = (node) => {
    if (isCounted(node)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart());
      const places = found.get(node.text) ?? [];
      places.push(`${relative(ROOT, file)}:${line + 1}`);
      found.set(node.text, places);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

function repeatedLiterals(root) {
  const found = new Map();
  for (const file of sourceFiles(root)) collect(file, found);
  return [...found].filter(([, places]) => places.length > MAX_REPEATS);
}

const violations = packageRoots().flatMap(repeatedLiterals);

for (const [text, places] of violations) {
  console.error(`${JSON.stringify(text)} appears ${places.length} times:`);
  console.error(`  ${places.join("\n  ")}`);
}

if (violations.length > 0) {
  console.error(`\n${violations.length} repeated string literal(s).`);
  process.exitCode = 1;
}
