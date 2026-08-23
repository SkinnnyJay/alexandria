/**
 * ADR-0003's ring table, checked against the boundaries CI actually enforces.
 *
 * The ADR listed `packages/session` (which does not exist), put `workflow` in
 * Ring 2 and `vault`/`config`/`observability` in Ring 1 — the opposite of what
 * `.dependency-cruiser.mjs` enforces — and omitted `policy` entirely. A
 * contributor following the ADR would write a legal-looking import and fail
 * `check-deps`. This keeps the prose and the gate in step.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf-8");

const adr = read(
  "docs/adr/0003-hexagonal-architecture-with-ring-enforcement.md",
);
const cruiser = read(".dependency-cruiser.mjs");

/** Package names in backticks on the ADR's `- Ring N:` bullet (may wrap). */
function adrRing(n) {
  const start = adr.indexOf(`- Ring ${n}:`);
  assert.notEqual(start, -1, `ADR-0003 has no "Ring ${n}" bullet`);
  const end = adr.indexOf("\n- ", start + 1);
  const bullet = adr.slice(start, end === -1 ? undefined : end);
  return new Set([...bullet.matchAll(/`([a-z0-9-]+)`/g)].map((m) => m[1]));
}

/** Package names in the `from.path` of a named dependency-cruiser rule. */
function cruiserFrom(ruleName) {
  const at = cruiser.indexOf(`name: "${ruleName}"`);
  assert.notEqual(at, -1, `no dependency-cruiser rule named ${ruleName}`);
  const from = cruiser.indexOf("from: {", at);
  const path = /path: "([^"]+)"/.exec(cruiser.slice(from, from + 400));
  assert.ok(path, `rule ${ruleName} has no from.path`);
  // Innermost parenthesised alternation: ring 0's path nests one extra group.
  const alternation = [...path[1].matchAll(/\(([^()]+)\)/g)].pop()?.[1] ?? "";
  return new Set(
    alternation
      .split("|")
      .map((s) => s.replace(/^packages\//, ""))
      .filter(Boolean),
  );
}

test("every package the ADR names actually exists", () => {
  for (const ring of [0, 1, 2, 3]) {
    for (const name of adrRing(ring)) {
      if (name.endsWith("-")) continue; // `adapter-` style prefixes
      assert.ok(
        existsSync(join(ROOT, "packages", name)),
        `ADR-0003 Ring ${ring} names "${name}", which is not a package`,
      );
    }
  }
});

test("Ring 1 matches the ring-1-no-ring-2-plus rule", () => {
  assert.deepEqual(
    [...adrRing(1)].sort(),
    [...cruiserFrom("ring-1-no-ring-2-plus")].sort(),
  );
});

test("Ring 2 matches the ring-2-no-adapters-or-apps rule", () => {
  assert.deepEqual(
    [...adrRing(2)].sort(),
    [...cruiserFrom("ring-2-no-adapters-or-apps")].sort(),
  );
});

test("Ring 0 matches the ring-0-no-upstream rule", () => {
  assert.deepEqual(
    [...adrRing(0)].sort(),
    [...cruiserFrom("ring-0-no-upstream")].sort(),
  );
});

test("every workspace package is placed in exactly one ring", () => {
  const declared = new Map();
  for (const ring of [0, 1, 2, 3]) {
    for (const name of adrRing(ring)) {
      assert.ok(
        !declared.has(name),
        `"${name}" is in both Ring ${declared.get(name)} and Ring ${ring}`,
      );
      declared.set(name, ring);
    }
  }

  const packages = readdirSync(join(ROOT, "packages"), {
    withFileTypes: true,
  })
    .filter((e) => e.isDirectory())
    .map((e) => e.name);

  const missing = packages.filter(
    (name) =>
      !declared.has(name) &&
      ![...declared.keys()].some((d) => d.endsWith("-") && name.startsWith(d)),
  );
  assert.deepEqual(missing, [], `packages missing from ADR-0003: ${missing}`);
});
