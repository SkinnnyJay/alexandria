#!/usr/bin/env node
/**
 * Cuts a release in two steps, because `main` only accepts changes through a pull request.
 *
 *   node scripts/release.mjs <major|minor|patch|X.Y.Z> [--dry-run]
 *     Bumps every tracked manifest at the current version, rolls the Unreleased changelog
 *     section into the new version, and opens a `release/vX.Y.Z` pull request.
 *
 *   node scripts/release.mjs --publish [--dry-run]
 *     Run on an up-to-date `main` after that pull request merged. Tags the release commit and
 *     creates the GitHub release with the changelog section as its notes.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const MAIN_BRANCH = "main";
const REMOTE = "origin";
const ENCODING = "utf8";
const PYPROJECT = "pyproject.toml";
const HEAD = "HEAD";
const CHANGELOG = "CHANGELOG.md";
const UNRELEASED_HEADING = "## [Unreleased]";
const MANIFEST_NAMES = ["package.json", "plugin.json", PYPROJECT];
const ROOT_MANIFESTS = ["package.json", PYPROJECT];
const BUMP_KINDS = ["major", "minor", "patch"];
const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
const DATE_LENGTH = 10;
const UNRELEASED_LINK = /^\[Unreleased\]: (\S+)\/compare\/(v\S+?)\.\.\.HEAD$/m;
const LINK_DEFINITION = /^\[[^\]]+\]: .*$/gm;
const FLAG_DRY_RUN = "--dry-run";
const FLAG_PUBLISH = "--publish";

export function parseSemver(text) {
  const match = SEMVER.exec(text);
  if (!match) {
    throw new Error(`"${text}" is not a plain MAJOR.MINOR.PATCH version`);
  }
  return match.slice(1).map(Number);
}

export function nextVersion(current, request) {
  const [major, minor, patch] = parseSemver(current);
  if (request === "major") return `${major + 1}.0.0`;
  if (request === "minor") return `${major}.${minor + 1}.0`;
  if (request === "patch") return `${major}.${minor}.${patch + 1}`;
  parseSemver(request);
  return request;
}

function versionPattern(manifestName) {
  return manifestName === PYPROJECT
    ? /^version = "([^"]+)"/m
    : /"version":\s*"([^"]+)"/;
}

export function replaceVersion(manifestName, text, current, next) {
  const pattern = versionPattern(manifestName);
  const match = pattern.exec(text);
  if (!match || match[1] !== current) return null;
  return text.replace(pattern, (whole) => whole.replace(current, next));
}

function sectionBounds(changelog, heading) {
  const start = changelog.indexOf(heading);
  if (start === -1) throw new Error(`${CHANGELOG} has no "${heading}" heading`);
  const bodyStart = start + heading.length;
  const nextHeading = changelog.indexOf("\n## ", bodyStart);
  return {
    start,
    bodyStart,
    end: nextHeading === -1 ? changelog.length : nextHeading + 1,
  };
}

export function unreleasedNotes(changelog) {
  const { bodyStart, end } = sectionBounds(changelog, UNRELEASED_HEADING);
  return changelog.slice(bodyStart, end).trim();
}

export function releaseNotes(changelog, version) {
  const { bodyStart, end } = sectionBounds(changelog, `## [${version}]`);
  const afterHeadingLine = changelog.indexOf("\n", bodyStart);
  return changelog
    .slice(afterHeadingLine, end)
    .replace(LINK_DEFINITION, "")
    .trim();
}

export function rollChangelog(changelog, next, date) {
  if (!unreleasedNotes(changelog)) {
    throw new Error(
      `The Unreleased section of ${CHANGELOG} is empty; describe the changes first`,
    );
  }
  const rolled = changelog.replace(
    UNRELEASED_HEADING,
    `${UNRELEASED_HEADING}\n\n## [${next}] - ${date}`,
  );
  return rolled.replace(UNRELEASED_LINK, (_whole, base, previous) =>
    [
      `[Unreleased]: ${base}/compare/v${next}...HEAD`,
      `[${next}]: ${base}/compare/${previous}...v${next}`,
    ].join("\n"),
  );
}

const say = (message) => process.stdout.write(`${message}\n`);

function run(command, args, { dryRun = false, input, mutates = false } = {}) {
  if (dryRun && mutates) {
    say(`[dry-run] ${command} ${args.join(" ")}`);
    return "";
  }
  const result = spawnSync(command, args, { encoding: ENCODING, input });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed:\n${result.stderr || result.stdout}`,
    );
  }
  return result.stdout.trim();
}

const git = (args, options) => run("git", args, options);
const currentBranch = () => git(["rev-parse", "--abbrev-ref", HEAD]);
const revision = (ref) => git(["rev-parse", ref]);

function requireCleanMain() {
  const branch = currentBranch();
  if (branch !== MAIN_BRANCH)
    throw new Error(`Run from ${MAIN_BRANCH}; this is ${branch}`);
  if (git(["status", "--porcelain"]))
    throw new Error("The working tree has uncommitted changes");
  git(["fetch", REMOTE, MAIN_BRANCH]);
  if (revision(HEAD) !== revision(`${REMOTE}/${MAIN_BRANCH}`)) {
    throw new Error(
      `${MAIN_BRANCH} is not at ${REMOTE}/${MAIN_BRANCH}; pull first`,
    );
  }
}

function readVersion() {
  const rootManifest = ROOT_MANIFESTS.find((name) => git(["ls-files", name]));
  if (!rootManifest)
    throw new Error("No root package.json or pyproject.toml found");
  const text = readFileSync(rootManifest, ENCODING);
  return versionPattern(rootManifest).exec(text)[1];
}

function trackedManifests() {
  return git(["ls-files"])
    .split("\n")
    .filter((file) => MANIFEST_NAMES.includes(file.split("/").pop()));
}

function prepare(request, dryRun) {
  requireCleanMain();
  const current = readVersion();
  const next = nextVersion(current, request);
  if (git(["tag", "--list", `v${next}`]))
    throw new Error(`Tag v${next} already exists`);
  const changelog = readFileSync(CHANGELOG, ENCODING);
  const rolled = rollChangelog(
    changelog,
    next,
    new Date().toISOString().slice(0, DATE_LENGTH),
  );
  const notes = unreleasedNotes(changelog);
  const branch = `release/v${next}`;
  const title = `chore(release): v${next}`;

  git(["switch", "-c", branch], { dryRun, mutates: true });
  const touched = [CHANGELOG];
  for (const file of trackedManifests()) {
    const text = readFileSync(file, ENCODING);
    const updated = replaceVersion(file.split("/").pop(), text, current, next);
    if (updated === null) continue;
    touched.push(file);
    say(`${dryRun ? "[dry-run] " : ""}${file}: ${current} -> ${next}`);
    if (!dryRun) writeFileSync(file, updated);
  }
  if (!dryRun) writeFileSync(CHANGELOG, rolled);
  git(["add", ...touched], { dryRun, mutates: true });
  git(["commit", "-m", title], { dryRun, mutates: true });
  git(["push", "-u", REMOTE, branch], { dryRun, mutates: true });
  const url = run(
    "gh",
    [
      "pr",
      "create",
      "--base",
      MAIN_BRANCH,
      "--head",
      branch,
      "--title",
      title,
      "--body",
      notes,
    ],
    { dryRun, mutates: true },
  );
  say(`\nVersion ${current} -> ${next}. ${url}`);
  say(
    `Squash-merge the pull request, then run: node scripts/release.mjs ${FLAG_PUBLISH}`,
  );
}

function publish(dryRun) {
  git(["fetch", REMOTE, MAIN_BRANCH, "--tags"]);
  const branch = currentBranch();
  if (branch !== MAIN_BRANCH)
    throw new Error(`Run from ${MAIN_BRANCH}; this is ${branch}`);
  git(["merge", "--ff-only", `${REMOTE}/${MAIN_BRANCH}`]);
  if (git(["status", "--porcelain"]))
    throw new Error("The working tree has uncommitted changes");
  const version = readVersion();
  const tag = `v${version}`;
  const subject = git(["log", "-1", "--format=%s"]);
  if (!subject.startsWith(`chore(release): ${tag}`)) {
    throw new Error(
      `HEAD is "${subject}", not the merged release commit for ${tag}`,
    );
  }
  if (git(["tag", "--list", tag])) throw new Error(`Tag ${tag} already exists`);
  const notes = releaseNotes(readFileSync(CHANGELOG, ENCODING), version);
  git(["tag", "-a", tag, "-m", tag], { dryRun, mutates: true });
  git(["push", REMOTE, tag], { dryRun, mutates: true });
  run("gh", ["release", "create", tag, "--title", tag, "--notes-file", "-"], {
    dryRun,
    mutates: true,
    input: notes,
  });
  say(`Published ${tag}.`);
}

function main(argv) {
  const dryRun = argv.includes(FLAG_DRY_RUN);
  const positional = argv.filter((arg) => !arg.startsWith("--"));
  if (argv.includes(FLAG_PUBLISH)) return publish(dryRun);
  const [request] = positional;
  if (!request) {
    throw new Error(
      `Usage: release.mjs <${BUMP_KINDS.join("|")}|X.Y.Z> [${FLAG_DRY_RUN}] | ${FLAG_PUBLISH} [${FLAG_DRY_RUN}]`,
    );
  }
  return prepare(request, dryRun);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
