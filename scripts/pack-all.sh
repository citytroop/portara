#!/usr/bin/env bash
# Build every publishable package and pack it into a tarball under dist-packs/.
#
# A tarball is the .tgz file `pnpm pack` produces: byte for byte what npm would publish.
# A project that cannot install the @portara-io/* packages from npm yet installs these
# files instead. A private plugins repository does exactly that; keep this script
# working until the packages are on npm.
#
#   bash scripts/pack-all.sh            # build, check, pack
#   bash scripts/pack-all.sh --no-build # pack what is already built
#
# Output: dist-packs/portara-io-<name>-<version>.tgz, one per publishable package, and
# dist-packs/COMMIT with the commit the tarballs were packed from.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
OUT="$ROOT/dist-packs"

if [ "${1:-}" != "--no-build" ]; then
  pnpm build
fi
node scripts/check-package-files.mjs >/dev/null || {
  echo "pack-all: scripts/check-package-files.mjs failed; run pnpm pack:check" >&2
  exit 1
}

rm -rf "$OUT"
mkdir -p "$OUT"
count=0
for manifest in apps/*/package.json packages/*/package.json; do
  dir="$(dirname "$manifest")"
  private="$(node -p "require('./$manifest').private === true")"
  [ "$private" = "true" ] && continue
  (cd "$dir" && pnpm pack --pack-destination "$OUT" >/dev/null)
  count=$((count + 1))
done

commit="$(git rev-parse --verify -q HEAD 2>/dev/null || echo unknown)"
if [ -n "$(git status --porcelain 2>/dev/null || true)" ]; then commit="$commit-dirty"; fi
echo "$commit" > "$OUT/COMMIT"

echo "pack-all: $count tarballs in dist-packs/ (commit $commit)"
ls -1 "$OUT" | sed 's/^/  /'
