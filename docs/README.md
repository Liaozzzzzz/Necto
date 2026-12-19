# Necto 设计文档 · 索引

这是 [design.md](../design.md) 的**细化层**。design.md 是概念视图（why / what），这里回答 how / exactly。

| 文档 | 管什么 | 先看哪节 |
|---|---|---|
| [decisions.md](./decisions.md) | **ADR**：把 design.md §13 的"倾向"变成决定，含代价与重审条件 | ADR-0001（传输）、ADR-0007（加密）、ADR-0008（去重）、ADR-0019（移动端不用 gomobile） |
| [stack.md](./stack.md) | **v0.5 技术栈总览**：Go 核心（桌面/NAS）+ Wails 桌面 + React Native（`core-ts` + QUIC 桥）+ Go daemon + Vite/React Web。复用边界、依赖白名单、构建与风险 | §2 技术栈矩阵 / §3 复用边界 / §7 风险 |
| [protocol.md](./protocol.md) | 线协议 `necto/1` 字段级：帧、握手、信封、消息、错误码、存储转发语义 | §3 帧 / §4 握手 / §5 信封 / §7 消息字段 |
| [security.md](./security.md) | 密钥层级、握手安全属性、配对（QR/SAS）、轮换撤销、威胁模型 | §1 密钥 / §4 配对 / §5 轮换 |
| [storage.md](./storage.md) | 设备库与 NAS 库的 SQLite schema、CAS 布局、GC/配额、迁移 | §3 本地表 / §4 hub 表 / §5 GC |
| [clipboard.md](./clipboard.md) | 剪贴板管道：捕获/判重/发布/应用，防回环，敏感内容，历史 | §1 管道 / §5 防回环 / §9 时序 |
| [transfer.md](./transfer.md) | CDC 分块、块加密与去重、清单、drop 流程、断点续传、惰性粘贴 spike | §3 块加密 / §4 清单 / §5 时序 / §9.1 ChunkFetch |
| [platform.md](./platform.md) | 四端集成：进程、权限、自启动、剪贴板 API、安装分发 | §1 Windows / §2 macOS / §3 Android / §4 NAS |
| [desktop.md](./desktop.md) | **桌面端现状**：Wails 2 壳、本机剪贴板历史、托盘/设置、已实现范围与缺口 | §1 已实现 / §2 尚未实现 / §4 构建 |
| [mobile.md](./mobile.md) | **移动端现状**：RN 0.77 壳、Keystore、分享/磁贴/前台服务、QUIC 桥与缺口 | §1 已实现 / §2 验证 / §3 仍缺 |
| [core.md](./core.md) | **共享 Go 核心现状**：codec / ids / crypto / frame / handshake 基础层与 golden vectors；尚未实现的包 | §1 已实现 / §2 下一步 |
| [runtime.md](./runtime.md) | `nectod` 启动顺序、`necto.toml` 全键表、IPC（JSON-RPC）、CLI | §1 启动 / §2 配置 / §3 IPC / §4 CLI |
| [testing.md](./testing.md) | P0 验收拆成用例（T01–T34）、golden vectors、CI 矩阵、手工清单 | §1 验收映射 / §4 向量 / §6 手工清单 |
| [acceptance-p0.md](./acceptance-p0.md) | P0 真机验收：交付包、环境、逐项步骤、证据与判定 | §3 安装 / §4 配对 / §5 A1–A4 |
| [ugreen-ugos-pro.md](./ugreen-ugos-pro.md) | 绿联 UGOS Pro：Docker 镜像导入、Compose 项目、首次配对与排错 | §2 镜像 / §4 Compose / §5 配对 |
| [plan.md](./plan.md) | **剩余增强实现计划**：KeyAck、ClipAck/deliveries、lazy/上传进度、富格式剪贴板、手机 QUIC 的阶段清单与验收 | 进度总览 / 各阶段实现清单 |

## 阅读路径

- **只想理解产品**：design.md 就够。
- **要写代码**：design.md §7–§10 → protocol.md §3–§7 → 对应模块文档（clipboard / transfer / storage）→ runtime.md §1–§2。
- **要评审安全**：security.md（尤其 §8 威胁模型）→ protocol.md §4/§5 → decisions.md ADR-0007/0008。
- **要排期**：design.md §12 → testing.md §1（验收=用例）→ decisions.md 的"代价"与"重审条件"。
- **要开工 / 选型**：[stack.md](./stack.md) → [decisions.md](./decisions.md) ADR-0017/0019 → 对应平台文档。
- **要改技术栈**：先看 [decisions.md](./decisions.md) 的 ADR 记录格式（推翻不删，追加新条目）。

## 技术栈一览（v0.5）

| 面 | 技术 |
|---|---|
| 共享核心（桌面/NAS） | **Go**（`go 1.23+`，纯 Go 优先）——`necto-core` |
| 桌面 | **Go + Wails 2**，前端 **React + TypeScript + Vite**（Windows / macOS） |
| 移动 | **React Native（TS）**：Android 实现；**iOS 仅可编译壳**；**TypeScript 核心 `core-ts`** + **薄 QUIC 桥**（c-shared + JNI 封 `quic-go`，不用 gomobile） |
| NAS | **Go** `nectod` 常驻服务 + **Vite + React** 管理页（`go:embed`） |
| 传输（桌面/NAS） | `quic-go`（QUIC + TLS 1.3） |
| 传输（移动） | **QUIC**（与桌面同一绑定，`lan`/`direct`/`relay` + mDNS）；**WSS 回退** → NAS `/ws/v1` |
| 存储 | SQLite（Go：`modernc.org/sqlite`；移动：RN SQLite 库）+ 内容寻址目录 |

> 2026-12-18 按用户要求从 Rust/Tauri/UniFFI 切换而来（ADR-0017）；同日按用户意见去掉 gomobile，移动端改走 TS 核心（ADR-0019）；随后按用户要求把移动端加回 QUIC（ADR-0020，WSS 降为回退）。旧的 ADR-0003 保留为"已推翻"的历史记录。

## 术语表

| 词 | 含义 |
|---|---|
| **knot** | 一个信任组（一台 NAS 一个 knot）。成员共享 `knot_key`，组内无隔离。 |
| **knot_key[epoch]** | 组根密钥。唯一要轮换的密钥；内容层子密钥都由它派生。 |
| **epoch** | knot_key 的代数；轮换 +1。旧 epoch 的 key 保留 30 天。 |
| **device_id** | `BLAKE3("necto/1/device" ‖ Ed25519 公钥)[0..16]`。不是凭据，身份靠握手签名。 |
| **identity key** | 每设备一对 Ed25519（签名）+ 一对 X25519（DH），存 OS keystore。 |
| **Envelope（信封）** | 内容层单位：明文头 + 内容层密文 body。NAS 只存/转它，解不开。 |
| **content_id** | 内容地址（`kind` + 归一化字节的 BLAKE3），跨设备稳定，去重用。 |
| **event_id** | 一次"复制"的 ID（UUIDv7）。同内容复制两次 → 两个 event、一个 content。 |
| **msg_id** | 信封/消息的幂等键（UUIDv7）。 |
| **seq** | 每设备单调递增的事件序号；仅同一 origin 内排序用。 |
| **cid** | 明文块的 BLAKE3（收敛加密的密钥输入）。在加密的清单里，NAS 看不到。 |
| **chunk_id** | 密文块的 BLAKE3。NAS 的 CAS 地址/去重键。 |
| **blob_id** | 整个文件明文的 BLAKE3。`FileDone` 校验用。 |
| **manifest** | 加密的文件清单：name/size/chunks（含 `cid`、`chunk_id`、offset…）。 |
| **drop** | P0 的文件投递模式（一次性，无冲突）。 |
| **eager / lazy** | 块何时上传：发 offer 前（默认）/ 接受后。 |
| **SEALED** | 会话层加密帧；里面是 Envelope 或 Control。 |
| **SAS** | 6 位短认证串，配对时两端比对，防中间人。 |
| **join_token** | QR 里的一次性 256 位令牌（TTL 5 min）。 |
| **DevList** | 在线/成员设备列表消息（走 SEALED，不落 NAS）。 |
| **KeyGrant** | 用收件人 X25519 公钥包裹的 `knot_key[epoch]` 分发消息（不经内容层信封）。 |
| **CRL** | 撤销设备列表：NAS 拒握手，接收端拒内容。 |
| **inbox / outbox** | NAS 的每设备投递队列 / 设备的待发队列。 |
| **applied_fingerprints** | 本端写入剪贴板后登记的指纹，系统事件回来时据此吞掉。 |
| **ChunkFetch** | B 从 NAS 的 CAS 拉块的消息（eager 投递下 A 不在线也能取）。 |
| **necto-core** | 共享 Go 模块：协议、握手、加密、分块、同步引擎、存储。**桌面/NAS 直接 import**；移动端不复用它。 |
| **core-ts** | TypeScript 协议核心（pnpm workspace 包）：移动端（RN 的 JS 线程）与 **admin web 发送**共用。与 Go core 各自实现 `necto/1`，靠 golden vectors 保持一致。**不用 gomobile**。 |
| **quicbridge** | 薄 QUIC 原生桥：Go 的 c-shared（`quic-go` 的 dial/listen/stream/exporter）+ Kotlin JNI。移动端 QUIC 主传输靠它，桥不含 necto 协议。 |
| **WSS 绑定** | `wss://<nas>:<web-port>/ws/v1`，一条 WS 二进制消息 = 一个 necto 帧；握手 `binding_method=0x02` + ephemeral X25519。移动端的 UDP 回退用；**admin web 发送始终用它**。 |
| **web 成员** | `platform=5` 的 knot 成员：admin web 用已信任设备的 SAS 配对解锁后，浏览器生成身份并拿到 `knot_key`。可发送 `ClipPut` / `FileOffer`。管理员账号登录不等于它。 |
| **Wails** | Go 的桌面应用框架：Go 后端 + WebView（WebView2 / WKWebView）。本项目的桌面壳。 |
| **React Native** | 移动 UI 框架（TypeScript）。Android 是唯一实现目标；iOS 只留空壳。 |
| **Vite + React** | 桌面前端与 NAS 管理页的统一前端栈（TypeScript）。NAS 侧构建产物由 `go:embed` 内嵌。 |

## 约定

- **「必须」/「不得」** = 规范要求；**「建议」** = 默认值可配；**「P0/P1/P2」** 沿用 design.md §12 的里程碑。
- 文档里标 ⚠️ 的是**已知不确定项 / 待验证**，不是结论（沿用 design.md 尾注）。
- 字段表是权威；与 design.md 冲突以细化文档为准（design.md 是概念视图，保持可读）。
- 所有 schema / 字段的变更要同时改：实现、文档、golden vector（[testing.md](./testing.md) §4）。

## 文档状态

| 文档 | 版本 | 说明 |
|---|---|---|
| design.md | v0.8 | 概念视图；技术栈重置 + 移动端 QUIC + admin web 发送 + 账号密码登录 + 单独 Docker 部署 |
| decisions.md | 2026-12-18 | ADR-0001 … ADR-0024（ADR-0003 已推翻 → ADR-0017；ADR-0018 已修订 → ADR-0019；ADR-0019 传输 → ADR-0020） |
| stack.md | v0.5 | 技术栈总览（Go 桌面/NAS + Wails + RN `core-ts` + QUIC 桥 + Vite/React Web） |
| security.md | v0.3 | 密钥/配对/轮换/威胁模型；配对 transcript 绑定双方 X25519 公钥；首次接入握手与 keys.db 加密布局；轮换/撤销核心实现现状 |
| storage.md | v0.3 | SQLite DDL + GC；keys.db v1（device_identity / knot_keys）；localstore v0003 peers 实现子集 |
| clipboard.md | v0.1 | 管道 + 平台映射 + 防回环 |
| transfer.md | v0.1 | CDC + 块加密 + 清单 + 惰性粘贴 spike |
| protocol.md | v0.14 | 字段级 + QUIC 绑定含移动端 + WSS 绑定（§2.5：移动端回退 / admin web）+ 握手 `eph_pub`（§4.2/4.3）+ `platform=5 web`；§5.1 签名输入改为 `AAD_bytes ‖ nonce ‖ canonical_cbor(msg)`；§7.4 ChunkRef 五字段（含 cid）；§7.9 KeyGrant 的 key_material/AAD 定稿；§7.3 ClipFetchResult 空 payload 规则；§4.6 配对 transcript 绑定 x_pub、`wrap_C` 字节布局定稿；§7.9 KeyAck.grant_id 定义；v0.12 首次接入 Hello/HelloAck `id_pub` 与未配对会话策略；v0.13 KeyRotate/Revoke；v0.14 配对 QR URI 编码/严格解析 |
| platform.md | v0.5 | 四端集成（Wails / React Native + `core-ts` + QUIC 桥 / NAS Web） |
| runtime.md | v0.5 | 运行时 + 配置 + IPC + CLI（Go）；移动端 `core-ts` 无 IPC、QUIC 主传输 |
| testing.md | v0.5 | 验收映射 + 用例 T01–T45 + 双实现 golden + Go/Node CI 矩阵 |
