# shellcheck shell=bash
# Sets the version that docker-compose.prod.yml names and labels the images with, from the checkout (#1737).
#
#   source scripts/release-env.sh
#
# On a release tag the version is the tag (v0.1.0). Elsewhere it also names the commit (v0.1.0-3-g1a2b3c4), and a
# checkout with local changes ends in -dirty. A server's own settings in .env do not count as a change.

OPENWIND_COMMIT="$(git rev-parse HEAD)" &&
  OPENWIND_VERSION="$(git describe --tags --match 'v[0-9]*' --always)" || {
  echo "release-env.sh: run this inside the OpenWind git checkout" >&2
  return 1 2>/dev/null || exit 1
}
if ! git diff --quiet HEAD -- ':/' ':(top,exclude).env'; then
  OPENWIND_VERSION="${OPENWIND_VERSION}-dirty"
fi
export OPENWIND_VERSION OPENWIND_COMMIT
echo "OpenWind ${OPENWIND_VERSION} (${OPENWIND_COMMIT})"
