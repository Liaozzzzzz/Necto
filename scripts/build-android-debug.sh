#!/usr/bin/env bash
# Build Necto's Android debug APK with LAN Metro access.
#
#   scripts/build-android-debug.sh [--env dev|prod] [--host HOST[:PORT]] [--out DIR]
#
# The real, cross-platform implementation lives in build-android-debug.mjs;
# this wrapper keeps `make android-debug` and old docs working on POSIX hosts.
set -eu
exec node "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)/build-android-debug.mjs" "$@"
