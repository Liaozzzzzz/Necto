#!/usr/bin/env bash
# Build Necto's four deliverables into one flat directory.
#
#   scripts/build-release.sh [--targets all|windows,macos,android,nas,docker] [--env dev|prod] [--out DIR]
#
# The Makefile at the repository root is the normal entry point (`make`).
# Required: Go, Node.js 22+, pnpm, zip. Desktop targets additionally need a
# Wails CLI matching go.mod (this script installs it into .cache/tools on
# demand). Android needs JDK 17 + Android SDK/NDK. macOS desktop can only be
# built on macOS; run the script from macOS, Linux or WSL.
set -euo pipefail

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT_DIR"

VERSION=$(sed -n 's/^const Version = "\([^"]*\)".*/\1/p' "$ROOT_DIR/core/version/version.go" | head -n 1)
if [ -z "$VERSION" ]; then
  echo "build-release: cannot read version from core/version/version.go" >&2
  exit 1
fi

TARGETS=all
OUT_DIR=""
ENV=prod

usage() {
  cat <<'EOF'
用法: scripts/build-release.sh [选项]

选项:
  --targets LIST   逗号分隔: windows,macos,android,nas,docker（默认 all）
  --env ENV        客户端构建环境: dev 或 prod（默认 prod；作用于桌面端与 Android，服务器不受影响）
  --out DIR        产物目录（默认 dist/necto-<version>）
  -h, --help       显示帮助

也可直接运行仓库根目录的 `make`、`make windows`、`make macos`、`make android`、`make nas`。
EOF
}

die() { printf 'build-release: %s\n' "$*" >&2; exit 1; }
say() { printf '\n==> %s\n' "$*"; }

while [ "$#" -gt 0 ]; do
  case "$1" in
    --targets)
      [ "$#" -ge 2 ] || die "--targets 需要一个参数"
      TARGETS=$2
      shift 2
      ;;
    --targets=*) TARGETS=${1#*=}; shift ;;
    --out)
      [ "$#" -ge 2 ] || die "--out 需要一个参数"
      OUT_DIR=$2
      shift 2
      ;;
    --out=*) OUT_DIR=${1#*=}; shift ;;
    --env)
      [ "$#" -ge 2 ] || die "--env 需要一个参数"
      ENV=$2
      shift 2
      ;;
    --env=*) ENV=${1#*=}; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "未知参数: $1" ;;
  esac
done

case "$ENV" in
  dev|prod) ;;
  *) die "未知环境 \"$ENV\"（可选：dev、prod）" ;;
esac
ENV_SUFFIX=""
if [ "$ENV" = "dev" ]; then ENV_SUFFIX="-dev"; fi
ENV_FLAVOR="Prod"
if [ "$ENV" = "dev" ]; then ENV_FLAVOR="Dev"; fi
ENV_LDFLAGS="-X github.com/liaozzzzzz/necto/core/install.Variant=$ENV"

case "$(uname -s)" in
  Darwin) HOST_OS=macos ;;
  Linux) HOST_OS=linux ;;
  *) die "仅支持 macOS、Linux 或 WSL（在 Windows 上请使用 WSL）" ;;
esac

if [ "$TARGETS" = "all" ]; then
  TARGET_LIST="windows macos android nas docker"
else
  TARGET_LIST=$(printf '%s' "$TARGETS" | tr ',' ' ')
fi

TARGET_COUNT=0
for t in $TARGET_LIST; do
  TARGET_COUNT=$((TARGET_COUNT + 1))
done

RESOLVED=""
for t in $TARGET_LIST; do
  case "$t" in
    windows|macos|android|nas|docker) ;;
    *) die "未知目标 \"$t\"（可选：windows、macos、android、nas、docker、all）" ;;
  esac
  if [ "$t" = "macos" ] && [ "$HOST_OS" != "macos" ]; then
    if [ "$TARGET_COUNT" -gt 1 ]; then
      printf 'build-release: 跳过 macOS 桌面（只能在 macOS 上构建）\n' >&2
      continue
    fi
    die "macOS 桌面只能在 macOS 上构建"
  fi
  if [ "$t" = "docker" ]; then
    if ! command -v docker >/dev/null 2>&1 || ! docker info >/dev/null 2>&1; then
      if [ "$TARGET_COUNT" -gt 1 ]; then
        printf 'build-release: 跳过服务器 Docker 镜像（Docker 不可用）\n' >&2
        continue
      fi
      die "Docker 不可用（docker info 失败）；请启动 Docker 后重试"
    fi
  fi
  case " $RESOLVED " in
    *" $t "*) ;;
    *) RESOLVED="${RESOLVED:+$RESOLVED }$t" ;;
  esac
done
[ -n "$RESOLVED" ] || die "没有可构建的目标"

if [ -z "$OUT_DIR" ]; then
  OUT_DIR="$ROOT_DIR/dist/necto-$VERSION"
fi
case "$OUT_DIR" in
  /*) ;;
  *) OUT_DIR="$ROOT_DIR/$OUT_DIR" ;;
esac
mkdir -p "$OUT_DIR"
OUT_DIR=$(CDPATH= cd -- "$OUT_DIR" && pwd)

any_target() {
  case " $RESOLVED " in
    *" $1 "*) return 0 ;;
  esac
  return 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || die "找不到 $1：$2"
}

need go "请安装 Go 1.23+"
need node "请安装 Node.js 22+"
need mktemp "系统缺少 mktemp"
if any_target windows || any_target macos || any_target nas || any_target docker; then
  need pnpm "请安装 pnpm 11（corepack enable）"
fi
if any_target windows || any_target macos; then
  need zip "请安装 zip"
fi
if any_target android; then
  need java "请安装 JDK 17"
  need npm "请安装 npm（随 Node.js 提供）"
fi

NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
if [ "$NODE_MAJOR" -lt 22 ]; then
  die "需要 Node.js 22+（当前 $(node --version)）"
fi

STAGE_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/necto-release.XXXXXX")
cleanup() { rm -rf "$STAGE_ROOT"; }
trap cleanup EXIT
new_stage() { mktemp -d "$STAGE_ROOT/stage.XXXXXX"; }

WAILS_BIN=""
wails_version_of() {
  "$1" version 2>/dev/null | grep -Eo 'v[0-9]+(\.[0-9]+)+' | head -n 1 || true
}

resolve_wails() {
  [ -n "$WAILS_BIN" ] && return 0
  need go "请安装 Go 1.23+"
  local want candidate got
  want=$(awk '$1 == "github.com/wailsapp/wails/v2" { print $2; exit }' "$ROOT_DIR/go.mod")
  [ -n "$want" ] || die "go.mod 中没有 github.com/wailsapp/wails/v2 的版本"
  for candidate in "${NECTO_WAILS:-}" "$ROOT_DIR/.cache/tools/bin/wails" "$(command -v wails 2>/dev/null || true)"; do
    [ -n "$candidate" ] || continue
    [ -x "$candidate" ] || continue
    got=$(wails_version_of "$candidate")
    if [ "$got" = "$want" ]; then
      WAILS_BIN="$candidate"
      return 0
    fi
  done

  say "本机没有与 go.mod 匹配的 Wails CLI ${want}，安装到 .cache/tools（只需一次）"
  mkdir -p "$ROOT_DIR/.cache/tools/bin"
  GOBIN="$ROOT_DIR/.cache/tools/bin" go install "github.com/wailsapp/wails/v2/cmd/wails@$want" \
    || die "Wails CLI $want 安装失败；请手动执行: go install github.com/wailsapp/wails/v2/cmd/wails@$want"
  candidate="$ROOT_DIR/.cache/tools/bin/wails"
  got=$(wails_version_of "$candidate")
  [ "$got" = "$want" ] || die "Wails CLI 安装后版本仍不匹配（期望 ${want}，得到 ${got:-unknown}）"
  WAILS_BIN="$candidate"
}

install_web_deps() {
  say "同步 workspace 依赖 (pnpm install --frozen-lockfile)"
  pnpm install --frozen-lockfile
}

ADMIN_BUILT=0
ensure_admin_web() {
  [ "$ADMIN_BUILT" = "1" ] && return 0
  say "构建服务器内嵌管理页 (pnpm build:admin)"
  pnpm build:admin
  ADMIN_BUILT=1
}

build_windows() {
  resolve_wails
  local wails_out="necto-desktop"
  if [ "$ENV" = "dev" ]; then wails_out="necto-desktop-dev"; fi
  say "构建 Windows 桌面 (windows/amd64, $ENV)"
  (cd "$ROOT_DIR/apps/desktop" && "$WAILS_BIN" build -platform windows/amd64 -clean -skipbindings -trimpath -o "$wails_out" -ldflags "-s -w $ENV_LDFLAGS")

  local src="$ROOT_DIR/apps/desktop/build/bin/$wails_out.exe"
  [ -f "$src" ] || src="$ROOT_DIR/apps/desktop/build/bin/$wails_out"
  [ -f "$src" ] || die "Wails 未生成 $wails_out"
  local stage name
  stage=$(new_stage)
  cp "$src" "$stage/$wails_out.exe"
  (cd "$ROOT_DIR" && CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o "$stage/necto.exe" ./cmd/necto)

  name="necto-desktop-$VERSION$ENV_SUFFIX-windows-amd64.zip"
  rm -f "$OUT_DIR/$name"
  (cd "$stage" && zip -q -X "$OUT_DIR/$name" "$wails_out.exe" necto.exe)
  printf '    -> %s\n' "$OUT_DIR/$name"
  rm -rf "$stage"
}

build_macos() {
  [ "$HOST_OS" = "macos" ] || die "macOS 桌面只能在 macOS 上构建"
  resolve_wails
  local arch="${NECTO_MACOS_ARCH:-$(uname -m)}"
  case "$arch" in
    x86_64|amd64) arch=amd64 ;;
    arm64|aarch64) arch=arm64 ;;
    *) die "不支持的 macOS 架构: ${arch}（可选 arm64、amd64）" ;;
  esac

  local wails_out="necto-desktop" app_name="Necto.app" bundle_id="com.necto.app" display_name="Necto"
  if [ "$ENV" = "dev" ]; then
    wails_out="necto-desktop-dev"
    app_name="Necto Dev.app"
    bundle_id="com.necto.app.dev"
    display_name="Necto Dev"
  fi
  say "构建 macOS 桌面 (darwin/$arch, $ENV)"
  (cd "$ROOT_DIR/apps/desktop" && "$WAILS_BIN" build -platform "darwin/$arch" -clean -skipbindings -trimpath -o "$wails_out" -ldflags "-s -w $ENV_LDFLAGS")

  local src="$ROOT_DIR/apps/desktop/build/bin/Necto.app"
  [ -d "$src" ] || die "Wails 未生成 $src"
  local stage name
  stage=$(new_stage)
  cp -R "$src" "$stage/$app_name"
  (cd "$ROOT_DIR" && CGO_ENABLED=0 GOOS=darwin GOARCH="$arch" go build -trimpath -ldflags "-s -w" -o "$stage/necto" ./cmd/necto)

  if command -v plutil >/dev/null 2>&1; then
    plutil -replace CFBundleIdentifier -string "$bundle_id" "$stage/$app_name/Contents/Info.plist" >/dev/null
    plutil -replace CFBundleName -string "$display_name" "$stage/$app_name/Contents/Info.plist" >/dev/null
    plutil -replace CFBundleDisplayName -string "$display_name" "$stage/$app_name/Contents/Info.plist" >/dev/null
  fi
  if command -v codesign >/dev/null 2>&1; then
    codesign --force --deep --sign - --identifier "$bundle_id" "$stage/$app_name" >/dev/null 2>&1 \
      || die "macOS ad-hoc 签名失败"
    codesign --verify --deep --strict "$stage/$app_name" >/dev/null 2>&1 \
      || die "macOS ad-hoc 签名校验失败"
  fi

  name="necto-desktop-$VERSION$ENV_SUFFIX-macos-$arch.zip"
  rm -f "$OUT_DIR/$name"
  (cd "$stage" && COPYFILE_DISABLE=1 zip -qry -X "$OUT_DIR/$name" "$app_name" necto)
  printf '    -> %s\n' "$OUT_DIR/$name"
  rm -rf "$stage"
}

build_android() {
  say "构建 Android 手机端 (universal APK, $ENV)"

  local local_props="$ROOT_DIR/apps/mobile/android/local.properties"
  local from_local="" sdk="" d
  if [ -f "$local_props" ]; then
    from_local=$(sed -n 's/^sdk\.dir=//p' "$local_props" | tail -n 1)
  fi
  for d in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$from_local" \
           "$HOME/Library/Android/sdk" "$HOME/Android/Sdk" "$HOME/Android/sdk"; do
    if [ -n "$d" ] && [ -d "$d/platforms" ]; then
      sdk="$d"
      break
    fi
  done
  [ -n "$sdk" ] || die "未找到 Android SDK；请设置 ANDROID_HOME"
  export ANDROID_HOME="$sdk"
  export ANDROID_SDK_ROOT="$sdk"
  if [ "$from_local" != "$sdk" ]; then
    printf 'sdk.dir=%s\n' "$sdk" > "$local_props"
  fi
  if [ -z "${ANDROID_NDK_HOME:-}" ] && [ ! -d "$sdk/ndk" ]; then
    die "Android SDK 中没有 NDK；请安装 NDK 26.1 或设置 ANDROID_NDK_HOME"
  fi

  if [ ! -d "$ROOT_DIR/apps/mobile/node_modules" ]; then
    say "安装移动端依赖 (npm ci)"
    (cd "$ROOT_DIR/apps/mobile" && npm ci --no-audit --no-fund)
  fi

  say "构建 Android QUIC 桥（arm64-v8a、armeabi-v7a、x86_64、x86）"
  (cd "$ROOT_DIR" && sh "$ROOT_DIR/apps/mobile/scripts/build-quicbridge.sh")

  say "Gradle assemble${ENV_FLAVOR}Release"
  (cd "$ROOT_DIR/apps/mobile/android" && sh ./gradlew "assemble${ENV_FLAVOR}Release" --console=plain)

  local src="$ROOT_DIR/apps/mobile/android/app/build/outputs/apk/$ENV/release/app-$ENV-release.apk"
  [ -f "$src" ] || die "Gradle 未生成 APK: $src"
  local name="necto-mobile-$VERSION$ENV_SUFFIX-android-universal.apk"
  cp -f "$src" "$OUT_DIR/$name"
  printf '    -> %s\n' "$OUT_DIR/$name"
}

build_nas() {
  say "构建服务器端 (linux/amd64、linux/arm64)"
  ensure_admin_web

  local arch stage name
  for arch in amd64 arm64; do
    stage=$(new_stage)
    say "  nectod/necto linux/$arch"
    (cd "$ROOT_DIR" && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags "-s -w" -o "$stage/nectod" ./cmd/nectod)
    (cd "$ROOT_DIR" && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags "-s -w" -o "$stage/necto" ./cmd/necto)
    cp "$ROOT_DIR/deploy/necto.example.toml" "$stage/necto.example.toml"
    cp "$ROOT_DIR/deploy/necto.service" "$stage/necto.service"

    name="necto-nas-$VERSION-linux-$arch.tar.gz"
    rm -f "$OUT_DIR/$name"
    (cd "$stage" && COPYFILE_DISABLE=1 tar -czf "$OUT_DIR/$name" necto nectod necto.example.toml necto.service)
    printf '    -> %s\n' "$OUT_DIR/$name"
    rm -rf "$stage"
  done
}

build_docker() {
  say "构建服务器 Docker 镜像 tar (linux/amd64、linux/arm64)"
  ensure_admin_web

  local arch stage name
  for arch in amd64 arm64; do
    stage=$(new_stage)
    say "  necto-nectod:$VERSION linux/$arch"
    (cd "$ROOT_DIR" && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags "-s -w" -o "$stage/nectod" ./cmd/nectod)
    (cd "$ROOT_DIR" && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags "-s -w" -o "$stage/necto" ./cmd/necto)
    (cd "$ROOT_DIR" && CGO_ENABLED=0 GOOS=linux GOARCH="$arch" go build -trimpath -ldflags "-s -w" -o "$stage/necto-health" ./cmd/necto-health)
    cp "$ROOT_DIR/deploy/docker/necto.toml" "$stage/necto.toml"
    mkdir -p "$stage/data" "$stage/tmp"
    chmod 0700 "$stage/data"
    chmod 1777 "$stage/tmp"
    : > "$stage/data/.keep"

    name="necto-nectod-$VERSION-linux-$arch.tar"
    rm -f "$OUT_DIR/$name"
    if docker buildx version >/dev/null 2>&1; then
      docker buildx build --platform "linux/$arch" -t "necto-nectod:$VERSION" --load \
        -f "$ROOT_DIR/deploy/docker/Dockerfile.release" "$stage" \
        || die "Docker 镜像构建失败: linux/$arch"
    else
      docker build --platform "linux/$arch" -t "necto-nectod:$VERSION" \
        -f "$ROOT_DIR/deploy/docker/Dockerfile.release" "$stage" \
        || die "Docker 镜像构建失败: linux/$arch"
    fi
    docker save -o "$OUT_DIR/$name" "necto-nectod:$VERSION" || die "Docker 镜像导出失败: $name"
    chmod 0644 "$OUT_DIR/$name"
    printf '    -> %s\n' "$OUT_DIR/$name"
    rm -rf "$stage"
  done
}

# Android's Metro config watches the repo-root node_modules (for the
# `@necto/core-ts` workspace package), so it needs the workspace deps too.
if any_target windows || any_target macos || any_target android || any_target nas || any_target docker; then
  install_web_deps
fi

for t in $RESOLVED; do
  case "$t" in
    windows) build_windows ;;
    macos) build_macos ;;
    android) build_android ;;
    nas) build_nas ;;
    docker) build_docker ;;
  esac
done

say "生成产物清单与校验文件"
node "$ROOT_DIR/scripts/finalize-release.mjs" "$OUT_DIR" "$VERSION" "$ROOT_DIR" "$ENV"
printf '\n完成: %s\n' "$OUT_DIR"
