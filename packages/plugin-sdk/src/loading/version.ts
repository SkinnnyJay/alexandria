type VersionParts = [major: number, minor: number, patch: number];

function versionParts(version: string): VersionParts {
  const core = version.trim().replace(/^v/, "").split(/[-+]/)[0] ?? "";
  const [major, minor, patch] = core.split(".");
  return [Number(major) || 0, Number(minor) || 0, Number(patch) || 0];
}

/** True when `version` is at least `minimum`. */
export function satisfiesMinVersion(version: string, minimum: string): boolean {
  const a = versionParts(version);
  const b = versionParts(minimum);
  for (let i = 0; i < a.length; i++) {
    const left = a[i] ?? 0;
    const right = b[i] ?? 0;
    if (left !== right) return left > right;
  }
  return true;
}
