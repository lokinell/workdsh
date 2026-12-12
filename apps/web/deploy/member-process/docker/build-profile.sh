#!/usr/bin/env bash
# Prepares the read-only profile mounted into the member runtime.
#
#   ./docker/build-profile.sh ./profile                 # build the preview base
#   ./docker/build-profile.sh ./profile /path/to/profile # use an enterprise-built profile
#
# The enterprise identity and collaboration layers belong to the Enterprise
# Connection release. Pass that finished profile directory as the second
# argument; this script never edits it.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
web_root="$(cd "$here/../../.." && pwd)"
target="${1:?usage: build-profile.sh <target-dir> [source-profile]}"
source_profile="${2:-}"

if [[ -n "$source_profile" ]]; then
  [[ -f "$source_profile/package.json" ]] || { echo "Not a DSH profile: $source_profile" >&2; exit 1; }
  rm -rf "$target"
  mkdir -p "$target"
  cp -R "$source_profile/." "$target/"
else
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT
  ( cd "$web_root" && corepack pnpm build )
  ( cd "$web_root" && WORKDSH_PREVIEW_HOME="$tmp" corepack pnpm preview:install )
  [[ -f "$tmp/profiles/preview/package.json" ]] || { echo "Preview install produced no profile" >&2; exit 1; }
  rm -rf "$target"
  mkdir -p "$target"
  cp -R "$tmp/profiles/preview/." "$target/"
fi

chmod -R a-w "$target"
echo "Profile ready at $target"
