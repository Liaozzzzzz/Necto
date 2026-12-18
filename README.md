# Necto · 结绳

> Tie your devices into one knot.

自托管、端到端加密的跨设备信息总线：**剪贴板同步** + **文件投递**，以 NAS 为常在线节点（store-and-forward，离线也不丢）。

**状态**：第一阶段已可运行（2026-12-18）——`nectod` 管理面、`necto admin` 账号命令与 `apps/admin` 只读管理台已实现；Wails 桌面端已可用作**本机剪贴板历史桌面壳**（托盘、暂停、搜索/置顶/放回/删除、设置、开机自启）；共享 Go 核心已实现规范 CBOR、ID 派生、加密原语、帧与会话层加密、握手与首次接入、QR 配对状态机、加密 `keys.db`、轮换/撤销核心逻辑并有 golden vectors。设备侧 WSS 文本同步、持久 outbox、QR/SAS 配对 core 与 CLI 已实现，桌面端有 hub binding 时会启动同步；`necto pair bootstrap` 可引导空 hub 的第一台设备；KeyGrant 队列、接收安装与 `Service.Rotate`/Revoke 的 epoch 轮换/成员撤销链路已接入，`necto key rotate` / `necto revoke` 可手动触发（尚无桌面入口、自动计划和 30 天清理）；文件 drop 已可通过 WSS 上传到 NAS CAS、`ChunkFetch` 拉取并在桌面自动落到 Downloads/necto，`necto send <file>` 可手动发送（尚无进度 UI、transfers 持久化与 GC），admin/mobile 发送尚未接入。见下方[当前实现](#当前实现第一阶段)与 [docs/desktop.md](docs/desktop.md)。

## 文档入口

| 想做什么 | 看哪里 |
|---|---|
| 理解产品（why / what） | [design.md](design.md) |
| 找所有文档 | [docs/README.md](docs/README.md)（索引 + 术语表） |
| 技术栈 / 目录 / 依赖 / 构建 | [docs/stack.md](docs/stack.md) |
| 决策记录（ADR）与代价 | [docs/decisions.md](docs/decisions.md) |
| 线协议字段级 | [docs/protocol.md](docs/protocol.md) |
| 安全 / 密钥 / 配对 | [docs/security.md](docs/security.md) |
| 存储（SQLite / CAS / GC） | [docs/storage.md](docs/storage.md) |
| 剪贴板 / 文件投递 | [docs/clipboard.md](docs/clipboard.md) · [docs/transfer.md](docs/transfer.md) |
| 四端集成 | [docs/platform.md](docs/platform.md) |
| 运行时 / 配置 / IPC / CLI | [docs/runtime.md](docs/runtime.md) |
| 验收 / 测试 / CI | [docs/testing.md](docs/testing.md) |

## 技术栈（v0.5 一句话）

- **桌面**：Go + Wails 2（Windows / macOS），前端 React + TS + Vite
- **移动**：React Native + TS 核心 `core-ts` + 薄 QUIC 桥（**只实现 Android**；iOS 仅保留可编译壳）
- **NAS**：Go `nectod`（会合 / 中继 / 存储转发）+ 内嵌的 Vite + React 管理页（读面板 + **发送剪贴板 / 文件**，需 SAS 解锁成 web 成员）
- **传输**：QUIC（`quic-go`）；移动端 WSS `/ws/v1` 仅作回退
- **存储**：SQLite + 内容寻址 CAS

## 目录（速览）

```
necto/
├── README.md / design.md / docs/   # 入口 → 概念视图 → 细化文档
├── cmd/                            # Go 入口：nectod · necto（CLI）· quicbridge（c-shared）
├── core/                           # 共享 Go 核心（codec/crypto/frame/clipboard/transfer/store/sync/ipc）
│   └── platform/                   # 接口 + build-tag 实现（windows / darwin / linux）
├── apps/
│   ├── desktop/                    # Wails 2：main.go + wails.json + frontend/（React+TS+Vite）
│   ├── mobile/                     # React Native：android/ + ios/（壳）+ src/
│   └── admin/                      # NAS 管理页（Vite + React + TS）：读面板 + 发送
├── packages/
│   ├── core-ts/                    # 移动端 TS 核心（pnpm workspace 包）
│   └── web-shared/                 # admin/desktop 共享 TS 类型 + tokens
├── deploy/docker/
└── tests/{e2e,vectors}/            # 双进程回环 + golden vectors
```

每个目录的边界与约定：[docs/stack.md](docs/stack.md) §4。

## 当前实现（第一阶段）

已实现并测试：

- **NAS 数据层**：`hub.db` 的 v1 迁移（成员、信封队列、块、审计、管理员、会话），WAL + `synchronous=FULL`，以及查询/分页层。`core/store` 已有成员创建/查询/活跃公钥查找/在线时间/撤销接口，以及事务化的信封入队（广播展开、显式收件人校验、`(sender,msg_id)` 幂等、TTL）、队列取件、`DeliveredAck` 与过期清理接口。`nectod` 启动时用 `--keyfile`（默认 `<storage.root>/master.key`）打开 `keys.db`，首次生成并持久化 NAS 设备身份、knot id 与 epoch 元数据，后续启动复用同一身份。
- **管理员账号与会话**：Argon2id 口令哈希、无默认账号、随机 Bearer token（服务端只存 SHA-256）、30 分钟滑动 / 12 小时绝对过期、登录失败退避；改密或禁用账号立即吊销全部会话。
- **NAS HTTP 面**：`/healthz`、`POST /api/auth/login`、`GET /api/auth/me`、`POST /api/auth/logout`、`/api/status`、`/api/devices`、`/api/queue`、`/api/audit`；JSON 无 cookie、严格 CSP、无凭据 CORS 白名单。`web.enabled=true` 时 `/ws/v1` 由 `core/wss` 提供 necto/1 WSS 绑定（握手、信封入队/推送、`DeliveredAck`）；`core/wss.Dial` 是同一模块内的设备侧客户端（WSS 四消息握手、SEALED 收发、心跳与关闭）。
- **设备同步引擎（`core/service`）**：绑定派生 device_id、持久化 outbox、WSS 连接与退避重连；`PublishText` 构造签名加密的 ClipPut 信封并发送/重试，接收端验证 Envelope/ClipPut、持久去重、写入本机历史、调用剪贴板应用回调并回 `DeliveredAck`。已用真实 WSS hub 跑通两台设备的双向文本同步、离线队列和连接前 outbox 补发测试。配对核心也已接通：可信设备 `CreateInvitation` 产出 QR URI，候选设备 `Join` 经 hub 中继完成 PairHello/Accept/Confirm 并持久化 keys.db、HubBinding 与 inviter peer，可信设备以 `MemberAdmit` 写入 NAS 成员表；CLI `necto pair invite` / `necto pair join` 可发起和接受 QR/SAS 配对（`--sas`）；桌面 UI 尚未有配对入口，KeyGrant 尚未接线。
- **Admin Web**：React + TypeScript + Vite + **Tailwind CSS v4**（`@tailwindcss/vite`、`@theme` 设计 token）；中文登录页 + 总览、设备、队列、存储、审计页面；响应式布局；登录 token 只放 `sessionStorage`。
- **`necto admin`**：`add` / `passwd` / `disable` / `enable` / `list`，从终端（或管道）读取口令，不接受命令行口令。
- **Wails 桌面端（`apps/desktop`）**：Windows 2.11 生产构建可用，macOS 新增 AppKit `NSPasteboard` 文本剪贴板后端（cgo + Objective-C、主线程访问、ConcealedType 跳过、changeCount 修订号）；本机 SQLite 文本剪贴板历史（搜索、置顶/放回/删除/清理）、暂停/恢复与暂停 60 分钟、托盘与关窗驻留、单实例、开机自启、设置写回 `necto.toml`；`core/localstore` v0005 已把本机内容地址切到 necto/1 BLAKE3 `content_id` 并在迁移中重写旧 SHA-256 行，支持插入远端事件并保持本地 seq 独立；新增持久化 `outbox`（入队、按重试时间取件、ack、退避计数）。当 localstore 存在 `hub.binding` 且 hub 启用时，桌面会加载 `keys.db` 并启动 `core/service` 的 WSS 同步（真实状态进 `GetStatus`，捕获入 outbox、远端 ClipPut 写回系统剪贴板、文件 drop 自动收到 Downloads/necto）；桌面 UI 本身尚无配对入口；可先用 `necto pair invite`/`pair join` CLI 写入 binding。详见 [docs/desktop.md](docs/desktop.md)。
- **部署样例**：内嵌与独立目录两种静态资源形态、Dockerfile/compose、systemd unit。
- **`core-ts`（TypeScript 协议核心）**：新包 `packages/core-ts` 已实现规范 CBOR、BLAKE3 设备/内容/CID 等 ID、SAS、HKDF 子密钥、64 KiB 收敛块加密、13 字节帧头/SEALED payload、SEALED Message/Control 包装、Ed25519/X25519 身份、Hello/HelloAck/Auth/AuthOk/HandshakeError 编解码、握手 transcript/会话密钥派生与客户端握手状态机、Envelope 密封/验签、ClipPut 编解码/ContentId 校验、配对 QR URI 编解码、PairHello/PairAccept/PairConfirm 消息、pairing transcript/SAS/确认签名、PairWrap(key_epochs + X25519) 密封/解封、QR 邀请与 PairHello/PairAccept/PairConfirm 双方状态机、WSS 上 Pair* 控制消息配对/SAS 回调、KeyGrant 密封/解封与 KeyAck、Web 成员会话的同步阻塞、KeyGrant 安装与 ClipPut 签名发送、FastCDC 分块/manifest/FileOffer/FileAccept/FileDone/FileCancel/ChunkFetch/ChunkFrame 编解码、MemberSession 的快速文件上传（BLOB_CHUNK → FileOffer → 等待 FileDone）；Vitest 回放 Go 的 CBOR、ContentId、SAS、CID、frame-sealed、handshake 两套、envelope-01 与 cbor-01 ClipPut golden vectors，并用 first-time 向量驱动客户端握手验证签名与派生密钥。admin web 的 `SendPage` 已接入：粘贴 `necto://pair` URI → 浏览器生成身份并完成 Pair* + SAS 确认 → IndexedDB 仅保存身份私钥与 `wrap_C` → 重新连接为成员 → 用 `MemberSession` 发送文本 ClipPut 并等待 EnvelopeAck；`core-ts` 的 Session 与 WSS 客户端已用真实 WebSocket 测试验证四消息握手、Control 与 BLOB_CHUNK 分发（同时修复 WebSocket 子协议 token 为浏览器合法的 `necto.v1`）。admin web `SendPage` 已有文件选择器：浏览器本地 FastCDC 分块、收敛加密、BLOB_CHUNK 上传、FileOffer/FileDone 等待；仍待实现 ClipAck/其余内容消息、真实浏览器 Playwright E2E 与 `platform=web` 元数据。
- **共享 Go 核心**（`core/`，纯 Go；除 `localstore` / `keystore` 的 SQLite 及 `cas` 的本地块目录外无 IO）：`codec` 规范 CBOR（整数键、最短整数、禁浮点、拒绝非规范输入）；`ids`（DeviceId / ContentId / CID / ChunkID / UUIDv7）；`crypto`（BLAKE3、HKDF 子密钥与会话密钥、XChaCha20-Poly1305、Ed25519 / X25519、6 位 SAS）；`frame`（13 字节帧头、类型/标志校验、SEALED 会话层加密及方向绑定、SEALED Message/Control 包装）；`session`（按角色持有会话密钥与方向，封装 Message/Control 为 SEALED 帧；`needs_pairing` 会话策略）；`handshake`（Hello / HelloAck / Auth / AuthOk / HandshakeError、transcript、QUIC/WSS 绑定校验、已知 peer 的客户端/服务端四消息状态机、首次接入 `id_pub` 与 `AllowPairing` 流程）；`envelope`（信封头、签名、`k_env` 加密/解密）；`clipboard`（ClipPut / ClipAck / ClipFetch / ClipFetchResult / PayloadRef 编解码与校验、CF_HTML 归一化、敏感判定、防回环 LoopGuard）；`sync`（文本 ClipPut 构造、SealClipPut / OpenClipPut 管道、DurableGuard 持久化去重）；`identity`（Ed25519 + X25519 设备身份）；`pairing`（配对消息、transcript、SAS、确认签名、QR URI 编解码与邀请/PairHello/Accept/Confirm 状态机）；`chunk`（流式 FastCDC、收敛块加密）；`manifest`（文件清单与 ChunkRef）；`transfer`（FileOffer / FileAccept / FileDone / FileCancel / ChunkFetch / ChunkFrame 消息体；`PrepareDrop` / `PrepareFile` 流式分块入 CAS，`ManifestOffer`、`FileAccept.Have` 续传、`Receiver` 校验解密与不覆盖落盘）；`cas`（分片加密块存储，校验地址、原子写入）；`keygrant`（KeyGrant 密钥封装/解封）；`rotation`（KeyRotate/Revoke、轮换计划、epoch 状态）；`keystore`（加密 keys.db v1、KeyProvider、KeyfileProvider）；`protocol`（消息类型、错误码、能力位、平台与剪贴板 kind 常量）。`localstore` v0003 已有 `seen_messages` / `applied_fingerprints`、`peers` 与 `BindDeviceID`。`tests/vectors/` 冻结了对应向量，`go test ./...` 通过。

**明确尚未实现**（没有用假数据或绕过路径冒充）：

- `core-ts` 的 QUIC/移动端、OS 平台 keystore 适配器、自动轮换调度/KeyAck 跟踪、NAS 队列引用计数与 CAS GC、admin web 文件发送还未接入。`/ws/v1` 已有 WSS 握手、信封队列与文件块 CAS（BLOB_CHUNK/ChunkFetch），`core/service` + CLI 已能完成 QR/SAS 配对、文本同步与文件 drop；空 hub 可用 `necto pair bootstrap`（临时成员/临时 knot_key，首台设备加入后立即从 NAS 删除）建立第一条信任，之后由可信设备 `necto pair invite`。桌面端仅在已有 hub binding 时启动同步，且尚无桌面配对 UI；无 binding 时仍只有本机历史，**不会同步到其他设备**。
- 管理台的「发送」页展示权限边界和锁定状态，**没有发送 API 或可绕过的表单**；登录只解锁只读面板。
- `GET /api/devices` / `/api/queue` 已可用真实数据，只是在设备协议接入前通常为空；`necto` 的设备/IPC 命令尚未实现。

## 开发

前置：Go 1.23+、Node 22+、pnpm 11（可用 `corepack enable` 启用 `packageManager` 指定的版本）。首次构建与运行：

```sh
pnpm install --frozen-lockfile
pnpm build:admin
pnpm build:desktop
go build -o bin/nectod ./cmd/nectod
go build -o bin/necto ./cmd/necto

cp deploy/necto.example.toml necto.toml       # 修改 [storage] root 为可写目录
./bin/necto --config necto.toml admin add admin
./bin/nectod --config necto.toml              # 打开 http://127.0.0.1:8080
```

Windows 下命令相同，二进制为 `nectod.exe` / `necto.exe`。`web.enabled` 默认是 `false`；样例配置与 Docker 镜像中已开启。开发时也可以运行 `go run ./cmd/nectod --config necto.toml --web-dir apps/admin/dist`，或 `pnpm dev:admin` 后配合 `:8080` 的 `nectod`。

桌面端需要 Wails CLI v2.11 与 WebView2 Runtime：

```sh
cd apps/desktop
wails dev            # 开发
wails build          # 生产构建，产物在 apps/desktop/build/bin
```

Docker：

```sh
docker compose -f deploy/docker/compose.yaml up -d --build
docker compose -f deploy/docker/compose.yaml exec nectod necto admin add admin
```

验证：

```sh
go test ./...
pnpm test:admin
pnpm test:desktop
```

> 本机沙箱若禁止 Node 子进程，Vite/Vitest 会报 `spawn EPERM`；在正常终端或放宽该次构建的执行权限后再运行。不要在受信任环境之外关闭沙箱。

当前的权限边界、路线与已知缺口见 [docs/security.md](docs/security.md) §8.4 与 [docs/platform.md](docs/platform.md) §4.5。下一阶段按 [design.md](design.md) §15 的顺序补 Go 核心与 `core-ts` 的 golden vectors，再接 SAS 解锁与发送。

## 约定

- 文档是设计权威：字段表以 [docs/protocol.md](docs/protocol.md) 为准，schema 以 [docs/storage.md](docs/storage.md) 为准。
- ADR 只追加不删：被推翻的标「已推翻」，不抹掉历史（[docs/decisions.md](docs/decisions.md)）。
- 协议/加密任何改动都要同时改 Go、TS 与 golden vectors。
