#!/usr/bin/env node
// Regenerate manifest.json, README.md and SHA256SUMS for a flat release dir.
// Usage: node scripts/finalize-release.mjs <out-dir> <version> <repo-root> [dev|prod]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [outArg, version, repoRootArg, envArg] = process.argv.slice(2);
if (!outArg || !version) {
  console.error('usage: node scripts/finalize-release.mjs <out-dir> <version> [repo-root] [dev|prod]');
  process.exit(2);
}
if (envArg && envArg !== 'dev' && envArg !== 'prod') {
  console.error(`finalize-release: unknown environment ${envArg}`);
  process.exit(2);
}
const requestedEnv = envArg || '';
const suffix = requestedEnv === 'dev' ? '-dev' : '';
const outDir = path.resolve(outArg);
const repoDir = path.resolve(repoRootArg || process.cwd());

const matchers = [
  {
    re: /^necto-desktop-(.+?)(?:-(dev))?-windows-(amd64|arm64)\.zip$/,
    target: 'windows',
    format: 'zip',
    platform: (m) => `windows-${m[3]}`,
  },
  {
    re: /^necto-desktop-(.+?)(?:-(dev))?-macos-(arm64|amd64)\.zip$/,
    target: 'macos',
    format: 'zip',
    platform: (m) => `macos-${m[3]}`,
  },
  {
    re: /^necto-mobile-(.+?)(?:-(dev))?-android-(universal)\.apk$/,
    target: 'android',
    format: 'apk',
    platform: (m) => `android-${m[3]}`,
  },
  {
    re: /^necto-nas-(.+)-linux-(amd64|arm64)\.tar\.gz$/,
    target: 'nas',
    format: 'tar.gz',
    platform: (m) => `linux-${m[2]}`,
  },
  {
    re: /^necto-nectod-(.+)-linux-(amd64|arm64)\.tar$/,
    target: 'docker',
    format: 'docker-tar',
    platform: (m) => `linux-${m[2]}`,
  },
];
const targetOrder = ['windows', 'macos', 'android', 'nas', 'docker'];

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const artifacts = [];
for (const name of readdirSync(outDir)) {
  const full = path.join(outDir, name);
  if (!statSync(full).isFile()) continue;
  for (const matcher of matchers) {
    const m = matcher.re.exec(name);
    if (!m || m[1] !== version) continue;
    const environment = matcher.target === 'nas' || matcher.target === 'docker' ? 'any' : m[2] || 'prod';
    if (requestedEnv && environment !== 'any' && environment !== requestedEnv) continue;
    artifacts.push({
      path: name,
      target: matcher.target,
      environment,
      platform: matcher.platform(m),
      format: matcher.format,
      size: statSync(full).size,
      sha256: sha256(full),
    });
    break;
  }
}
if (artifacts.length === 0) {
  console.error(`finalize-release: no Necto ${version} artifacts found in ${outDir}`);
  process.exit(1);
}
artifacts.sort(
  (a, b) =>
    targetOrder.indexOf(a.target) - targetOrder.indexOf(b.target) ||
    a.environment.localeCompare(b.environment) ||
    a.platform.localeCompare(b.platform) ||
    a.path.localeCompare(b.path),
);

let sourceCommit = null;
try {
  sourceCommit = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {
  // Not a git checkout; the manifest simply omits source_commit.
}

const manifest = {
  project: 'Necto',
  version,
  ...(requestedEnv ? { environment: requestedEnv } : {}),
  built_at: new Date().toISOString(),
  build_host: `${os.type()} ${os.release()} ${os.arch()}`,
  ...(sourceCommit ? { source_commit: sourceCommit } : {}),
  artifacts,
};
writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

const labels = {
  windows: 'Windows 桌面',
  macos: 'macOS 桌面',
  android: 'Android',
  nas: 'Linux 服务器',
  docker: 'Linux 服务器 Docker 镜像',
};
const table = artifacts
  .map((a) => `| ${labels[a.target] || a.target} | ${a.environment} | ${a.platform} | \`${a.path}\` |`)
  .join('\n');
const readme = [
  `# Necto ${version}${requestedEnv ? ` (${requestedEnv})` : ''} 构建产物`,
  '',
  '本目录由仓库根目录的 `make`（`scripts/build-release.sh`）生成。所有产物平铺在这一层；端、版本、平台和架构都写在文件名里。',
  '',
  '| 端 | 环境 | 平台 / 架构 | 文件 |',
  '| --- | --- | --- | --- |',
  table,
  '',
  ...(requestedEnv
    ? [
        `Android 与桌面端客户端产物属于 **${requestedEnv}** 环境：Android dev 包名是 \`com.necto.mobile.dev\`，桌面 dev 安装身份是 \`com.necto.app.dev\`（Windows 为 \`necto-desktop-dev.exe\`），与 prod 可以同时安装。服务器端是环境无关的单一程序，端口、数据目录和 mDNS 服务名由部署时的 \`necto.toml\` 配置决定。`,
        '',
      ]
    : []),
  '## 使用',
  '',
  `- **Windows 桌面**：解压 \`necto-desktop-${version}${suffix}-windows-amd64.zip\`，prod 运行 \`necto-desktop.exe\`，dev 运行 \`necto-desktop-dev.exe\`；\`necto.exe\` 是 CLI。需要 WebView2 Runtime。默认数据目录随安装身份为 \`%LOCALAPPDATA%\\necto\` 或 \`%LOCALAPPDATA%\\necto-dev\`，也可以用 \`necto.toml\` 的 \`storage.root\` 指定。`,
  `- **macOS 桌面**：解压 \`necto-desktop-${version}${suffix}-macos-*.zip\`，prod 打开 \`Necto.app\`，dev 打开 \`Necto Dev.app\`；\`necto\` 是 CLI。应用为 ad-hoc 签名，首次打开需右键 → 打开。`,
  `- **Android**：\`adb install -r necto-mobile-${version}${suffix}-android-universal.apk\`，或拷到手机安装。dev 包名是 \`com.necto.mobile.dev\`，prod 是 \`com.necto.mobile\`，可同时安装。未配置 \`apps/mobile/android/keystore.properties\` 时 release 使用 debug keystore 签名（非商店发布签名）；配置后可用独立 release key。minSdk 24，含 arm64-v8a / armeabi-v7a / x86_64 / x86 四个 ABI。`,
  `- **Linux 服务器**：\`tar -xzf necto-nas-${version}-linux-<amd64|arm64>.tar.gz\`。包内平铺 \`nectod\`、\`necto\`、\`necto.example.toml\`、\`necto.service\`；按机器架构选用。服务器不区分构建环境，部署时在 \`necto.toml\` 中配置 \`storage.root\`、端口和可选的 \`network.mdns_service\`。`,
  `- **Linux 服务器 Docker 镜像**：\`docker load -i necto-nectod-${version}-linux-<amd64|arm64>.tar\`（镜像名 \`necto-nectod:${version}\`）。镜像基于 scratch，入口为 \`/nectod\`、CLI 为 \`/necto\`、健康检查为 \`/usr/local/bin/necto-health\`，容器内没有 shell。`,
  '',
  '## 校验',
  '',
  '```sh',
  'shasum -a 256 -c SHA256SUMS   # macOS',
  'sha256sum -c SHA256SUMS       # Linux',
  '```',
  '',
  '`manifest.json` 记录构建时间、来源 commit、文件大小和每个产物的 SHA-256。',
  '',
].join('\n');
writeFileSync(path.join(outDir, 'README.md'), readme);

const checksumFiles = [...artifacts.map((a) => a.path), 'manifest.json', 'README.md'];
const checksumLines = checksumFiles
  .filter((name) => existsSync(path.join(outDir, name)))
  .map((name) => `${sha256(path.join(outDir, name))}  ${name}`);
writeFileSync(path.join(outDir, 'SHA256SUMS'), `${checksumLines.join('\n')}\n`);

console.log(`  ${artifacts.length} 个产物 -> ${outDir}`);
for (const a of artifacts) console.log(`  ${a.path} (${a.target}/${a.platform})`);
