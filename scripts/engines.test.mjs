import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf-8");

const floor = /^>=(\d+\.\d+)$/.exec(
  JSON.parse(read("package.json")).engines.node,
)?.[1];

const parse = (v) => [...v.split("."), 0, 0].slice(0, 3).map(Number);
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

/** Enough of semver for the `engines.node` ranges found in the lockfile. */
function satisfies(version, range) {
  const v = parse(version);
  return range.split("||").some((alternative) =>
    [...alternative.matchAll(/(\^|>=|<)?\s*(\d+(?:\.(?:\d+|x))*)/g)].every(
      ([, op, raw]) => {
        const bound = parse(raw.replaceAll("x", "0"));
        if (op === ">=") return compare(v, bound) >= 0;
        if (op === "<") return compare(v, bound) < 0;
        return v[0] === bound[0] && compare(v, bound) >= 0;
      },
    ),
  );
}

test("engines.node floor satisfies every locked dependency", () => {
  assert.ok(floor, "engines.node should be a plain >=major.minor floor");
  const ranges = [
    ...read("pnpm-lock.yaml").matchAll(
      /engines: \{node: (?:'([^']*)'|([^,}]*))/g,
    ),
  ].map((m) => m[1] ?? m[2]);
  assert.ok(ranges.length > 0, "found no engines in pnpm-lock.yaml");
  const unmet = [...new Set(ranges)].filter((r) => !satisfies(floor, r));
  assert.deepEqual(unmet, [], `node ${floor} does not satisfy these ranges`);
});

// `engines` fields cannot express this one: better-sqlite3 declares ">=22" but is built against
// a Node-API version, and an older Node segfaults on loading it.
test("engines.node floor provides the Node-API better-sqlite3 needs", () => {
  const require = createRequire(join(ROOT, "packages/adapter-sqlite/x.js"));
  const gyp = readFileSync(
    join(
      dirname(require.resolve("better-sqlite3/package.json")),
      "binding.gyp",
    ),
    "utf-8",
  );
  const napi = /NAPI_VERSION=(\d+)/.exec(gyp)?.[1];
  // First Node 22 release with each Node-API version.
  const needed = { 9: "22.0", 10: "22.14" }[napi];
  assert.ok(needed, `add the first Node 22 release with Node-API ${napi}`);
  assert.ok(
    compare(parse(floor), parse(needed)) >= 0,
    `Node-API ${napi} needs node ${needed}, floor is ${floor}`,
  );
});

test("docs, dependabot and CI name the same Node floor", () => {
  for (const file of [
    "README.md",
    "CONTRIBUTING.md",
    "examples/getting-started/README.md",
    "docs/index.html",
    ".github/dependabot.yml",
  ]) {
    const named = [...read(file).matchAll(/22\.\d+/g)].map((m) => m[0]);
    assert.ok(named.length > 0, `${file} names no Node floor`);
    assert.deepEqual([...new Set(named)], [floor], file);
  }
  assert.ok(
    read(".github/workflows/ci.yml").includes(`node: "${floor}"`),
    `CI does not test on node ${floor}`,
  );
});
