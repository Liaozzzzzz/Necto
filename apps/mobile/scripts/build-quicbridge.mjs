#!/usr/bin/env node
// Cross-platform build of cmd/quicbridge for all Android ABIs into the app's
// jniLibs directory. Requires Go, CGO and an Android NDK. Set
// ANDROID_NDK_HOME / ANDROID_HOME to override the default locations.
// The .so files are build products and are gitignored.
//
//   node apps/mobile/scripts/build-quicbridge.mjs
//
// The POSIX shell entry point apps/mobile/scripts/build-quicbridge.sh just
// delegates here, so `make android` / scripts/build-release.sh keep working.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

export const IS_WIN = process.platform === 'win32';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..', '..', '..');
const NDK_API = 24;
const PREFERRED_NDK = '26.1.10909125';

const ABIS = [
  ['arm64-v8a', 'arm64', `aarch64-linux-android${NDK_API}-clang`],
  ['armeabi-v7a', 'arm', `armv7a-linux-androideabi${NDK_API}-clang`],
  ['x86_64', 'amd64', `x86_64-linux-android${NDK_API}-clang`],
  ['x86', '386', `i686-linux-android${NDK_API}-clang`],
];

function fail(message) {
  console.error(`build-quicbridge: ${message}`);
  process.exit(1);
}

// Launch a command with inherited stdio. On Windows, .bat/.cmd shims such as
// npm or gradlew cannot be spawned directly (Node >=18.19, CVE-2024-27980),
// so they go through cmd.exe via shell:true. cmdQuote() rejects characters
// cmd.exe would re-interpret, keeping this safe for our constant/validated
// arguments. Real absolute-path .exe files skip cmd.exe entirely: the shell
// layer defers its own Ctrl+C handling until the child tree exits, which is
// why wrapper exes (wails CLI) are always spawned directly when possible.
function cmdQuote(arg) {
  const s = String(arg);
  if (/["^&|<>()%!]/.test(s)) fail(`参数包含 cmd.exe 特殊字符，无法安全执行: ${s}`);
  return /\s/.test(s) ? `"${s}"` : s;
}

export function run(cmd, args, opts = {}) {
  const spawn = IS_WIN
    ? path.isAbsolute(cmd) && /\.exe$/i.test(cmd) && fs.existsSync(cmd)
      ? spawnSync(cmd, args, opts)
      : spawnSync([cmd, ...args].map(cmdQuote).join(' '), { shell: true, windowsHide: true, ...opts })
    : spawnSync(cmd, args, opts);
  if (spawn.error) fail(`cannot execute ${cmd}: ${spawn.error.message}`);
  return spawn;
}

// Absolute-path resolution for PATH-visible commands; returns '' when absent.
export function resolveCommand(cmd) {
  if (path.isAbsolute(cmd)) return fs.existsSync(cmd) ? cmd : '';
  const probe = spawnSync(IS_WIN ? 'where' : 'which', [cmd], { encoding: 'utf8' });
  if (probe.status !== 0) return '';
  return probe.stdout.split(/\r?\n/)[0]?.trim() ?? '';
}

export function requireRun(cmd, args, opts = {}) {
  const spawn = run(cmd, args, opts);
  if (spawn.status !== 0) process.exit(spawn.status ?? 1);
  return spawn;
}

export function commandExists(cmd) {
  // Probe PATH lookup only; `where`/`which` behave the same on all hosts.
  const probe = IS_WIN
    ? spawnSync('where', [cmd], { stdio: 'ignore' })
    : spawnSync('which', [cmd], { stdio: 'ignore' });
  return probe.status === 0;
}

// Mirrors the search order used by apps/mobile/android/local.properties and
// the official Android Studio defaults on each host OS.
export function findAndroidSdk(rootDir = DEFAULT_ROOT) {
  const localProps = path.join(rootDir, 'apps/mobile/android/local.properties');
  let fromLocal = '';
  if (fs.existsSync(localProps)) {
    const lines = fs
      .readFileSync(localProps, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.startsWith('sdk.dir='));
    fromLocal = lines.at(-1)?.slice('sdk.dir='.length).trim() ?? '';
  }
  const home = os.homedir();
  const candidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    fromLocal,
    ...(IS_WIN
      ? [path.join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk')]
      : [
          path.join(home, 'Library', 'Android', 'sdk'),
          path.join(home, 'Android', 'Sdk'),
          path.join(home, 'Android', 'sdk'),
        ]),
  ];
  return candidates.find((c) => c && fs.existsSync(path.join(c, 'platforms'))) ?? '';
}

export function findNdk(sdk) {
  if (process.env.ANDROID_NDK_HOME && fs.existsSync(process.env.ANDROID_NDK_HOME)) {
    return process.env.ANDROID_NDK_HOME;
  }
  if (sdk) {
    const preferred = path.join(sdk, 'ndk', PREFERRED_NDK);
    if (fs.existsSync(preferred)) return preferred;
    const versions = fs.existsSync(path.join(sdk, 'ndk'))
      ? fs
          .readdirSync(path.join(sdk, 'ndk'), { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
          .sort((a, b) => compareVersions(a, b))
      : [];
    if (versions.length) return path.join(sdk, 'ndk', versions.at(-1));
  }
  return '';
}

// Rough equivalent of `sort -V`.
function compareVersions(a, b) {
  const pa = a.split(/[.-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  const pb = b.split(/[.-]/).map((p) => (/^\d+$/.test(p) ? Number(p) : -1));
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.localeCompare(b);
}

function pickExecutable(base) {
  // On Windows the extensionless NDK wrappers are bash scripts; the .cmd
  // variants are what CreateProcess/exec can run there.
  const suffixes = IS_WIN ? ['.cmd', '.exe', '.bat', ''] : ['', '.exe'];
  for (const suffix of suffixes) {
    if (fs.existsSync(base + suffix)) return base + suffix;
  }
  return '';
}

export function buildQuicBridge({ rootDir = DEFAULT_ROOT, sdk = findAndroidSdk(rootDir), log = console } = {}) {
  if (!commandExists('go')) fail('请安装 Go 1.23+');
  const ndk = findNdk(sdk || findAndroidSdk(rootDir));
  if (!ndk) fail('未找到 Android NDK（请设置 ANDROID_NDK_HOME）');
  // NDK names the host dirs darwin-x86_64 / linux-x86_64 / windows-x86_64.
  const hostTag = { darwin: 'darwin-x86_64', linux: 'linux-x86_64', win32: 'windows-x86_64' }[process.platform];
  if (!hostTag) fail(`unsupported host ${process.platform}`);
  const bin = path.join(ndk, 'toolchains', 'llvm', 'prebuilt', hostTag, 'bin');
  if (!fs.existsSync(bin)) fail(`NDK toolchain 目录不存在: ${bin}`);
  const appDir = path.join(rootDir, 'apps', 'mobile', 'android', 'app', 'src', 'main', 'jniLibs');

  for (const [abi, goarch, ccBase] of ABIS) {
    const cc = pickExecutable(path.join(bin, ccBase));
    if (!cc) fail(`NDK 编译器不存在: ${ccBase}（NDK: ${ndk}）`);
    const out = path.join(appDir, abi, 'libquicbridge.so');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    log.log(`building ${abi}...`);
    // 16 KB page alignment keeps the library loadable on Android 15+ 16 KB
    // page-size devices (the NDK 26 linker defaults to 4 KB).
    requireRun('go', ['build', '-buildmode=c-shared', '-o', out, './cmd/quicbridge'], {
      cwd: rootDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        CGO_ENABLED: '1',
        GOOS: 'android',
        GOARCH: goarch,
        CC: cc,
        CGO_LDFLAGS: '-Wl,-z,max-page-size=16384',
      },
    });
  }
  log.log(`quicbridge .so files are in ${appDir}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  buildQuicBridge();
}
