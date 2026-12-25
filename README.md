<div align="center">

<img src="assets/app-icon.png" width="88" alt="Necto 图标">

# Necto · 结绳

**把设备系成一个结。**

自托管、端到端加密的跨设备剪贴板与文件总线

`Windows` · `macOS` · `Android` · `Linux / Docker 服务器`

</div>

---

Necto 让 Windows、macOS、Android 和一台常驻服务器（NAS、电脑、VPS 或 Docker 都可以）组成一个共享设备网络；同一局域网内的设备还可以不经过服务器，两两建立独立的局域网直连：

- 在一台设备上复制，另一台就能直接粘贴——文本、HTML、RTF、图片都支持；
- 文件拖进来就发送，支持分块、断点续传、进度、取消与重试；
- 文件夹可以多端双向同步或单向备份，覆盖或删除前会留下版本和回收站；
- 共享设备网络里设备离线也不丢：服务器先收下密文，等设备上线再补送。离线队列默认保留 7 天、每台设备最多 2000 条未投递消息，可在管理台「队列设置」或 `necto.toml` 中调整；局域网直连没有服务器，由发送端的持久队列重试到 TTL 过期。
- 一台设备可以同时加入一个共享设备网络和多个局域网直连；复制或发送时自动发给每个可用的网络，不需要选择目标设备。

不同于「两端必须同时在线」的即时传输，Necto 把内容先放到你自己的常驻节点，谁上线谁取。服务器只负责会合、中继、存储转发和内容寻址存储，看不到明文。

> 当前版本 `0.1.0-dev.1`。主线功能已经可用，项目仍在活跃开发；尚未完成的内容见[待办事项](#待办事项)。

## 界面预览

[![Necto 桌面端总览](assets/screenshots/overview.png)](assets/screenshots/overview.png)

| 主动发送 | 历史 · 剪贴板 |
|:---:|:---:|
| [![主动发送](assets/screenshots/send.png)](assets/screenshots/send.png) | [![剪贴板历史](assets/screenshots/history.png)](assets/screenshots/history.png) |
| **历史 · 文件** | **设备与配对** |
| [![文件历史](assets/screenshots/files.png)](assets/screenshots/files.png) | [![设备与配对](assets/screenshots/devices.png)](assets/screenshots/devices.png) |
| **文件夹同步** | **设置** |
| [![文件夹同步](assets/screenshots/folders.png)](assets/screenshots/folders.png) | [![设置](assets/screenshots/settings.png)](assets/screenshots/settings.png) |
| **管理台 · 总览** | **管理台 · 队列** |
| [![管理台总览](assets/screenshots/admin-overview.png)](assets/screenshots/admin-overview.png) | [![管理台队列](assets/screenshots/admin-queue.png)](assets/screenshots/admin-queue.png) |

> 界面截图使用演示数据，展示了当前桌面端与管理台的界面。点击图片可以查看原尺寸。

## 功能

### 剪贴板同步

- 文本、HTML、RTF、PNG 图片的采集与应用；接收端不支持 HTML 时会降级为文本，并在历史中显示「已降级」；PNG / RTF 等不支持时明确标为「已跳过」。
- Windows 与 macOS 自动监听剪贴板变化并写回；Android 受系统限制采用手动触发（分享菜单、快捷设置磁贴、主动发送页）。进入已配对的 Android App 时会在前台检查当前剪贴板，若内容不在最近的剪贴板历史中，则弹窗提示一键同步；选择「暂不同步」后，本机会记住该内容指纹，之后不再弹窗。
- 文件与大于 256 KiB 的富内容走文件通道，不塞进剪贴板消息；复制文件列表时只先发送描述符，真正粘贴时再按需拉取。
- 一次复制产生一个带 `origin_id` 的 item；跨设备按 `(origin_device, origin_id)` 幂等合并，多个网络的副本只补组来源、不重复应用。来源设备 + 序号只做组内回环窗口；同一文本复制两次是两个 item。
- 剪贴板历史与检索：FTS5 全文搜索（≥3 个字符走 trigram，1–2 个字符退化为子串），按类型、来源设备、时间筛选，排除敏感内容，仅看置顶。
- 置顶与删除按 item 级状态同步：同一 `action_id` 只应用一次，`lamport` 决定先后、删除压过迟到的置顶；发往该 item 出现过的每个网络。桌面快捷键 `Ctrl/⌘ + 1…9` 把置顶条目放回系统剪贴板。清空未置顶和自动清理只作用于本机。
- 敏感内容：尊重 macOS / Windows / Android 的系统敏感标记（不读取、不入库、不发送）；另外对密码字段、私钥块、token 前缀、高熵字符串做启发式识别，命中后标为「敏感 · 仅本机」，默认不发送，可在历史详情中「确认发送」一次。对端确认发送的敏感内容会存入各接收端（含 Android）的历史，但不会自动写入剪贴板；发送方会看到「已收到」，接收方可手动放回。前台应用命中 `clipboard.blocked_apps` 时跳过收录。
- 历史保留默认 30 天或 5000 条（桌面可配置）；置顶条目不参与清理。
- 重连补同步时，超过 `clipboard.auto_apply_max_age_minutes`（默认 10 分钟）的远端剪贴板只进入历史、不自动覆盖当前剪贴板；可在桌面/手机设置中调整，0 表示不限制。

### 文件投递

- 任意文件投递到本机所属设备网络里允许接收的成员；分块传输带进度、取消、断点续传和失败重试。
- 使用 FastCDC 分块 + 内容寻址存储；同一设备网络、同一密钥版本内跨文件、跨版本去重，块级加密后以密文哈希寻址。
- 投递先落本地账本；共享设备网络的离线成员由服务器队列存储转发，局域网直连成员由本地队列重试。详情中按收件人聚合显示待发送 / 已送达 / 已确认 / 已拒收 / 已过期，可单独重试。
- 接收端可设置同时接收的文件数量（`file.max_concurrent_incoming`，桌面/手机设置页可调，0 表示不限）；超出的文件会排队，等空闲后再下载。
- 支持 `eager`（先上传块）和 `lazy`（接收方接受后再上传）两种上传策略。

### 文件夹同步与备份

在 `necto.toml` 中给同一目录域起相同的名字，成员之间即可同步：

```toml
[[folders]]
name = "Notes"            # 同一同步域使用相同 name
path = "/Users/me/Notes"
mode = "sync"             # 双向同步

[[folders]]
name = "Server-Backup"
path = "/Users/me/Backup"
mode = "backup"
role = "source"           # 备份源；目标端用 role = "target"
```

- `sync`：多端双向同步；用向量时钟判断因果，双方同时修改同一路径时保留两份：`name (conflicted copy from <device> <YYYY-MM-DD>).ext`。
- `backup`：单向、版本化复制；`role = "source"` 只发，`role = "target"` 只收。目标和目录会被保护，不会反向传播。
- 覆盖或远端删除前先归档旧版本；本地删除进入回收站。默认回收站保留 7 天、版本保留 30 天，可用 `retention.trash_days` / `retention.version_days` 调整。
- 桌面端「文件夹同步」页可查看状态、触发扫描、浏览版本 / 回收站并恢复；无界面场景可用 `necto folder [--once]`。
- 边界：仅 Go 桌面端 / CLI 成员参与文件夹同步，Android 和管理台暂不支持；`nectod` 本身不运行文件夹同步接收器——需要无头备份目标时，在目标机器运行 `necto folder` 或桌面端。版本库保存在目标端本地。

### 局域网直连与离线继续

- 已配对的桌面端和手机在同一局域网时，通过 `_necto._udp` mDNS 发现，再以 QUIC 直连完成四消息握手（校验设备 ID 与公钥，并绑定该连接的 TLS exporter）。mDNS 只提供地址提示，不包含内容或密钥。
- 服务器暂时不可达时，剪贴板与文件仍可经局域网直接收发；分享队列和待发送队列会保留，服务器恢复后补发。
- 服务器仍在线但目标手机离线时（例如手机暂停了自动重连），桌面端也会在短暂等待后把尚未确认的剪贴板消息直接补发到局域网。
- 共享设备网络的新成员只能通过已加入该网络的设备生成的 5 分钟一次性配对码加入；新设备核对 6 位验证码后入网，新成员的登记会进入持久队列，服务器恢复后由邀请方补发。
- 局域网配对只能通过扫描局域网设备建立：双方在同一局域网内点击/发现设备并核对 6 位验证码，由接受请求的一方发起配对；不提供局域网配对的配对码入口。未配对时，配对页把「局域网配对 · 扫描附近设备」和「连接服务器」分成两个独立入口，不再提供单独的“创建局域网设备网络”按钮。
- 新设备暂时连不上服务器时，仍可在局域网扫描服务器成员并发起局域网配对；配对后先走局域网直连同步，服务器恢复后自动补同步，无需重新配对。服务器配对码仍可在同一局域网内用于验证邀请方，但不会因此自动建立局域网配对。
- 没有服务器时也没有 DevList 在线列表：桌面端每 5 秒对本地组对端做固定身份的 QUIC Ping/Pong 探测（mDNS 发现到地址变化会立即触发一次），移动端保持已认证的局域网直连会话并每 3 秒发送应用层 Ping/Pong；桌面端也会对这类会话启用按帧刷新的 10 秒空闲超时。探测或心跳失败后设备会在约 10 秒内转为离线，不再等待 QUIC 默认的 60 秒空闲超时；扫描、回到前台或配对完成会立即触发探测。
- 解除局域网配对时，操作方会通过已认证的直连会话向对端发送加密的解除通知，对端收到后立即从设备列表移除操作方。若通知未能送达（例如对端当时离线），还有自愈兜底：探测握手会携带身份公钥，对端如果已删除本机，会以“待配对”模式应答；探测方拿到这个明确证据后会自动删除本地残留的配对，双方设备列表在下一次探测（约 3–5 秒）内收敛。
- 仍然依赖服务器的部分：移除设备与密钥轮换、跨网络中继、管理台、服务器队列与历史数据、仅由服务器维护的设备在线列表。没有服务器时，两台设备可以单独建立一个局域网直连；一台设备也可以同时加入多个这样的直连。

### 通知同步与 Android 集成

- Android `NotificationListenerService` 把通知经加密信封发到桌面；桌面显示系统通知与应用内卡片，并可直接回复，回复会通过原通知的 RemoteInput 发回手机。
- Android 分享菜单可发送文本 / 图片 / 任意文件；快捷设置磁贴一键「把剪贴板发到其他设备」；主动发送页可发送文字、当前剪贴板（HTML / RTF / PNG 优先）或文件；进入已配对 App 时若发现未同步的新剪贴板内容，会弹窗提示同步。
- 大文件由原生 Go 核心在后台完成 FastCDC 分块、加密与 QUIC 流式上传，App 顶部显示进度并可取消；失败时放回待发送队列。
- 通知内容不落服务器日志；桌面端只在内存里暂存待处理的镜像通知。

### 管理台

- `nectod` 内嵌 Vite + React 管理台，也可单独做静态部署：设备、队列、存储、审计与发送页面。
- 管理账号使用用户名 + 密码（Argon2id 哈希，无默认账号）登录，Bearer token 存于 `sessionStorage`；只登录未解锁只能查看，不能发送。
- 浏览器可通过已信任设备的 6 位验证码配对解锁为一个「浏览器成员」，然后用同一套端到端加密发送文字与文件。
- 使用 `necto admin add|passwd|disable|enable|list` 管理账号。

### 支持的平台

| 能力 | Windows | macOS | Android | 服务器（Linux / Docker） |
|---|---|---|---|---|
| 桌面应用 | ✅ 托盘 | ✅ 菜单栏 | — | — |
| 剪贴板同步 | ✅ 自动 | ✅ 自动 | 手动触发 + 进入 App 时弹窗提示；接收自动写回 | — |
| 文件投递 | ✅ | ✅ | ✅ | 中继 / CAS |
| 文件夹同步 | ✅ | ✅ | — | 需运行 `necto folder` |
| 通知同步 | 接收并回复 | 接收并回复 | 来源（需通知使用权） | — |
| 主动发送页 | ✅ | ✅ | ✅ | — |
| 管理台 | — | — | — | ✅ |

iOS 目前只保留可编译的 React Native 壳，不提供业务功能。

## 架构

![Necto 架构图](assets/architecture.svg)

服务器是常驻的会合点、中继和存储转发节点：它保存加密信封与加密文件块，并内嵌管理台 / `/ws/v1` WSS 端点。桌面端在自己的进程里直接使用 Go 核心；Android 用 React Native 和独立的 TypeScript 核心 `core-ts`，两者靠同一份 `necto/1` 协议与 golden vectors 保持一致。

### 协议与加密

- 每台设备拥有 Ed25519 身份密钥与 X25519 密钥；设备 ID 取 Ed25519 公钥的 BLAKE3 摘要前 16 字节。
- 每个设备网络各自一把带版本的组密钥（本地局域网直连的 epoch 恒为 1）。共享设备网络的密钥更新通过 KeyGrant 分发给各成员；移除设备时会轮换该网络密钥，被移除设备无法获取新内容。旧密钥下已经送达或留在服务器上的密文不会被追溯收回（没有前向保密 ratchet）。
- 内容用 XChaCha20-Poly1305 密封在信封里；服务器只能看到路由所需的明文头，中继无法解密。文件块用派生密钥逐块加密，并以密文哈希作为 CAS 地址；去重仅限同一设备网络、同一密钥版本。
- 传输首选 QUIC + TLS 1.3，握手绑定该连接的 TLS exporter；UDP 不通时回退到 WSS `/ws/v1`。
- 配对使用一次性配对码（默认 5 分钟有效）与 6 位验证码；`necto pair bootstrap` 用于空设备网络的首台设备，之后在已配对设备的「设备」页生成配对码 / 二维码。
- 一次复制是一个 item：发起设备只生成一次 `origin_id`（跨设备身份），每个网络各发一份 copy（独立 `msg_id`、组内独立 `seq`）；内容以 `content_id` 寻址。设备先落库再发送，收件人持久化后回确认。发送方按设备保留投递账本并退避重试。文件用 FastCDC 分块（约 64 / 256 / 512 KiB 最小 / 平均 / 最大），清单随信封加密。

## 快速开始

### 1. 启动服务器

Docker Compose：

```sh
docker compose -f deploy/docker/compose.yaml up -d --build
docker compose -f deploy/docker/compose.yaml exec nectod \
  necto --config /etc/necto/necto.toml admin add admin
curl http://127.0.0.1:8080/healthz
```

默认只把管理台映射到主机 `127.0.0.1:8080`。要让其他机器访问管理台或 WSS 回退，请改成可被访问的地址，或前置一个 TLS 反向代理。完整配置见 [`deploy/necto.example.toml`](deploy/necto.example.toml)；`deploy/necto.service` 是 systemd 单元示例，`deploy/ugreen/compose.yaml` 是绿联 UGOS Pro 的 Compose 示例。

裸机运行：

```sh
# 将 deploy/necto.example.toml 复制为 /etc/necto/necto.toml，并按需修改 storage.root 等
sudo install -d -m 700 -o necto -g necto /var/lib/necto
sudo -u necto necto --config /etc/necto/necto.toml admin add admin
sudo -u necto nectod --config /etc/necto/necto.toml
```

### 2. 配对第一台设备

在服务器上（空设备网络）：

```sh
necto --config /etc/necto/necto.toml pair bootstrap \
  --hub ws://<服务器地址>:8080/ws/v1 --sas
```

终端会输出一次性 `necto://pair?...` 配对码。打开桌面端，在「设备」页粘贴配对码并确认；`--sas` 会要求核对 6 位验证码。

之后向服务器添加更多设备：在任意已连接服务器的设备（桌面或手机）的「设备」页「服务器设备管理」中生成配对码 / 二维码，新设备扫码或粘贴即可。配对码 5 分钟内有效且只能使用一次。想在局域网内直接配对，请在设备页的「附近设备」中配对附近设备。

### 3. 使用

- 桌面端：剪贴板变化自动同步；「发送」页可发送文字、当前剪贴板与文件；「历史」页查看剪贴板历史与文件历史；「设置」页调整设备名等。
- 手机端：分享菜单、快捷磁贴、主动发送页；底部有总览、主动发送、历史、设备、设置。
- 浏览器：打开管理台，用账号密码登录；仅查看无需解锁，发送需先用已信任设备完成 6 位验证码配对。管理台「队列设置」页可修改离线队列保留时间、每设备条数上限和单次投递窗口，保存即写入 `necto.toml` 并生效。

## 配置

完整键表与注释见 [`deploy/necto.example.toml`](deploy/necto.example.toml)。主要分组：

| 分组 | 用途 |
|---|---|
| `[storage]` | 数据目录、配额、GC 宽限 |
| `[network]` | QUIC 监听端口、mDNS 开关 |
| `[web]` | 管理台与 `/ws/v1` 的监听地址、内嵌或外部 SPA、跨源白名单 |
| `[clipboard]` | 监听开关、检查间隔、内联阈值、被屏蔽应用、重连补同步自动应用时长 |
| `[retention]` | 历史、文件与密钥版本的保留时间 |
| `[queue]` | 离线队列保留时间/每设备条数上限、投递窗口、重试退避 |
| `[file]` | `upload_policy`（eager / lazy）、自动接收、下载目录、同时接收文件数 |
| `[security]` | 是否要求配对、自动轮换间隔 |
| `[[folders]]` | 文件夹同步 / 备份目录 |

## 命令行

| 命令 | 作用 |
|---|---|
| `necto admin add\|passwd\|disable\|enable\|list` | 管理服务器管理台账号 |
| `necto pair bootstrap [--sas]` | 在空设备网络中生成首台设备的配对码 |
| `necto pair invite [--sas]` | 在已配对设备上生成配对码 |
| `necto pair join <necto://pair?...>` | 用配对码加入设备网络 |
| `necto send <file> [--timeout]` | 向设备网络投递文件并等待结果 |
| `necto folder [--once]` | 运行配置中的文件夹同步 / 备份 |
| `necto key rotate` | 轮换设备网络密钥 |
| `necto revoke <device_id> [--yes]` | 移除设备并轮换密钥 |

尚未实现的设备命令见[待办事项](#待办事项)。

## 开发

### 项目结构

| 路径 | 内容 |
|---|---|
| `core/` | Go 共享核心：协议、加密、握手、分块、存储、同步、服务 |
| `cmd/nectod/` | 服务器守护进程：SQLite 服务器库、队列、CAS、QUIC/WSS、内嵌管理台 |
| `cmd/necto/` | 运维 CLI：账号、配对、投递、文件夹同步、密钥管理 |
| `cmd/quicbridge/` | Android 的 QUIC 原生桥（Go `c-shared` + JNI/C ABI）：连接与文件分块加密上传原语 |
| `apps/desktop/` | Windows / macOS 桌面端（Go + Wails 2）及 `frontend/` React + TS + Vite 界面 |
| `apps/mobile/` | Android 应用（React Native + Kotlin 原生模块，iOS 空壳） |
| `apps/admin/` | 管理台 SPA（Vite + React，构建产物嵌入 `nectod`） |
| `packages/core-ts/` | TypeScript 实现的 `necto/1` 协议核心，供移动端与管理台发送使用 |
| `packages/web-shared/` | 管理台与桌面端共享的 TS 类型和设计 token |
| `tests/` | 端到端测试与 Go / TypeScript 共用的 golden vectors |
| `deploy/` | 配置样例、systemd 单元、Dockerfile、Compose 与 UGOS 示例 |
| `scripts/` | 多端发行构建脚本 |

### 构建

需要 Go 1.23.5+、Node.js 22+、pnpm 11.10、zip；桌面端构建会按需安装匹配的 Wails CLI，Android 还需要 JDK 17 与 Android SDK/NDK。

```sh
make               # windows、macos、android、nas、docker 全部构建到 dist/necto-<version>/
make windows       # 只构建对应平台
make macos
make android
make nas
make docker

# 或
scripts/build-release.sh --targets windows,macos,android,nas,docker --out dist/necto-0.1.0-dev.1
```

macOS 桌面只能在 macOS 上构建；Linux 桌面不是当前目标。Android 的 QUIC 原生库由 `apps/mobile/scripts/build-quicbridge.sh` 构建到 `jniLibs`（产物不入库）。

Android 无线调试包使用独立入口，产物位于 `dist/necto-wireless-debug/`：

```sh
make android-debug
# 或
npm run build:mobile
```

脚本会重建 QUIC 原生库，并把本机默认路由对应的局域网 IPv4 加上 `:8081` 写入 debug APK；可以用 `NECTO_METRO_HOST=192.168.1.20:8081` 覆盖默认 Metro 地址，用 `DEBUG_OUT=目录` 修改产物目录。调试包不内置 JS bundle，使用前在仓库根目录执行 `npm run dev:mobile` 启动监听 `0.0.0.0:8081` 的 Metro，并让手机和电脑连接到同一个 Wi-Fi。完整选项见 `scripts/build-android-debug.sh --help`。

### 测试

```sh
go test ./... -count=1
pnpm install
pnpm test:core-ts
pnpm test:desktop
pnpm test:admin
(cd apps/mobile && npm install && npm test && npm run typecheck)
```

`tests/vectors/` 中的 golden vectors 是 Go 核心与 `core-ts` 共用的字节级契约：两边都必须能解码并逐字节重编码（规范 CBOR、握手、信封、ClipPut、ClipAck、KeyGrant、配对、通知等）。改动协议或编码时，请同步更新向量与两边实现。

### 发布

版本号在 `core/version/version.go` 中维护，发布 tag 必须为 `v<version>`（例如当前版本对应 `v0.1.0-dev.1`）。推送 tag 会触发 GitHub Actions 的 Release 工作流：

```sh
git tag v0.1.0-dev.1
git push origin v0.1.0-dev.1
```

工作流会分别在 macOS / Ubuntu 上构建桌面端、Android、Linux 服务器与 Docker 镜像，合并产物并生成 `manifest.json`、`SHA256SUMS` 和 `README.md`，然后在 GitHub Releases 发布。带 `-` 的版本号会自动作为预发布；重复运行会用新附件更新已有 release。发布说明的模板在 [`.github/RELEASE_NOTES.md`](.github/RELEASE_NOTES.md)，自动生成的分组规则在 [`.github/release.yml`](.github/release.yml)。

### 界面文案

当前界面只有简体中文：面向用户统一称「服务器」（不写 NAS / hub），用「设备网络」「服务器」「局域网配对」「服务器配对」「6 位验证码」「密钥版本」「配对码」「剪贴板历史」「通知同步」等词，不把协议字段、库名或原始英文错误暴露给普通用户。错误文案优先写「无法……。请……。」；按钮用具体动词，危险操作写清后果与「此操作无法撤销」。无障碍名称要包含操作对象。

## 待办事项

- [ ] **T1 功能**：短信验证码自动上桌面、截图即同步、Drop Zone 悬浮窗、手机当副屏输入、相机胶卷自动回传、「继续阅读」。已经具备：通知同步、剪贴板历史 / 搜索 / 置顶、Android 分享与快捷磁贴。
- [ ] **T2 想法**：跨设备 KVM-lite、AI 处理层、服务器遥控器、自托管 Send、设备总览面板（电量、磁盘余量、正在播放）。「剪贴板时间机器」目前由历史与「放回剪贴板」部分覆盖，还没有按时间点回滚的独立功能。
- [ ] **大文件惰性粘贴补全**：目前只有 macOS 接收端支持粘贴时按需拉取；Windows 的 `CFSTR_FILECONTENTS`、Android 的 `FileProvider` 尚未实现，移动端也还不能接收文件列表剪贴板；Windows 目前是自动下载后写回剪贴板。
- [ ] **CLI 设备命令**：`necto clip`、`necto pull`、`necto ls`、`necto pin`、`necto status`、`necto paused on|off` 尚未实现。
- [ ] **WebDAV / SMB 出口**尚未实现。
- [ ] **direct（用户 overlay）直连入口**：移动端有 `directEndpoint` 参数但没有界面入口；桌面端目前走 mDNS 局域网直连 + 服务器中继。
- [ ] 让服务器本身直接承担文件夹同步 / 备份接收端（目前需要在目标机器运行桌面端或 `necto folder`）。
