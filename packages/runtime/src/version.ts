/**
 * The running Alexandria version, read from this package's manifest.
 *
 * Plugins can declare `minAlexandriaVersion`; without a host version to compare
 * against, that field is decoration. Reading it here rather than hard-coding a
 * literal keeps the two from drifting on release.
 *
 * @packageDocumentation
 */
import { createRequire } from "node:module";

const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};

export const ALEXANDRIA_VERSION: string = version;
