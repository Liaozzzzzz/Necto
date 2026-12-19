# Necto · 结绳

> Tie your devices into one knot.

自托管、端到端加密的跨设备信息总线：**剪贴板同步** + **文件投递**，以 NAS 为常在线节点（store-and-forward，离线也不丢）。

**状态**：P0 主链路已实现（2026-12-18）——NAS 同时监听 QUIC（默认 UDP 4433）与 WSS `/ws/v1` 回退，并通过 `_necto._udp` mDNS 广告 QUIC 端点；Wails 桌面端可以粘贴配对码或生成二维码/SAS 邀请、查看真实设备在线状态、拖放/选择文件发送；文本与 eager 文件投递在 WSS/QUIC 上均可用，outbox、文件传输状态和 CAS 分块支持重启续传。管理台登录、只读面板与浏览器 SAS 解锁后的文本/文件发送保持可用。**P0 的四条自动验收（文本往返、文件哈希一致、断线重连去重、系统敏感标记跳过）已有 Go/Vitest 覆盖并全部通过；真实 Windows↔macOS 手工验收仍需在双机环境执行**（见 [docs/testing.md](docs/testing.md) §10）。设计 §12 的 **P1 功能范围已实现**（Android 移动端、通知镜像、admin web 发送，见 [docs/mobile.md](docs/mobile.md)）；真机手工验收仍需执行。手机 QUIC server、LAN 直连与 NAS relay 已接入（含 `RELAY_OPEN/OPENED/DATA`、三态寻址、直连续传/取消与 Android 生命周期事件），真机验收仍待执行；文件列表剪贴板、>256 KiB blob 通道与 Linux 富剪贴板后端也已接入（真机验收仍待执行）；OS keystore、CLI IPC 等增强仍见下文与 [docs/mobile.md](docs/mobile.md) §3。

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
| 验收 / 测试 / CI | [docs/testing.md](docs/testing.md) · [P0 真机验收计划](docs/acceptance-p0.md) |
| 剩余增强实现计划 | [docs/plan.md](docs/plan.md) |
| 绿联 UGOS Pro 部署 | [docs/ugreen-ugos-pro.md](docs/ugreen-ugos-pro.md) |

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
- **NAS HTTP 面**：`/healthz`、`POST /api/auth/login`、`GET /api/auth/me`、`POST /api/auth/logout`、`/api/status`、`/api/devices`、`/api/queue`（同一逻辑消息/文件一行摘要：文件按 thread_id 合并 FileOffer/FileAccept/FileDone；`/api/queue/{envelope_id}` 返回该线程逐设备进度与投递日志）、`/api/audit`；JSON 无 cookie、严格 CSP、无凭据 CORS 白名单。`web.enabled=true` 时 `/ws/v1` 由 `core/wss` 提供 necto/1 WSS 绑定（握手、信封入队/推送、`DeliveredAck`）；`core/wss.Dial` 是同一模块内的设备侧客户端（WSS 四消息握手、SEALED 收发、心跳与关闭）。
- **设备同步引擎（`core/service`）**：绑定派生 device_id、持久化 outbox、QUIC 优先/WSS 回退连接与退避重连；`PublishText` 构造签名加密的 ClipPut 信封并发送/重试，接收端验证 Envelope/ClipPut、持久去重、写入本机历史、调用剪贴板应用回调并回 `DeliveredAck`。已用真实 hub 跑通两台设备的双向文本同步、离线队列和连接前 outbox 补发测试。配对核心已接通：可信设备 `CreateInvitation` 产出 QR URI（含可选 QUIC 端口 `q`），候选设备 `Join` 经 hub 中继完成 PairHello/Accept/Confirm 并持久化 keys.db、HubBinding 与 inviter peer，可信设备以 `MemberAdmit` 写入 NAS 成员表；CLI `necto pair invite` / `necto pair join` 与桌面配对页都可发起/接受 QR/SAS 配对；KeyGrant 分发、接收安装与手动轮换/撤销已接线。
- **Admin Web**：React + TypeScript + Vite + **Tailwind CSS v4**（`@tailwindcss/vite`、`@theme` 设计 token）；中文登录页 + 总览、设备、队列、存储、审计页面；响应式布局；登录 token 只放 `sessionStorage`。
- **`necto admin`**：`add` / `passwd` / `disable` / `enable` / `list`，从终端（或管道）读取口令，不接受命令行口令。
- **Wails 桌面端（`apps/desktop`）**：Windows 2.11 生产构建可用，macOS 使用 AppKit `NSPasteboard` 文本剪贴板后端（cgo + Objective-C、主线程访问、ConcealedType 跳过、changeCount 修订号）；本机 SQLite 文本剪贴板历史（搜索、置顶/放回/删除/清理）、双向文件历史（文件名/路径/失败原因搜索 + 方向/状态/时间筛选）、暂停/恢复与暂停 60 分钟、托盘与关窗驻留、单实例、开机自启、设置写回 `necto.toml`；接收文件默认保存到系统“下载”目录，可在设置页选择目录并即时生效。Windows 使用无边框窗口，拖拽区域与窗口按钮嵌入现有侧栏/顶栏头部，不占用独立标题栏；macOS 保留 hidden-inset 系统交通灯；所有下拉框使用 Tailwind + Headless UI。`core/localstore` v0006 支持 `transfers` 持久化/重启续传（接收端逐块进度写入 `bytes_done`，可取消进行中的双向传输并排队 `FileCancel`），v0005 已把本机内容地址切到 necto/1 BLAKE3 `content_id` 并保留独立本地 seq/`outbox`。桌面端会在启动时创建/加载派生设备身份，自动启动同步；设备页可粘贴配对码加入、生成二维码/SAS 邀请、显示真实设备在线状态；文件历史页可通过拖放区或文件选择器发送文件。`hub.binding` 有 QUICURL 时优先 QUIC，否则启动时按设备 ID 做 mDNS 发现，再回退 WSS。设备页显示当前密钥 epoch，并可在确认后手动轮换密钥或移除远端设备（`RotateKey` / `RevokeDevice` 调用 `service.Rotate`、立即轮换并更新成员列表）。详见 [docs/desktop.md](docs/desktop.md)。
- **部署样例**：内嵌与独立目录两种静态资源形态、Dockerfile/compose、systemd unit。
- **`core-ts`（TypeScript 协议核心）**：新包 `packages/core-ts` 已实现规范 CBOR、BLAKE3 设备/内容/CID 等 ID、SAS、HKDF 子密钥、64 KiB 收敛块加密、13 字节帧头/SEALED payload、SEALED Message/Control 包装、Ed25519/X25519 身份、Hello/HelloAck/Auth/AuthOk/HandshakeError 编解码、握手 transcript/会话密钥派生与客户端握手状态机、Envelope 密封/验签、ClipPut 编解码/ContentId 校验、配对 QR URI 编解码、PairHello/PairAccept/PairConfirm 消息、pairing transcript/SAS/确认签名、PairWrap(key_epochs + X25519) 密封/解封、QR 邀请与 PairHello/PairAccept/PairConfirm 双方状态机、WSS 上 Pair* 控制消息配对/SAS 回调、KeyGrant 密封/解封与 KeyAck、Web 成员会话的同步阻塞、KeyGrant 安装与 ClipPut 签名发送、FastCDC 分块/manifest/FileOffer/FileAccept/FileDone/FileCancel/ChunkFetch/ChunkFrame 编解码、MemberSession 的快速文件上传（BLOB_CHUNK → FileOffer → 等待 FileDone）；Vitest 回放 Go 的 CBOR、ContentId、SAS、CID、frame-sealed、handshake 两套、envelope-01 与 cbor-01 ClipPut golden vectors，并用 first-time 向量驱动客户端握手验证签名与派生密钥。admin web 的 `SendPage` 已接入：粘贴 `necto://pair` URI → 浏览器生成身份并完成 Pair* + SAS 确认 → IndexedDB 仅保存身份私钥与 `wrap_C` → 重新连接为成员 → 用 `MemberSession` 发送文本 ClipPut 并等待 EnvelopeAck；`core-ts` 的 Session 与 WSS 客户端已用真实 WebSocket 测试验证四消息握手、Control 与 BLOB_CHUNK 分发（同时修复 WebSocket 子协议 token 为浏览器合法的 `necto.v1`）。admin web `SendPage` 已有文件选择器：浏览器本地 FastCDC 分块、收敛加密、BLOB_CHUNK 上传、FileOffer/FileDone 等待；仍有 ClipAck/其余内容消息待接；Playwright 浏览器 E2E 已覆盖管理员登录与“仅登录不能发送”（`tests/e2e/admin_web_test.go`），SAS 解锁后实际发送的浏览器 E2E 也已覆盖（T38 的部分 + T39 文本发送 + T40 文件发送 + T41 Web 成员撤销）。
- **共享 Go 核心**（`core/`，纯 Go；除 `localstore` / `keystore` 的 SQLite 及 `cas` 的本地块目录外无 IO）：`codec` 规范 CBOR（整数键、最短整数、禁浮点、拒绝非规范输入）；`ids`（DeviceId / ContentId / CID / ChunkID / UUIDv7）；`crypto`（BLAKE3、HKDF 子密钥与会话密钥、XChaCha20-Poly1305、Ed25519 / X25519、6 位 SAS）；`frame`（13 字节帧头、类型/标志校验、SEALED 会话层加密及方向绑定、SEALED Message/Control 包装）；`session`（按角色持有会话密钥与方向，封装 Message/Control 为 SEALED 帧；`needs_pairing` 会话策略）；`handshake`（Hello / HelloAck / Auth / AuthOk / HandshakeError、transcript、QUIC/WSS 绑定校验、已知 peer 的客户端/服务端四消息状态机、首次接入 `id_pub` 与 `AllowPairing` 流程）；`envelope`（信封头、签名、`k_env` 加密/解密）；`clipboard`（ClipPut / ClipAck / ClipFetch / ClipFetchResult / PayloadRef 编解码与校验、CF_HTML 归一化、敏感判定、防回环 LoopGuard）；`sync`（文本 ClipPut 构造、SealClipPut / OpenClipPut 管道、DurableGuard 持久化去重）；`identity`（Ed25519 + X25519 设备身份）；`pairing`（配对消息、transcript、SAS、确认签名、QR URI 编解码与邀请/PairHello/Accept/Confirm 状态机）；`chunk`（流式 FastCDC、收敛块加密）；`manifest`（文件清单与 ChunkRef）；`transfer`（FileOffer / FileAccept / FileDone / FileCancel / ChunkFetch / ChunkFrame 消息体；`PrepareDrop` / `PrepareFile` 流式分块入 CAS，`ManifestOffer`、`FileAccept.Have` 续传、`Receiver` 校验解密与不覆盖落盘）；`cas`（分片加密块存储，校验地址、原子写入）；`keygrant`（KeyGrant 密钥封装/解封）；`rotation`（KeyRotate/Revoke、轮换计划、epoch 状态）；`keystore`（加密 keys.db v1、KeyProvider、KeyfileProvider）；`protocol`（消息类型、错误码、能力位、平台与剪贴板 kind 常量）。`localstore` v0003 已有 `seen_messages` / `applied_fingerprints`、`peers` 与 `BindDeviceID`。`tests/vectors/` 冻结了对应向量，`go test ./...` 通过。

**P0 之后仍未实现**（没有用假数据或绕过路径冒充）：

- **富格式剪贴板**：已接入内联 HTML / RTF / PNG（≤256 KiB）：Go 构造/编解码、本地历史、service ClipAck、macOS NSPasteboard 与 Windows `HTML Format`/`Rich Text Format`/注册 `PNG` 读写，以及桌面采集/历史回写；Windows 读取到 CF_DIB / CF_DIBV5（24/32 位、BI_RGB/BI_BITFIELDS）时会归一化为 PNG，写 PNG 时同时提供 CF_DIBV5 与注册 PNG。桌面历史详情已能显示 PNG 图片预览、在禁用脚本/外部资源并带 CSP 的 sandbox iframe 中预览 HTML（另提供源码），以及显示 RTF 源码。文件列表（FileList 清单 + FileOffer/CAS 惰性引用；macOS `public.file-url`、Windows `CF_HDROP`、Linux `text/uri-list`）与 >256 KiB 的 HTML/RTF/PNG/文本 blob（单条目文件清单 + `ChunkFetch`、配额、进度回调、ctx 取消）已接入；Linux 富剪贴板后端使用 `wl-paste`/`wl-copy` 优先、`xclip`/`xsel` 回退，仍需真实桌面会话验收；Android 已接 core-ts 的可声明接受 kind：内联 HTML 用 `ClipData.newHtmlText` 写系统剪贴板，内联 PNG 经缓存文件 + FileProvider content URI 写入，内联 RTF 用 `ClipDescription("text/rtf")` 写入；总览“发送剪贴板原文”会读取 Android 的 HTML / RTF / PNG（PNG 从 content URI 读 PNG 签名并限制 256 KiB）并用 `DeviceSession.sendClip` 原样发出，超限或无效时逐级回退；Windows 仍为轮询而非事件驱动。
- **移动端**：`apps/mobile` 的 React Native 0.77 Android 应用已接入业务：Keystore 密封身份、扫码/粘贴配对码 + SAS 确认、QUIC 优先/WSS 回退（含 NsdManager mDNS 地址发现）、断线重连、收到文本写系统剪贴板、发送文字、分享文本/图片/文件、手机接收文件并落盘、通知镜像（`NotifyPut`/`NotifyReply`，桌面应用内卡片 + OS 通知与回复）、剪贴板磁贴、前台服务、开机接收、Headless JS 后台与本机历史（见 [docs/mobile.md](docs/mobile.md)）；`cmd/quicbridge` 的 Go `c-shared` 桥、Kotlin/JNI `QuicBridgeModule`（四 ABI、16 KB 页对齐）、`core-ts` 的 `QuicClient` / `DeviceSession` 已接入并验证 `assembleDebug`；补齐 `HandshakeServer` / `QuicServer`（基于 quicbridge 的 listen/accept、TLS exporter 绑定，已通过 TS↔TS 握手测试）和 `DeviceSession.directPeer` 直接文本/文件收发（直连文件在 FileAccept 后流块；按 FileAccept.have 续传并支持取消）；Android `MobileRuntime` 已在配对后启动 QUIC listener 并通过 `NsdManager` 广播 `_necto._udp`，暂停/重配时关闭。桌面端会后台 mDNS 浏览 `_necto._udp` 并在设备行显示 LAN 候选地址；点击可执行按 device_id 固定公钥的 QUIC 握手 + Ping/Pong 探测；hub 离线时新捕获的文本/富剪贴板事件会把同一封 pending outbox 信封经 LAN 直投到候选 peer，并保持 hub 账本 pending 以便恢复后补发。手机 `DeviceSession.mergeSeenIds` 与 runtime 的跨会话 seen 合并避免两条路径重复应用。桌面 hub 离线时拖放/选择文件还会对 mDNS 候选执行 LAN 直连 FileOffer→FileAccept→chunk→FileDone（`service.SendFileToLAN`），写入本地 `transfers` 历史并按块更新 `bytes_done`，`CancelTransfer` 可取消进行中的 LAN 直投；已实现常驻 LAN/relay listener、`lan→direct→relay` 三态寻址（2 s/候选、记住上次成功 origin）、`FileAccept.have` 断点续传/取消和 NAS relay（`RELAY_OPEN/OPENED/DATA` + 端到端 X25519 握手）；真机/模拟器验收仍待执行。`core-ts` 同时仍是 admin 浏览器发送端。
- **桌面与运维缺口**：OS keystore 适配器（目前为 `master.key` KeyfileProvider）、`core/ipc` 与 `necto status/doctor/clip/history` 等设备命令、桌面通知/托盘气泡、存储配额强校验仍待办；按 `security.rotate_interval_days` 自动轮换已接入 Go 桌面/CLI（按启用自动轮换的 Go 成员最小 device_id 选主，基于当前 epoch key 的 `stored_at_ms` 判断到期）；KeyAck 发送方跟踪/重试已接入 `core/service`（`key_grants_out` 记每份 grant 的 pending/acked/expired，连接后与周期 ticker 重发，hub 用 `key_ack_receipts` 持久回执并在重试时重新武装）；旧 epoch key 的 30 天自动清理已接入 `core/service`（始终保留 `current-1` 可解密窗口，按 `keys.db` 的 `stored_at_ms` 与 `retention.key_epoch_retention_days` 清理）。应用层 ClipAck 与每设备 `deliveries` 账本已接入 Go 同步引擎（收端按 applied/skipped/failed 回签，发送端按收件人记录并退避重发，`RetryDelivery` 可手工重试），`core-ts` 的 `DeviceSession` 也已回 ClipAck；桌面历史详情已展示逐收件人 deliveries 状态并可定向重试非 acked 收件人，还可点击收件人过滤发给该设备的历史；移动端逐收件人 UI 尚未接线。CAS 已有按最后上传/读取时间的 TTL 清扫。
- **Admin Web**：浏览器已可用 SAS 配对解锁并发送文本/文件（P1 功能，不属于 P0）；发送页已支持文本与文件的“全部设备 / 多选收件人”；Playwright 浏览器 E2E 已覆盖登录、“仅登录不能发送”、SAS 解锁后发送文本 ClipPut 与文件（T40：真实 trusted device 接收并校验字节）、Web 成员撤销后重连被拒（T41）；浏览器文件发送已改为 1 MiB 分片读取 + `StreamingFastCDC`，不再把整个文件读入内存；超过 512 块的 offer 先只带 manifest digest；接收方回 `FileAccept.needManifest` 后，发送方补发 manifest-only FileOffer（延续 Go 实现的清单交换流程）。
- **文件传输增强**：`necto send --to` 已支持按设备 id/唯一前缀/显示名定向收件人，`--wait` 可等待并打印传输最终状态与字节进度；桌面文件历史显示接收端与发送端的 `bytes_done/size` 进度，并可取消进行中的传输。`file.upload_policy=lazy` 已接入桌面和 CLI：发送方先发 offer，收到接受后上传，接收端用 ChunkFetch 轮询；发送端每块写入 `transfers.bytes_done`，部分上传在重连/重启后从持久前缀继续。每个文件的 `sent_to` 投递账本/收件人筛选、eager 上传失败后的撤回重试与 NAS 配额强校验仍未完成。
- **P2**：文件夹双向增量同步、版本/冲突副本、回收站、Windows 大文件惰性粘贴尚未开始。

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

### 四端打包（`make`）

仓库根目录的 `Makefile` 调用 `scripts/build-release.sh`，把四端产物**直接平铺**到 `dist/necto-<version>/`，文件名带上端、版本、平台与架构，并生成 `manifest.json`、`README.md` 与 `SHA256SUMS`：

```sh
make                   # Windows 桌面 + macOS 桌面 + Android + NAS（裸包与 Docker 镜像）
make windows           # 只打某一端：make windows / macos / android / nas / docker
make nas               # 只打 NAS：裸包 + Docker 镜像
make docker            # 只打 NAS 的 Docker 镜像 tar
make clean             # 删除 $(OUT)
OUT=dist/nightly make  # 自定义输出目录
```

| 端 | 产物 |
| --- | --- |
| Windows 桌面 | `necto-desktop-<version>-windows-amd64.zip`（`necto-desktop.exe` + `necto.exe`） |
| macOS 桌面 | `necto-desktop-<version>-macos-<arm64\|amd64>.zip`（`Necto.app` + `necto` CLI，默认本机架构） |
| Android | `necto-mobile-<version>-android-universal.apk`（四个 ABI 的 release 包，使用 debug keystore 签名） |
| NAS | `necto-nas-<version>-linux-amd64.tar.gz`、`necto-nas-<version>-linux-arm64.tar.gz`（`nectod` + `necto` + 配置样例 + systemd unit） |
| NAS Docker 镜像 | `necto-nectod-<version>-linux-<amd64\|arm64>.tar`（`docker load -i` 导入；镜像名 `necto-nectod:<version>`，scratch、无 shell，入口 `/nectod`，健康检查 `/usr/local/bin/necto-health`） |

前置：Go 1.23+、Node 22+、pnpm 11、`zip`；Android 需要 JDK 17、Android SDK、NDK 26.1 与 build-tools 35；NAS Docker 镜像需要可用的 `docker`（`docker buildx` 可用时优先使用）。桌面端需要与 `go.mod` 一致的 Wails CLI：脚本会按顺序检查 `NECTO_WAILS`、`.cache/tools/bin/wails` 和 `PATH` 中的 `wails`，版本不匹配时自动 `go install` `go.mod` 要求的版本到 `.cache/tools`。脚本可在 macOS、Linux 或 WSL 上执行；macOS 桌面只能在 macOS 上构建（其它环境 `make` 会跳过并提示，`make macos` 直接报错）。缺 `apps/mobile/node_modules` 时脚本会先执行 `npm ci`。Docker 镜像直接用本次编译出的二进制与 `FROM scratch` 打包，不依赖从外部拉取基础镜像；没有 Docker 时 `make` 会跳过镜像并提示，只在 `make docker` 时报错。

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
