#!/usr/bin/env node
// Resolve the Wails CLI version pinned in go.mod — a port of build-release.sh's
// resolve_wails — and run it inside apps/desktop.
//
//   node scripts/run-wails.mjs dev                                # wails dev
//   node scripts/run-wails.mjs build -platform windows/amd64 ...  # wails build
//
// Search order: NECTO_WAILS, .cache/tools/bin/wails(.exe), PATH. When none
// matches go.mod, the pinned version is installed with `go install` into
// .cache/tools (once).
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  DESKTOP_DIR,
  IS_WIN,
  ROOT_DIR,
  commandExists,
  die,
  extractEnvironment,
  installLdflags,
  requireRun,
  run,
  resolveCommand,
  say,
} from './lib-build.mjs';

function wailsVersionWanted() {
  const gomod = fs.readFileSync(path.join(ROOT_DIR, 'go.mod'), 'utf8');
  const want = gomod.match(/^\s*github\.com\/wailsapp\/wails\/v2\s+(v\S+)/m)?.[1] ?? '';
  if (!want) die('run-wails', 'go.mod 中没有 github.com/wailsapp/wails/v2 的版本');
  return want;
}

function wailsVersionOf(bin) {
  const r = run(bin, ['version'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  return `${r.stdout ?? ''}${r.stderr ?? ''}`.match(/v\d+(?:\.\d+)+/)?.[0] ?? '';
}

export function ensureWails() {
  const want = wailsVersionWanted();
  const localBin = path.join(ROOT_DIR, '.cache', 'tools', 'bin', IS_WIN ? 'wails.exe' : 'wails');
  const candidates = [
    process.env.NECTO_WAILS,
    fs.existsSync(localBin) ? localBin : '',
    // Resolve to the real exe: spawning it without a cmd.exe wrapper keeps
    // first-Ctrl+C teardown of `pnpm dev:desktop` clean on Windows.
    commandExists('wails') ? resolveCommand(IS_WIN ? 'wails.exe' : 'wails') || resolveCommand('wails') : '',
  ];
  for (const candidate of candidates) {
    if (candidate && wailsVersionOf(candidate) === want) return candidate;
  }
  say(`本机没有与 go.mod 匹配的 Wails CLI ${want}，安装到 .cache/tools（只需一次）`);
  if (!commandExists('go')) die('run-wails', '请安装 Go 1.23+');
  fs.mkdirSync(path.dirname(localBin), { recursive: true });
  requireRun('go', ['install', `github.com/wailsapp/wails/v2/cmd/wails@${want}`], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
    env: { ...process.env, GOBIN: path.dirname(localBin) },
  });
  if (wailsVersionOf(localBin) !== want) {
    die(
      'run-wails',
      `Wails CLI 安装后版本仍不匹配（期望 ${want}）；请手动执行: go install github.com/wailsapp/wails/v2/cmd/wails@${want}`,
    );
  }
  return localBin;
}

export function runWails(args, opts = {}) {
  return requireRun(ensureWails(), args, { cwd: DESKTOP_DIR, stdio: 'inherit', ...opts });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const rawArgs = process.argv.slice(2);
  const subcommand = rawArgs[0];
  const { env, argv } = extractEnvironment(rawArgs, 'run-wails', subcommand === 'dev' ? 'dev' : 'prod');
  if ((subcommand === 'dev' || subcommand === 'build') && !argv.includes('-ldflags')) {
    argv.push('-ldflags', installLdflags(env));
  }
  runWails(argv);
}
