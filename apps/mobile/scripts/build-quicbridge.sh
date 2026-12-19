#!/bin/sh
# Build cmd/quicbridge for all Android ABIs into the app's jniLibs directory.
# Requires Go, CGO and an Android NDK. Set ANDROID_NDK_HOME to override the
# default SDK location. The .so files are build products and are gitignored.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
APP="$ROOT/apps/mobile/android/app/src/main/jniLibs"
SDK="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"

if [ -n "${ANDROID_NDK_HOME:-}" ]; then
  NDK="$ANDROID_NDK_HOME"
elif [ -d "$SDK/ndk/26.1.10909125" ]; then
  NDK="$SDK/ndk/26.1.10909125"
else
  NDK=$(ls -d "$SDK"/ndk/* 2>/dev/null | sort -V | tail -1)
fi
if [ -z "$NDK" ] || [ ! -d "$NDK" ]; then
  echo "build-quicbridge: no Android NDK found (set ANDROID_NDK_HOME)" >&2
  exit 1
fi

case "$(uname -s)" in
  Darwin) HOST=darwin-x86_64 ;;
  Linux) HOST=linux-x86_64 ;;
  *) echo "build-quicbridge: unsupported host $(uname -s)" >&2; exit 1 ;;
esac
BIN="$NDK/toolchains/llvm/prebuilt/$HOST/bin"
API=24

build() {
  abi="$1"; goarch="$2"; cc="$3"
  out="$APP/$abi/libquicbridge.so"
  mkdir -p "$APP/$abi"
  echo "building $abi..."
  # 16 KB page alignment keeps the library loadable on Android 15+ 16 KB
  # page-size devices (the NDK 26 linker defaults to 4 KB).
  (cd "$ROOT" && CGO_ENABLED=1 GOOS=android GOARCH="$goarch" CC="$BIN/$cc" \
    CGO_LDFLAGS="-Wl,-z,max-page-size=16384" \
    go build -buildmode=c-shared -o "$out" ./cmd/quicbridge)
}

build arm64-v8a arm64 "aarch64-linux-android$API-clang"
build armeabi-v7a arm "armv7a-linux-androideabi$API-clang"
build x86_64 amd64 "x86_64-linux-android$API-clang"
build x86 386 "i686-linux-android$API-clang"
echo "quicbridge .so files are in $APP"
