#!/usr/bin/env node
// Build Necto's Android debug APK with LAN Metro access (cross-platform:
// Windows, macOS and Linux).
//
//   node scripts/build-android-debug.mjs [--env dev|prod] [--host HOST[:PORT]] [--out DIR]
//
// The APK expects Metro at HOST:8081. The default host is the IPv4 address of
// the default-route interface (on this machine's LAN), unless NECTO_METRO_HOST
// or --host supplies one. The APK is debuggable, uses the debug keystore and
// has no embedded JS bundle, so Metro must be running while the app is used.
//
// The POSIX shell entry point scripts/build-android-debug.sh just delegates
// here, so `make android-debug` keeps working.
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

import {
  ANDROID_DIR,
  ROOT_DIR,
  buildQuicBridge,
  commandExists,
  die as dieWithScript,
  ensureMobileDeps,
  envSuffix,
  gradlewPath,
  prepareAndroidSdk,
  readVersion,
  requireRun,
  say,
} from './lib-build.mjs';

const SCRIPT_NAME = 'scripts/build-android-debug.mjs';
const die = (message) => dieWithScript('build-android-debug', message);

function usage() {
  console.log(`用法: node ${SCRIPT_NAME} [选项]

选项:
  --env dev|prod      构建环境（默认 dev；dev 的包名为 com.necto.mobile.dev）
  --host HOST[:PORT]  写入 APK 的默认 Metro 地址（默认自动取本机局域网 IPv4 + :8081）
  --out DIR           产物目录（默认 dist/necto-wireless-debug）
  -h, --help          显示帮助

环境变量:
  NECTO_METRO_HOST    --host 的默认值
  ANDROID_HOME / ANDROID_NDK_HOME  Android SDK / NDK 路径

也可在仓库根目录运行 \`make android-debug\` 或 \`pnpm build:mobile:debug\`。`);
}

// Ask the OS routing table which local IPv4 would reach the internet, without
// sending a packet (UDP "connect" only resolves the route). Works identically
// on Windows, macOS and Linux, unlike the old uname-based shell probing.
function detectLanIPv4() {
  return new Promise((resolve) => {
    let settled = false;
    const socket = dgram.createSocket('udp4');
    const finish = (value) => {
      if (settled) return;
      settled = true;
      try {
        socket.close();
      } catch {
        /* already closed */
      }
      resolve(value);
    };
    socket.once('error', () => finish(''));
    socket.connect(53, '8.8.8.1', () => {
      const { address } = socket.address();
      finish(address && address !== '0.0.0.0' ? address : '');
    });
    setTimeout(() => finish(''), 2000).unref();
  });
}

function fallbackLanIPv4() {
  for (const infos of Object.values(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (info.family === 'IPv4' && !info.internal && !info.address.startsWith('169.254.')) {
        return info.address;
      }
    }
  }
  return '';
}

async function main() {
  let HOST = process.env.NECTO_METRO_HOST ?? '';
  let OUT_DIR = path.join(ROOT_DIR, 'dist', 'necto-wireless-debug');
  let ENV = 'dev';

  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--host') {
      HOST = argv[i + 1] ?? die('--host 需要一个参数');
      i += 1;
    } else if (arg.startsWith('--host=')) {
      HOST = arg.slice('--host='.length);
    } else if (arg === '--env') {
      ENV = argv[i + 1] ?? die('--env 需要一个参数 (dev 或 prod)');
      i += 1;
    } else if (arg.startsWith('--env=')) {
      ENV = arg.slice('--env='.length);
    } else if (arg === '--out') {
      OUT_DIR = argv[i + 1] ?? die('--out 需要一个参数');
      i += 1;
    } else if (arg.startsWith('--out=')) {
      OUT_DIR = arg.slice('--out='.length);
    } else if (arg === '-h' || arg === '--help') {
      usage();
      process.exit(0);
    } else {
      usage();
      die(`未知参数: ${arg}`);
    }
  }
  if (ENV !== 'dev' && ENV !== 'prod') die(`未知环境 ${ENV}（可选 dev、prod）`);
  OUT_DIR = path.resolve(ROOT_DIR, OUT_DIR);

  if (!HOST) {
    HOST = (await detectLanIPv4()) || fallbackLanIPv4();
    if (!HOST) die('无法自动识别本机局域网 IP；请用 --host IP[:PORT] 或 NECTO_METRO_HOST 指定');
    HOST = `${HOST}:8081`;
  }
  if (!/^[^:/\s]+(:\d{1,5})?$/.test(HOST)) {
    die(`Metro 地址应为 HOST 或 HOST:PORT（不带协议），当前为: ${HOST}`);
  }
  if (!HOST.includes(':')) HOST = `${HOST}:8081`;
  const PORT = Number(HOST.slice(HOST.lastIndexOf(':') + 1));
  if (PORT < 1 || PORT > 65535) die(`Metro 端口超出范围: ${HOST.slice(HOST.lastIndexOf(':') + 1)}`);

  const REQUIRED_TOOLS = [
    ['go', '请安装 Go 1.23+'],
    ['node', '请安装 Node.js 22+'],
    ['java', '请安装 JDK 17'],
    ['npm', '请安装 npm（随 Node.js 提供）'],
  ];
  for (const [tool, hint] of REQUIRED_TOOLS) {
    if (!commandExists(tool)) die(`找不到 ${tool}：${hint}`);
  }

  const VERSION = readVersion();
  const SDK = prepareAndroidSdk('build-android-debug');

  ensureMobileDeps(requireRun);

  say('构建 Android QUIC 桥（四个 ABI）');
  buildQuicBridge({ rootDir: ROOT_DIR, sdk: SDK });

  const FLAVOR = ENV === 'dev' ? 'Dev' : 'Prod';
  say(`构建 Android ${ENV} debug APK（默认 Metro: ${HOST}）`);
  requireRun(gradlewPath(), [`assemble${FLAVOR}Debug`, `-PnectoMetroHost=${HOST}`, '--console=plain'], {
    cwd: ANDROID_DIR,
    stdio: 'inherit',
  });

  const SRC = path.join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', ENV, 'debug', `app-${ENV}-debug.apk`);
  if (!fs.existsSync(SRC)) die(`Gradle 未生成 APK: ${SRC}`);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  const NAME = `necto-mobile-${VERSION}${envSuffix(ENV)}-android-debug-wireless.apk`;
  const DEST = path.join(OUT_DIR, NAME);
  fs.copyFileSync(SRC, DEST);

  const SHA = crypto.createHash('sha256').update(fs.readFileSync(DEST)).digest('hex');
  const SUMS = path.join(OUT_DIR, 'SHA256SUMS');
  const kept = fs.existsSync(SUMS)
    ? fs
        .readFileSync(SUMS, 'utf8')
        .split(/\r?\n/)
        .filter((line) => line.trim() && line.split(/\s+/)[1] !== NAME)
    : [];
  kept.push(`${SHA}  ${NAME}`);
  fs.writeFileSync(SUMS, `${kept.join('\n')}\n`);
  try {
    fs.chmodSync(SUMS, 0o644);
  } catch {
    /* best effort on Windows */
  }

  console.log(`    -> ${DEST}`);
  console.log(`    Metro: ${HOST}`);
  console.log(`    SHA-256: ${SHA}`);
  console.log('    启动 Metro: pnpm dev:mobile');
}

main().catch((err) => {
  die(err?.message ?? String(err));
});
