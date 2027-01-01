#!/usr/bin/env node
// Build Necto's Android universal release APK, matching `make android`:
// QUIC native libraries + Gradle assembleRelease; the APK lands in
// dist/necto-<version>/necto-mobile-<version>-android-universal.apk and the
// directory is finalized (manifest.json / README / SHA256SUMS).
//
//   node scripts/build-android-release.mjs [--env dev|prod] [--out DIR]
//
// For the wireless debug APK instead, run scripts/build-android-debug.mjs
// (`pnpm build:mobile:debug`).
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import {
  ANDROID_DIR,
  ROOT_DIR,
  buildQuicBridge,
  commandExists,
  die,
  ensureMobileDeps,
  envSuffix,
  extractEnvironment,
  finalizeRelease,
  gradlewPath,
  prepareAndroidSdk,
  readVersion,
  releaseOutDir,
  requireRun,
  say,
} from './lib-build.mjs';

const SCRIPT = 'build-android-release';
const version = readVersion();
const { env, argv } = extractEnvironment(process.argv.slice(2), SCRIPT, 'prod');
const flavor = env === 'dev' ? 'Dev' : 'Prod';

for (const [tool, hint] of [
  ['go', '请安装 Go 1.23+'],
  ['node', '请安装 Node.js 22+'],
  ['java', '请安装 JDK 17'],
  ['npm', '请安装 npm（随 Node.js 提供）'],
  ['pnpm', '请安装 pnpm 11（corepack enable）'],
]) {
  if (!commandExists(tool)) die(SCRIPT, `找不到 ${tool}：${hint}`);
}

prepareAndroidSdk(SCRIPT);
ensureMobileDeps(requireRun);

say('构建 Android QUIC 桥（arm64-v8a、armeabi-v7a、x86_64、x86）');
buildQuicBridge({ rootDir: ROOT_DIR, sdk: process.env.ANDROID_HOME });

say(`Gradle assemble${flavor}Release (${env})`);
requireRun(gradlewPath(), [`assemble${flavor}Release`, '--console=plain'], {
  cwd: ANDROID_DIR,
  stdio: 'inherit',
});

const src = path.join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', env, 'release', `app-${env}-release.apk`);
if (!fs.existsSync(src)) die(SCRIPT, `Gradle 未生成 APK: ${src}`);

const outDir = releaseOutDir(version, argv, SCRIPT);
fs.mkdirSync(outDir, { recursive: true });
const name = `necto-mobile-${version}${envSuffix(env)}-android-universal.apk`;
fs.copyFileSync(src, path.join(outDir, name));
console.log(`    -> ${path.join(outDir, name)}`);

finalizeRelease(requireRun, outDir, version, env);
