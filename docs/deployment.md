# 构建、发布与服务器部署

> 适用版本：`0.1.0-dev.1`。本文覆盖客户端/服务器构建、dev/prod 安装身份、容器与裸机部署、升级与发布流程。运行参数见 [runtime.md](./runtime.md)，测试见 [testing.md](./testing.md)。

## 1. 前置环境

- Go 1.23.5+（`go.mod` 当前要求）。
- Node.js 22+、pnpm 11.10（根工作区）；移动端还使用 `apps/mobile/package-lock.json` 的 npm 依赖。
- `zip`（桌面发行包）。
- 桌面端：与 `go.mod` 一致的 Wails CLI（发行脚本可自动安装到 `.cache/tools`）、WebView2 Runtime（Windows）。
- Android：JDK 17、Android SDK platform 35 / build-tools 35、NDK 26.1；QUIC 原生库由 `apps/mobile/scripts/build-quicbridge.sh` 或 `.mjs` 构建，产物不入库。
- Docker 构建需要可用的 Docker；发行 Docker 镜像的可选目标未安装 Docker 时会跳过并提示。

`make` 与 `scripts/build-release.sh` 的发行构建只在 macOS、Linux 或 WSL 中运行；原生 Windows 上不能执行 `make` 的发行构建，应改用 WSL，或使用支持当前宿主的 npm 单端脚本（例如 Windows 上的 `pnpm build:desktop`、`pnpm build:admin`）。

## 2. 开发运行

在仓库根目录：

```sh
pnpm install
pnpm dev:admin          # Vite，监听 127.0.0.1:5173；代理 /api 与 /ws/v1
pnpm dev:admin:server   # go run ./cmd/nectod
pnpm dev:desktop        # 当前宿主桌面的 wails dev（dev 安装身份）
pnpm dev:mobile         # Android Metro，0.0.0.0:8081，供无线调试 APK 连接
```

注意：`nectod` 的代码默认 `web.enabled=false`。`pnpm dev:admin:server` 不会替你生成打开 Web 的配置；要让 Vite 的代理可用，需要先准备一份 `[web] enabled = true` 的 `necto.toml` 并用 `--config` / `NECTO_CONFIG` 指定，或临时给启动命令加 `--web-dir` 的同时打开配置。

单独启动服务器：

```sh
go build -o bin/nectod ./cmd/nectod
go build -o bin/necto ./cmd/necto
cp deploy/necto.example.toml necto.toml
# 修改 storage.root 等配置；示例中 web.enabled=true，代码默认 false
./bin/nectod --config necto.toml
```

`necto admin add` 的密码从终端或标准输入读取，不能作为命令行参数；首次启动不会自动建管理员账号。

## 3. 发行构建入口与产物

根目录 `make` 默认构建五类产物（Windows 桌面、macOS 桌面、Android、Linux NAS 包、Docker 镜像）：

| 命令                     | 构建内容                                                   |
| ------------------------ | ---------------------------------------------------------- |
| `make` / `make ENV=prod` | 全部目标，客户端默认 prod                                  |
| `make ENV=dev`           | 桌面端与 Android 的 dev 身份；服务器仍是同一份环境无关产物 |
| `make windows`           | Windows 桌面 zip（Windows/Linux 宿主可交叉构建）           |
| `make macos`             | macOS 桌面 zip（仅 macOS 宿主）                            |
| `make android`           | Android universal release APK                              |
| `make nas`               | Linux/amd64 + arm64 服务器包，**同时**构建 Docker 镜像     |
| `make docker`            | 仅 Docker 镜像 tar                                         |
| `make android-debug`     | 无线调试 APK（默认 dev 身份，Metro 地址写入 APK）          |

常用变量与脚本选项：

```sh
make OUT=dist/nightly
make ENV=dev
make macos NECTO_MACOS_ARCH=arm64

scripts/build-release.sh --targets windows,macos,android,nas,docker \
  --env prod --out dist/necto-0.1.0-dev.1
```

等价或补充的 npm 脚本（在支持的宿主上）：

```sh
pnpm build:admin          # 管理台 SPA
pnpm build:desktop        # 当前宿主对应桌面发行包（prod）
pnpm build:desktop:dev    # 桌面 dev 身份
pnpm build:mobile         # Android release APK（prod）
pnpm build:mobile:dev     # Android dev 身份
pnpm build:mobile:debug   # 无线调试 APK（默认 dev）
pnpm build:mobile:debug:prod
```

发行产物平铺到 `dist/necto-<version>/`，并生成 `manifest.json`、`README.md`、`SHA256SUMS`。主要文件名：

- 桌面：`necto-desktop-<version>-windows-amd64.zip`、`necto-desktop-<version>-macos-<arm64|amd64>.zip`
- Android：`necto-mobile-<version>-android-universal.apk`（dev 为 `-dev` 版本）
- NAS：`necto-nas-<version>-linux-<amd64|arm64>.tar.gz`
- Docker：`necto-nectod-<version>-linux-<amd64|arm64>.tar`，镜像名 `necto-nectod:<version>`
- 服务器包内含 `nectod`、`necto`、`necto-health`、示例配置与 systemd unit

版本号来自 `core/version/version.go`（当前 `0.1.0-dev.1`）；Android 的 `versionName` 目前仍是 `1.0`/`-dev`，与 Go 版本不一致，发布前需要人工核对。AGP/Gradle 生成的独立 versionCode/versionName 也要按发布策略检查。

## 4. dev / prod 安装身份

桌面端与 Android 用 dev/prod 形成两套可并存的安装身份；服务器与环境无关。

| 项目                         | prod                          | dev                                   |
| ---------------------------- | ----------------------------- | ------------------------------------- |
| Android applicationId / 名称 | `com.necto.mobile` / `Necto`  | `com.necto.mobile.dev` / `Necto Dev`  |
| Android 产物任务             | `prodDebug` / `prodRelease`   | `devDebug` / `devRelease`             |
| macOS bundle id / 名称       | `com.necto.app` / `Necto`     | `com.necto.app.dev` / `Necto Dev`     |
| Windows 程序 / 名称          | `necto-desktop.exe` / `Necto` | `necto-desktop-dev.exe` / `Necto Dev` |
| 桌面默认配置/数据目录名      | `necto`                       | `necto-dev`                           |
| 默认 mDNS 服务名             | `_necto._udp`                 | `_necto-dev._udp`                     |

- 桌面端：`--env dev` 在构建时写入 Wails 二进制的安装身份（`-X .../core/install.Variant=dev`）；默认配置与数据根、单实例锁、自启动项都按身份/数据根区分。`necto.toml` 仍可覆盖数据目录、端口和 mDNS 服务名。
- Android：dev/prod 是 Gradle product flavor，包名、应用名、默认 mDNS 名和原生存储状态都随 applicationId 隔离。release 未配置 `apps/mobile/android/keystore.properties` 时会回退到仓库内 debug keystore；配置独立 keystore 后 `devRelease`/`prodRelease` 使用该 key。debug/release 在同一环境内共用包名，但签名不同时不能互相覆盖安装。
- 服务器：`nectod`/`necto`/`necto-health` 是环境无关的单一产物；需要同时运行 dev 和 prod 时，用不同配置文件、数据目录和端口分别启动，并让管理台健康检查指向正确的 `web.bind`。
- 发现：服务器默认广播 `_necto._udp`；dev 部署要在 `[network] mdns_service = "_necto-dev._udp"` 才能被 dev 客户端发现。配对协议本身不区分环境。
- 无线调试 APK 默认环境为 dev，使用 debug keystore、不内嵌 JS bundle，需要同时运行 Metro；可用 `NECTO_METRO_HOST` 或 `--host` 指定默认地址。

macOS 发行包使用 ad-hoc 签名（不是 Apple Developer 签名/公证）；Android 默认 release 也可能使用 debug 签名。这些产物不是应用商店签名包。

## 5. 服务器部署

### 5.1 裸机 / systemd

推荐目录与账户：

```sh
sudo useradd --system --home /var/lib/necto --shell /usr/sbin/nologin necto
sudo install -d -m 700 -o necto -g necto /var/lib/necto
sudo install -d -m 755 /etc/necto
sudo install -m 600 -o necto -g necto deploy/necto.example.toml /etc/necto/necto.toml
sudo -u necto necto --config /etc/necto/necto.toml admin add admin
sudo systemctl enable --now necto
```

`deploy/necto.service` 的 `ExecStart` 为 `/usr/local/bin/nectod --config /etc/necto/necto.toml`，设置 `NECTO_CONFIG`，限制 `ProtectSystem=strict`、`ProtectHome=true`，只允许写 `/var/lib/necto`。若使用自定义数据目录，需要同步修改 `ReadWritePaths` 和 unit 中的路径。`necto admin` 要与守护进程使用同一配置、同一 `storage.root` 和同样的运行用户，以打开同一 `hub.db`。

默认监听：

- UDP `network.listen_port`（4433）用于 QUIC；
- 启用 Web 时，TCP `web.bind`（默认 `127.0.0.1:8080`）用于管理台与 `/ws/v1`；
- 客户端之间的局域网 mDNS 临时 QUIC 端口不属于服务器固定端口。

对外提供管理台或 WSS 时，应前置 TLS 反向代理或限制在受控网络内；不要在公网直接暴露明文 HTTP。QUIC 需要放行对应 UDP 端口，且若反向代理 TCP WSS，要保留 WebSocket Upgrade 与足够大的消息体。

### 5.2 Docker Compose

仓库自带两种路径：

1. `deploy/docker/compose.yaml` 从源码构建 `necto-nectod:local`（Dockerfile 为多阶段：Node 构建管理台、Go 构建二进制、Alpine 运行时），默认只把管理台映射到主机 `127.0.0.1:8080`，UDP 4433 映射，数据卷 `necto-data:/var/lib/necto`。
2. `necto-nectod:<version>-linux-<arch>.tar` 是发布脚本生成的 `scratch` 运行时镜像（`deploy/docker/Dockerfile.release`，无 shell），内含 `/nectod`、`/necto`、健康检查、配置和数据目录。导入后：
   ```sh
   docker load -i necto-nectod-0.1.0-dev.1-linux-amd64.tar
   docker run -d --name necto-nectod \
     -p 127.0.0.1:8080:8080 -p 4433:4433/udp \
     -v necto-data:/var/lib/necto necto-nectod:0.1.0-dev.1
   ```
   容器内没有 shell 时，通过 `docker exec <container> /necto ...` 执行 CLI（镜像工作目录/入口与配置路径见 `Dockerfile.release`）。

首次创建管理员：

```sh
docker compose -f deploy/docker/compose.yaml exec nectod \
  necto --config /etc/necto/necto.toml admin add admin
curl http://127.0.0.1:8080/healthz
```

### 5.3 UGOS Pro

`deploy/ugreen/compose.yaml` 是绿联 UGOS Pro 的服务器示例：在 Docker 项目中导入匹配架构的 `necto-nectod-<version>-linux-<arch>.tar`，项目挂载命名卷到 `/var/lib/necto`，映射 8080/TCP 与 4433/UDP。当前示例注释/镜像仍写 `0.1.0-dev`，与 `0.1.0-dev.1` 产物不一致；部署时应按实际导入的镜像 tag 修改 `image:`，不要直接假定示例版本等于当前版本。UGOS 上如需对外访问，同样要通过反向代理或受控网络保护管理台与 WSS。

## 6. 升级、备份与数据库迁移

升级前备份整个 `storage.root`（至少包含 `necto.db`、`hub.db`、`keys.db`、`master.key`、`chunks/` 与必要的 `necto.toml`）。`master.key` 丢失会导致现有身份/组密钥无法解密；`keys.db` 与它必须一起保存。

三个 SQLite 库使用版本化 SQL 迁移，当前均为 `v1` 初始 schema；启动时会自动应用 `user_version` 之后尚未执行的迁移。`necto.db`、`hub.db`、`keys.db` 的版本高于当前二进制支持的最高版本时会拒绝打开；此时应恢复备份或使用匹配版本的程序。重新初始化 `keys.db` 会丢失本机设备身份与组密钥，需要重新配对。

恢复时应连同数据库与 CAS 一起恢复；只恢复数据库而缺 CAS 会造成文件块缺失，只恢复 CAS 而缺数据库会留下无法归属的块。数据库与文件块之间没有跨介质事务。

## 7. 发布流程

版本在 `core/version/version.go` 维护；发布 tag 必须为 `v<version>`（当前示例 `v0.1.0-dev.1`）：

```sh
git tag v0.1.0-dev.1
git push origin v0.1.0-dev.1
```

`.github/workflows/release.yml` 由 `v*` tag 触发：

1. 校验 tag 与 `core/version` 一致；版本含 `-` 自动标为 prerelease；
2. macOS runner 构建 Windows/macOS 桌面包；
3. Ubuntu 使用 JDK 17、Android SDK 35、NDK 26.1 构建 Android；
4. Ubuntu 使用 QEMU/buildx 构建 linux/amd64 与 linux/arm64 服务器包和 Docker 镜像；
5. 汇总产物，生成 `manifest.json`、`SHA256SUMS`、`README.md`，用 `.github/RELEASE_NOTES.md` 与 GitHub 自动生成记录拼装发布说明，创建或更新 release。

发布工作流不做应用商店签名/公证；macOS 仅 ad-hoc，Android 未配置独立 keystore 时用 debug 签名。CI 测试（`.github/workflows/test.yml`）不运行浏览器 E2E，也不运行所有平台专用测试；发布前见 [testing.md](./testing.md)。

## 8. 实现索引

- 构建与发布：`Makefile`、`scripts/`、`package.json`、`.github/workflows/`
- 安装身份：`core/install/install.go`、`apps/mobile/android/app/build.gradle`、`scripts/build-desktop.mjs`
- 部署样例：`deploy/necto.example.toml`、`deploy/necto.service`、`deploy/docker/`、`deploy/ugreen/`
- 版本：`core/version/version.go`
