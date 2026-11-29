#!/usr/bin/env bash
# Clone upstream source into .agent_sources/ (gitignored) so humans and agents
# can read the exact code this repo depends on.
#
# Usage:
#   bun run sources           # clone missing repos, update existing ones
#   bun run sources --full    # full history instead of a shallow clone
#
# Each repo is checked out at the ref matching the version pinned in
# package.json (e.g. the `effect@4.1.7` tag). Re-running is safe: an existing
# clone is fetched and moved to the pinned ref.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DEST="${ROOT}/.agent_sources"
DEPTH_ARGS=(--depth 1)
if [[ "${1:-}" == "--full" ]]; then
  DEPTH_ARGS=()
fi

# Read a pinned devDependency version from package.json.
pin() {
  node -p "require('${ROOT}/package.json').devDependencies['$1']"
}

# sync <owner> <repo> <ref>
sync() {
  local owner="$1" repo="$2" ref="$3"
  local dir="${DEST}/github.com/${owner}/${repo}"
  local url="https://github.com/${owner}/${repo}.git"

  if [[ -d "${dir}/.git" ]]; then
    echo "Updating ${owner}/${repo} -> ${ref}"
    git -C "${dir}" fetch "${DEPTH_ARGS[@]}" origin "refs/tags/${ref}:refs/tags/${ref}" 2>/dev/null \
      || git -C "${dir}" fetch "${DEPTH_ARGS[@]}" origin "${ref}"
    git -C "${dir}" -c advice.detachedHead=false checkout --quiet --force "${ref}" 2>/dev/null \
      || git -C "${dir}" -c advice.detachedHead=false checkout --quiet --force FETCH_HEAD
  else
    echo "Cloning ${owner}/${repo} at ${ref}"
    mkdir -p "$(dirname "${dir}")"
    git -c advice.detachedHead=false clone --quiet "${DEPTH_ARGS[@]}" --branch "${ref}" "${url}" "${dir}"
  fi

  echo "  ${dir} @ $(git -C "${dir}" rev-parse --short HEAD)"
}

# Effect 4 lives in Effect-TS/effect (effect-smol is archived). Releases are
# tagged `effect@<version>`.
sync Effect-TS effect "effect@$(pin effect)"
