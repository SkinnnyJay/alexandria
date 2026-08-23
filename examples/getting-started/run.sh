#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cli="$repo_root/apps/cli/dist/index.js"
source_file="$repo_root/examples/getting-started/source.txt"
demo_dir="$(mktemp -d "${TMPDIR:-/tmp}/alexandria-example.XXXXXX")"
vault_dir="$demo_dir/vault"

cleanup() {
  rm -rf "$demo_dir"
}
trap cleanup EXIT

node "$cli" --log-level warn vault:init "$vault_dir" >/dev/null 2>&1

intake_output="$(node "$cli" --vault "$vault_dir" --log-level warn intake "$source_file" 2>&1)"
patch_id="$(printf '%s\n' "$intake_output" | sed -n 's/.*Patch created: \(kp_[[:alnum:]]*\).*/\1/p')"
if [[ -z "$patch_id" ]]; then
  printf 'Could not determine the staged patch id.\n%s\n' "$intake_output" >&2
  exit 1
fi

node "$cli" --vault "$vault_dir" --log-level warn patch:approve "$patch_id" >/dev/null 2>&1
search_output="$(node "$cli" --vault "$vault_dir" --log-level warn search "Git-backed knowledge" 2>&1)"

if ! grep -qi "git-backed" <<<"$search_output"; then
  printf 'Expected committed content to be searchable.\n%s\n' "$search_output" >&2
  exit 1
fi

printf 'Getting-started example passed: intake -> approve/commit -> search.\n'
