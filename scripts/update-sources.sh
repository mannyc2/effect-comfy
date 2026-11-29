#!/usr/bin/env bash
# Update the vendored Effect source in repos/effect (a squashed git subtree) to
# the `effect@<version>` tag matching the version pinned in package.json.
#
# Usage: bun run sources:update
#
# Run it after bumping `effect` in package.json. It adds one squashed commit;
# the working tree must be clean.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${ROOT}"

version="$(node -p "require('./package.json').devDependencies.effect")"
ref="effect@${version}"

git subtree pull \
  --prefix=repos/effect \
  https://github.com/Effect-TS/effect.git \
  "${ref}" \
  --squash \
  -m "Update repos/effect to ${ref}"
