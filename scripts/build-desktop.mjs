#!/usr/bin/env node
// Build the desktop deliverable for the current host, matching `make windows`
// (also run on Linux, which cross-builds the Windows zip like the Makefile)
// or `make macos`: the Wails app plus the `necto` CLI, zipped into
// dist/necto-<version>/, then finalized (manifest.json / README / SHA256SUMS).
//
//   node scripts/build-desktop.mjs [--env dev|prod] [--out DIR]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

import {
  DESKTOP_DIR,
  IS_WIN,
  ROOT_DIR,
  commandExists,
  die,
  ensureWorkspaceDeps,
  envSuffix,
  extractEnvironment,
  finalizeRelease,
  installLdflags,
  readVersion,
  releaseOutDir,
  requireRun,
  say,
  tmpStage,
} from './lib-build.mjs';
import { ensureWails } from './run-wails.mjs';

const SCRIPT = 'build-desktop';
const version = readVersion();
const { env, argv } = extractEnvironment(process.argv.slice(2), SCRIPT, 'prod');

// Same platform selection as build-release.sh: Windows/Linux build the
// Windows amd64 zip; macOS builds the host arch (NECTO_MACOS_ARCH overrides).
let osName = 'windows';
let arch = 'amd64';
if (process.platform === 'darwin') {
  osName = 'macos';
  const want = process.env.NECTO_MACOS_ARCH || os.arch();
  if (want === 'arm64') arch = 'arm64';
  else if (want === 'x86_64' || want === 'amd64' || want === 'x64') arch = 'amd64';
  else die(SCRIPT, `不支持的 macOS 架构: ${want}（可选 arm64、amd64）`);
} else if (IS_WIN || process.platform === 'linux') {
  // ok: windows/amd64
} else {
  die(SCRIPT, `不支持的宿主系统 ${process.platform}（macOS/Linux/Windows）`);
}

ensureWorkspaceDeps(requireRun);

const goos = osName === 'macos' ? 'darwin' : 'windows';
const wails = ensureWails();
const wailsOut = env === 'dev' ? 'necto-desktop-dev' : 'necto-desktop';
say(`构建 ${osName === 'macos' ? 'macOS' : 'Windows'} 桌面 (${goos}/${arch})`);
requireRun(
  wails,
  [
    'build',
    '-platform',
    `${goos}/${arch}`,
    '-clean',
    '-skipbindings',
    '-trimpath',
    '-o',
    wailsOut,
    '-ldflags',
    installLdflags(env),
  ],
  {
    cwd: DESKTOP_DIR,
    stdio: 'inherit',
  },
);

const appSrc =
  osName === 'macos'
    ? path.join(DESKTOP_DIR, 'build', 'bin', 'Necto.app')
    : [
        path.join(DESKTOP_DIR, 'build', 'bin', `${wailsOut}.exe`),
        path.join(DESKTOP_DIR, 'build', 'bin', wailsOut),
      ].find(fs.existsSync);
if (!appSrc || !fs.existsSync(appSrc)) die(SCRIPT, `Wails 未生成 ${wailsOut}`);

const stage = tmpStage('necto-desktop-');
try {
  if (osName === 'macos') {
    const appName = env === 'dev' ? 'Necto Dev.app' : 'Necto.app';
    const appBundle = path.join(stage, appName);
    fs.cpSync(appSrc, appBundle, { recursive: true });
    const infoPlist = path.join(appBundle, 'Contents', 'Info.plist');
    const bundleID = env === 'dev' ? 'com.necto.app.dev' : 'com.necto.app';
    if (commandExists('plutil')) {
      requireRun('plutil', ['-replace', 'CFBundleIdentifier', '-string', bundleID, infoPlist], { stdio: 'inherit' });
      requireRun('plutil', ['-replace', 'CFBundleName', '-string', env === 'dev' ? 'Necto Dev' : 'Necto', infoPlist], {
        stdio: 'inherit',
      });
      requireRun(
        'plutil',
        ['-replace', 'CFBundleDisplayName', '-string', env === 'dev' ? 'Necto Dev' : 'Necto', infoPlist],
        { stdio: 'inherit' },
      );
    }
    if (commandExists('codesign')) {
      say('macOS ad-hoc 签名');
      requireRun('codesign', ['--force', '--deep', '--sign', '-', '--identifier', bundleID, appBundle], {
        stdio: 'inherit',
      });
      requireRun('codesign', ['--verify', '--deep', '--strict', appBundle], { stdio: 'inherit' });
    }
  } else {
    fs.copyFileSync(appSrc, path.join(stage, `${wailsOut}.exe`));
  }

  say(`构建配套 CLI (necto, ${goos}/${arch})`);
  // `-ldflags=-s -w` stays one argument so the Windows shell path quotes it.
  requireRun(
    'go',
    [
      'build',
      '-trimpath',
      '-ldflags=-s -w',
      '-o',
      path.join(stage, goos === 'windows' ? 'necto.exe' : 'necto'),
      './cmd/necto',
    ],
    {
      cwd: ROOT_DIR,
      stdio: 'inherit',
      env: { ...process.env, CGO_ENABLED: '0', GOOS: goos, GOARCH: arch },
    },
  );

  const outDir = releaseOutDir(version, argv, SCRIPT);
  fs.mkdirSync(outDir, { recursive: true });
  const name = `necto-desktop-${version}${envSuffix(env)}-${osName}-${arch}.zip`;
  const zipPath = path.join(outDir, name);
  fs.rmSync(zipPath, { force: true });

  const appName = env === 'dev' ? 'Necto Dev.app' : 'Necto.app';
  const entries = osName === 'macos' ? [appName, 'necto'] : [`${wailsOut}.exe`, 'necto.exe'];
  say(`打包 ${name}`);
  if (IS_WIN) {
    // Windows 10+ ships bsdtar, which writes real .zip archives with -a.
    requireRun('tar', ['-a', '-cf', zipPath, ...entries], { cwd: stage, stdio: 'inherit' });
  } else {
    if (!commandExists('zip')) die(SCRIPT, '请安装 zip');
    const flags = osName === 'macos' ? ['-qry', '-X'] : ['-q', '-X'];
    requireRun('zip', [...flags, zipPath, ...entries], {
      cwd: stage,
      stdio: 'inherit',
      env: osName === 'macos' ? { ...process.env, COPYFILE_DISABLE: '1' } : process.env,
    });
  }
  console.log(`    -> ${zipPath}`);

  finalizeRelease(requireRun, outDir, version, env);
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
