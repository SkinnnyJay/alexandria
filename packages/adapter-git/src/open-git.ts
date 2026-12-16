/**
 * The one place a simple-git client is configured.
 *
 * @packageDocumentation
 */
import { simpleGit } from "simple-git";
import type { SimpleGit } from "simple-git";

// simple-git hides most GIT_* variables from git. These three choose which config files git
// reads, and with them the operator's hooks and safe.directory, so they are passed through.
const OPERATOR_CONFIG_ENV = [
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "GIT_CONFIG_NOSYSTEM",
];

export function openGit(path: string): SimpleGit {
  return simpleGit(path, { allowEnvironment: OPERATOR_CONFIG_ENV });
}
