#!/usr/bin/env node
// Shared helpers for the npm-script build entry points. The artifact paths
// and file names deliberately mirror scripts/build-release.sh (the Makefile),
// so `pnpm build:*` produces exactly what `make windows|macos|android` does.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { IS_WIN, findAndroidSdk } from '../apps/mobile/scripts/build-quicbridge.mjs';

export {
  IS_WIN,
  buildQuicBridge,
  commandExists,
  findAndroidSdk,
  findNdk,
  resolveCommand,
  requireRun,
  run,
} from '../apps/mobile/scripts/build-quicbridge.mjs';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const MOBILE_DIR = path.join(ROOT_DIR, 'apps', 'mobile');
export const ANDROID_DIR = path.join(MOBILE_DIR, 'android');
export const DESKTOP_DIR = path.join(ROOT_DIR, 'apps', 'desktop');
export const ENV_NAMES = ['dev', 'prod'];
const INSTALL_VARIANT_VAR = 'github.com/liaozzzzzz/necto/core/install.Variant';

// Pull `--env dev|prod` out of a script's argument list. Unknown values fail
// fast instead of silently building production artifacts.
export function extractEnvironment(argv, script = 'build', defaultEnv = 'prod') {
  let env = defaultEnv;
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--env') {
      env = argv[i + 1] ?? die(script, '--env 需要一个参数 (dev 或 prod)');
      i += 1;
    } else if (arg.startsWith('--env=')) {
      env = arg.slice('--env='.length);
    } else {
      rest.push(arg);
    }
  }
  if (!ENV_NAMES.includes(env)) die(script, `未知环境 ${env}（可选 dev、prod）`);
  return { env, argv: rest };
}

// Android dev artifacts get a -dev marker; prod keeps the historical file names.
export function envSuffix(env) {
  return env === 'dev' ? '-dev' : '';
}

// Desktop dev/prod packages bake the install identity into the Go binary.
export function installLdflags(env, base = '-s -w') {
  const ldflags = `${base} -X ${INSTALL_VARIANT_VAR}=${env}`;
  return base ? ldflags : `-X ${INSTALL_VARIANT_VAR}=${env}`;
}

export function say(message) {
  console.log(`\n==> ${message}`);
}

export function die(script, message) {
  console.error(`${script}: ${message}`);
  process.exit(1);
}

export function readVersion() {
  const src = fs.readFileSync(path.join(ROOT_DIR, 'core', 'version', 'version.go'), 'utf8');
  const version = src.match(/^const Version = "([^"]*)"/m)?.[1] ?? '';
  if (!version) die('build', '无法从 core/version/version.go 读取版本号');
  return version;
}

// Reads the optional "--out DIR" flag shared by the release builders.
// Defaults to make's dist/necto-<version>/ directory.
export function releaseOutDir(version, argv = process.argv.slice(2), script = 'build') {
  let out = path.join(ROOT_DIR, 'dist', `necto-${version}`);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out') out = path.resolve(ROOT_DIR, argv[i + 1] ?? die(script, '--out 需要一个参数'));
    else if (arg.startsWith('--out=')) out = path.resolve(ROOT_DIR, arg.slice('--out='.length));
  }
  return out;
}

// Mirrors build-release.sh's Android environment setup: locate the SDK,
// export it for Gradle and keep apps/mobile/android/local.properties in sync.
export function prepareAndroidSdk(script = 'build') {
  const sdk = findAndroidSdk(ROOT_DIR);
  if (!sdk) die(script, '未找到 Android SDK；请设置 ANDROID_HOME');
  process.env.ANDROID_HOME = sdk;
  process.env.ANDROID_SDK_ROOT = sdk;

  const localProps = path.join(ANDROID_DIR, 'local.properties');
  const fromLocal = fs.existsSync(localProps)
    ? (fs
        .readFileSync(localProps, 'utf8')
        .split(/\r?\n/)
        .filter((l) => l.startsWith('sdk.dir='))
        .at(-1)
        ?.slice('sdk.dir='.length) ?? '')
    : '';
  // local.properties may hold a raw Windows path (D:\Android\Sdk) or a
  // Java-properties escaped one (D\:\\Android\\Sdk); accept both when
  // deciding whether the file needs rewriting.
  const normalize = (p) => {
    let s = String(p).trim();
    if (/\\:|\\\\/.test(s)) s = s.replace(/\\(.)/g, '$1');
    return s.replaceAll('\\', '/').replace(/\/+$/, '');
  };
  if (normalize(fromLocal) !== normalize(sdk)) {
    // Forward slashes keep the Java-properties file safe on Windows too.
    fs.writeFileSync(localProps, `sdk.dir=${sdk.replaceAll('\\', '/')}\n`);
  }
  return sdk;
}

// Apps/mobile is an npm-managed React Native project (its own lockfile).
export function ensureMobileDeps(requireRunFn) {
  if (!fs.existsSync(path.join(MOBILE_DIR, 'node_modules'))) {
    say('安装移动端依赖 (npm ci)');
    requireRunFn('npm', ['ci', '--no-audit', '--no-fund'], { cwd: MOBILE_DIR, stdio: 'inherit' });
  }
}

// build-release.sh installs the pnpm workspace before any target; the RN
// bundle step resolves @necto/core-ts through it. Only runs when missing so
// repeated builds stay fast.
export function ensureWorkspaceDeps(requireRunFn) {
  if (!fs.existsSync(path.join(ROOT_DIR, 'node_modules'))) {
    say('同步 workspace 依赖 (pnpm install --frozen-lockfile)');
    requireRunFn('pnpm', ['install', '--frozen-lockfile'], { cwd: ROOT_DIR, stdio: 'inherit' });
  }
}

// Same manifest.json / README.md / SHA256SUMS regeneration as `make`.
export function finalizeRelease(requireRunFn, outDir, version, env = '') {
  say('生成产物清单与校验文件');
  requireRunFn('node', [path.join(ROOT_DIR, 'scripts', 'finalize-release.mjs'), outDir, version, ROOT_DIR, env], {
    stdio: 'inherit',
  });
}

export function gradlewPath() {
  const gradlew = path.join(ANDROID_DIR, IS_WIN ? 'gradlew.bat' : 'gradlew');
  if (!fs.existsSync(gradlew)) die('build', `找不到 Gradle wrapper: ${gradlew}`);
  return gradlew;
}

export function tmpStage(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
