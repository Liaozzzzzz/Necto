#!/bin/sh
# Build cmd/quicbridge for all Android ABIs into the app's jniLibs directory.
# The real, cross-platform implementation lives in build-quicbridge.mjs;
# this wrapper keeps scripts/build-release.sh and docs working unchanged.
set -eu
exec node "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/build-quicbridge.mjs" "$@"
