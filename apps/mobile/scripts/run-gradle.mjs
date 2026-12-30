#!/usr/bin/env node
// Cross-platform wrapper around the Android Gradle wrapper (./gradlew on
// POSIX; on Windows Node forbids spawning .bat directly — CVE-2024-27980 —
// so it runs through cmd.exe with quoted arguments).
//
//   node scripts/run-gradle.mjs <gradle args...>
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const IS_WIN = process.platform === 'win32';
const ANDROID_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'android');
const gradlew = path.join(ANDROID_DIR, IS_WIN ? 'gradlew.bat' : 'gradlew');
const args = process.argv.slice(2);

function cmdQuote(arg) {
  const s = String(arg);
  if (/["^&|<>()%!]/.test(s)) {
    console.error(`run-gradle: 参数包含 cmd.exe 特殊字符，无法安全执行: ${s}`);
    process.exit(1);
  }
  return /\s/.test(s) ? `"${s}"` : s;
}

const spawn = IS_WIN
  ? spawnSync([gradlew, ...args].map(cmdQuote).join(' '), {
      shell: true,
      windowsHide: true,
      cwd: ANDROID_DIR,
      stdio: 'inherit',
    })
  : spawnSync(gradlew, args, { cwd: ANDROID_DIR, stdio: 'inherit' });

if (spawn.error) {
  console.error(`run-gradle: cannot execute ${gradlew}: ${spawn.error.message}`);
  process.exit(1);
}
process.exit(spawn.status ?? 1);
