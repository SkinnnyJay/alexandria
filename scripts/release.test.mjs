import assert from "node:assert/strict";
import { test } from "node:test";
import {
  nextVersion,
  releaseNotes,
  replaceVersion,
  rollChangelog,
  unreleasedNotes,
} from "./release.mjs";

const CHANGELOG = `# Changelog

## [Unreleased]

### Fixed

- A fix.

## [1.2.3] - 2026-01-01

### Added

- The first thing.

[Unreleased]: https://example.test/r/compare/v1.2.3...HEAD
[1.2.3]: https://example.test/r/releases/tag/v1.2.3
`;

test("nextVersion bumps each part and resets the lower ones", () => {
  assert.equal(nextVersion("1.2.3", "patch"), "1.2.4");
  assert.equal(nextVersion("1.2.3", "minor"), "1.3.0");
  assert.equal(nextVersion("1.2.3", "major"), "2.0.0");
  assert.equal(nextVersion("1.2.3", "2.0.1"), "2.0.1");
});

test("nextVersion rejects anything that is not MAJOR.MINOR.PATCH", () => {
  assert.throws(() => nextVersion("1.2.3", "1.2"), /not a plain/);
  assert.throws(() => nextVersion("1.2.3", "v1.2.4"), /not a plain/);
});

test("replaceVersion rewrites only a manifest at the current version", () => {
  assert.equal(
    replaceVersion(
      "package.json",
      '{\n  "version": "1.2.3"\n}',
      "1.2.3",
      "1.3.0",
    ),
    '{\n  "version": "1.3.0"\n}',
  );
  assert.equal(
    replaceVersion(
      "pyproject.toml",
      'name = "x"\nversion = "1.2.3"\n',
      "1.2.3",
      "1.3.0",
    ),
    'name = "x"\nversion = "1.3.0"\n',
  );
  assert.equal(
    replaceVersion("package.json", '{"version": "0.0.1"}', "1.2.3", "1.3.0"),
    null,
  );
});

test("rollChangelog moves Unreleased notes under the new version", () => {
  const rolled = rollChangelog(CHANGELOG, "1.2.4", "2026-02-02");
  assert.match(
    rolled,
    /## \[Unreleased\]\n\n## \[1\.2\.4\] - 2026-02-02\n\n### Fixed/,
  );
  assert.equal(unreleasedNotes(rolled), "");
  assert.equal(releaseNotes(rolled, "1.2.4"), "### Fixed\n\n- A fix.");
});

test("rollChangelog repoints the compare links at the new version", () => {
  const rolled = rollChangelog(CHANGELOG, "1.2.4", "2026-02-02");
  assert.match(
    rolled,
    /^\[Unreleased\]: https:\/\/example\.test\/r\/compare\/v1\.2\.4\.\.\.HEAD$/m,
  );
  assert.match(
    rolled,
    /^\[1\.2\.4\]: https:\/\/example\.test\/r\/compare\/v1\.2\.3\.\.\.v1\.2\.4$/m,
  );
  assert.equal(
    releaseNotes(rolled, "1.2.3"),
    "### Added\n\n- The first thing.",
  );
});

test("rollChangelog refuses an empty Unreleased section", () => {
  const empty = CHANGELOG.replace("### Fixed\n\n- A fix.\n\n", "");
  assert.throws(() => rollChangelog(empty, "1.2.4", "2026-02-02"), /empty/);
});
