#!/usr/bin/env bash
# Build Necto's Android debug APK with LAN Metro access.
#
#   scripts/build-android-debug.sh [--host HOST[:PORT]] [--out DIR]
#
# The APK expects Metro at HOST:8081. The default host is the IPv4 address of
# the default-route interface (on this machine's LAN), unless NECTO_METRO_HOST
# or --host supplies one. The APK is debuggable, uses the debug keystore and
# has no embedded JS bundle, so Metro must be running while the app is used.
set -euo pipefail

ROOT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT_DIR"

HOST="${NECTO_METRO_HOST:-}"
OUT_DIR="$ROOT_DIR/dist/necto-wireless-debug"

usage() {
  cat <<'EOF'
用法: scripts/build-android-debug.sh [选项]

选项:
  --host HOST[:PORT]  写入 APK 的默认 Metro 地址（默认自动取本机局域网 IPv4 + :8081）
  --out DIR           产物目录（默认 dist/necto-wireless-debug）
  -h, --help          显示帮助

环境变量:
  NECTO_METRO_HOST    --host 的默认值
  ANDROID_HOME / ANDROID_NDK_HOME  Android SDK / NDK 路径

也可在仓库根目录运行 `make android-debug` 或 `npm run build:mobile`。
EOF
}

die() { printf 'build-android-debug: %s\n' "$*" >&2; exit 1; }
say() { printf '\n==> %s\n' "$*"; }

detect_lan_ip() {
  local iface="" ip=""
  case "$(uname -s)" in
    Darwin)
      iface=$(route -n get default 2>/dev/null | awk '/^[[:space:]]*interface:/ {print $2; exit}')
      if [ -n "$iface" ]; then
        ip=$(ipconfig getifaddr "$iface" 2>/dev/null || true)
      fi
      if [ -z "$ip" ]; then
        for iface in en0 en1; do
          ip=$(ipconfig getifaddr "$iface" 2>/dev/null || true)
          if [ -n "$ip" ]; then break; fi
        done
      fi
      ;;
    Linux)
      if command -v ip >/dev/null 2>&1; then
        ip=$(ip -4 route get 1.1.1.1 2>/dev/null | awk '{for (i=1; i<=NF; i++) if ($i=="src") {print $(i+1); exit}}')
      fi
      if [ -z "$ip" ] && command -v hostname >/dev/null 2>&1; then
        ip=$(hostname -I 2>/dev/null | awk '{print $1}')
      fi
      ;;
  esac
  printf '%s\n' "$ip"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --host)
      [ "$#" -ge 2 ] || die "--host 需要一个参数"
      HOST=$2
      shift 2
      ;;
    --host=*) HOST=${1#*=}; shift ;;
    --out)
      [ "$#" -ge 2 ] || die "--out 需要一个参数"
      OUT_DIR=$2
      shift 2
      ;;
    --out=*) OUT_DIR=${1#*=}; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; die "未知参数: $1" ;;
  esac
done

if [ -z "$HOST" ]; then
  HOST=$(detect_lan_ip)
  [ -n "$HOST" ] || die "无法自动识别本机局域网 IP；请用 --host IP[:PORT] 或 NECTO_METRO_HOST 指定"
  HOST="$HOST:8081"
fi
if [[ ! "$HOST" =~ ^[^:/[:space:]]+(:[0-9]{1,5})?$ ]]; then
  die "Metro 地址应为 HOST 或 HOST:PORT（不带协议），当前为: $HOST"
fi
if [[ "$HOST" != *:* ]]; then
  HOST="$HOST:8081"
fi
PORT=${HOST##*:}
if ((10#$PORT < 1 || 10#$PORT > 65535)); then
  die "Metro 端口超出范围: $PORT"
fi

need() {
  command -v "$1" >/dev/null 2>&1 || die "找不到 $1：$2"
}
need go "请安装 Go 1.23+"
need node "请安装 Node.js 22+"
need java "请安装 JDK 17"
need npm "请安装 npm（随 Node.js 提供）"

VERSION=$(sed -n 's/^const Version = "\([^"]*\)".*/\1/p' "$ROOT_DIR/core/version/version.go" | head -n 1)
[ -n "$VERSION" ] || die "无法从 core/version/version.go 读取版本号"

LOCAL_PROPS="$ROOT_DIR/apps/mobile/android/local.properties"
FROM_LOCAL=""
if [ -f "$LOCAL_PROPS" ]; then
  FROM_LOCAL=$(sed -n 's/^sdk\.dir=//p' "$LOCAL_PROPS" | tail -n 1)
fi
SDK=""
for candidate in "${ANDROID_HOME:-}" "${ANDROID_SDK_ROOT:-}" "$FROM_LOCAL" \
                 "$HOME/Library/Android/sdk" "$HOME/Android/Sdk" "$HOME/Android/sdk"; do
  if [ -n "$candidate" ] && [ -d "$candidate/platforms" ]; then
    SDK=$candidate
    break
  fi
done
[ -n "$SDK" ] || die "未找到 Android SDK；请设置 ANDROID_HOME"
export ANDROID_HOME="$SDK"
export ANDROID_SDK_ROOT="$SDK"
if [ "$FROM_LOCAL" != "$SDK" ]; then
  printf 'sdk.dir=%s\n' "$SDK" > "$LOCAL_PROPS"
fi

if [ ! -d "$ROOT_DIR/apps/mobile/node_modules" ]; then
  say "安装移动端依赖 (npm ci)"
  (cd "$ROOT_DIR/apps/mobile" && npm ci --no-audit --no-fund)
fi

say "构建 Android QUIC 桥（四个 ABI）"
(cd "$ROOT_DIR" && sh "$ROOT_DIR/apps/mobile/scripts/build-quicbridge.sh")

say "构建 Android debug APK（默认 Metro: ${HOST}）"
(cd "$ROOT_DIR/apps/mobile/android" && sh ./gradlew assembleDebug \
  -PnectoMetroHost="$HOST" --console=plain)

SRC="$ROOT_DIR/apps/mobile/android/app/build/outputs/apk/debug/app-debug.apk"
[ -f "$SRC" ] || die "Gradle 未生成 APK: $SRC"

case "$OUT_DIR" in
  /*) ;;
  *) OUT_DIR="$ROOT_DIR/$OUT_DIR" ;;
esac
mkdir -p "$OUT_DIR"
OUT_DIR=$(CDPATH= cd -- "$OUT_DIR" && pwd)

NAME="necto-mobile-$VERSION-android-debug-wireless.apk"
DEST="$OUT_DIR/$NAME"
cp -f "$SRC" "$DEST"

if command -v shasum >/dev/null 2>&1; then
  SHA=$(shasum -a 256 "$DEST" | awk '{print $1}')
elif command -v sha256sum >/dev/null 2>&1; then
  SHA=$(sha256sum "$DEST" | awk '{print $1}')
else
  SHA=""
fi
if [ -n "$SHA" ]; then
  SUMS="$OUT_DIR/SHA256SUMS"
  TMP_SUMS=$(mktemp "${SUMS}.XXXXXX")
  if [ -f "$SUMS" ]; then
    awk -v name="$NAME" '$2 != name' "$SUMS" > "$TMP_SUMS"
  fi
  printf '%s  %s\n' "$SHA" "$NAME" >> "$TMP_SUMS"
  mv "$TMP_SUMS" "$SUMS"
  chmod 0644 "$SUMS"
fi

printf '    -> %s\n' "$DEST"
printf '    Metro: %s\n' "$HOST"
[ -z "$SHA" ] || printf '    SHA-256: %s\n' "$SHA"
printf '    启动 Metro: npm run dev:mobile\n'
