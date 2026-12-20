#!/usr/bin/env node
// Regenerate manifest.json, README.md and SHA256SUMS for a flat release dir.
// Usage: node scripts/finalize-release.mjs <out-dir> <version> <repo-root>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [outArg, version, repoRootArg] = process.argv.slice(2);
if (!outArg || !version) {
  console.error('usage: node scripts/finalize-release.mjs <out-dir> <version> [repo-root]');
  process.exit(2);
}
const outDir = path.resolve(outArg);
const repoDir = path.resolve(repoRootArg || process.cwd());

const matchers = [
  { re: /^necto-desktop-(.+)-windows-(amd64|arm64)\.zip$/, target: 'windows', format: 'zip', platform: (m) => `windows-${m[2]}` },
  { re: /^necto-desktop-(.+)-macos-(arm64|amd64)\.zip$/, target: 'macos', format: 'zip', platform: (m) => `macos-${m[2]}` },
  { re: /^necto-mobile-(.+)-android-(universal)\.apk$/, target: 'android', format: 'apk', platform: (m) => `android-${m[2]}` },
  { re: /^necto-nas-(.+)-linux-(amd64|arm64)\.tar\.gz$/, target: 'nas', format: 'tar.gz', platform: (m) => `linux-${m[2]}` },
  { re: /^necto-nectod-(.+)-linux-(amd64|arm64)\.tar$/, target: 'docker', format: 'docker-tar', platform: (m) => `linux-${m[2]}` },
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
    artifacts.push({
      path: name,
      target: matcher.target,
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
artifacts.sort((a, b) =>
  targetOrder.indexOf(a.target) - targetOrder.indexOf(b.target) ||
  a.platform.localeCompare(b.platform) ||
  a.path.localeCompare(b.path));

let sourceCommit = null;
try {
  sourceCommit = execFileSync('git', ['-C', repoDir, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
} catch {
  // Not a git checkout; the manifest simply omits source_commit.
}

const manifest = {
  project: 'Necto',
  version,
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
  .map((a) => `| ${labels[a.target] || a.target} | ${a.platform} | \`${a.path}\` |`)
  .join('\n');
const readme = [
  `# Necto ${version} 构建产物`,
  '',
  '本目录由仓库根目录的 `make`（`scripts/build-release.sh`）生成。所有产物平铺在这一层；端、版本、平台和架构都写在文件名里。',
  '',
  '| 端 | 平台 / 架构 | 文件 |',
  '| --- | --- | --- |',
  table,
  '',
  '## 使用',
  '',
  `- **Windows 桌面**：解压 \`necto-desktop-${version}-windows-amd64.zip\`，运行 \`necto-desktop.exe\`；\`necto.exe\` 是 CLI。需要 WebView2 Runtime。`,
  `- **macOS 桌面**：解压 \`necto-desktop-${version}-macos-*.zip\`，打开 \`Necto.app\`；\`necto\` 是 CLI。应用为 ad-hoc 签名，首次打开需右键 → 打开。`,
  `- **Android**：\`adb install -r necto-mobile-${version}-android-universal.apk\`，或拷到手机安装。这是 debug keystore 签名的 release 包（非商店发布签名），minSdk 24，含 arm64-v8a / armeabi-v7a / x86_64 / x86 四个 ABI。`,
  `- **Linux 服务器**：\`tar -xzf necto-nas-${version}-linux-<amd64|arm64>.tar.gz\`。包内平铺 \`nectod\`、\`necto\`、\`necto.example.toml\`、\`necto.service\`；按机器架构选用。`,
  `- **Linux 服务器 Docker 镜像**：\`docker load -i necto-nectod-${version}-linux-<amd64|arm64>.tar\`，然后使用 \`deploy/ugreen/compose.yaml\`（镜像名 \`necto-nectod:${version}\`）。镜像基于 scratch，入口为 \`/nectod\`、CLI 为 \`/necto\`、健康检查为 \`/usr/local/bin/necto-health\`，容器内没有 shell。`,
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
