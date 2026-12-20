# Necto 设计文档

> **一句话**：把你的 Windows、Android、macOS 和 NAS 系成一个结——复制的东西、拖进去的文件，在四端之间即时可见。
>
> 英文 slogan：*Tie your devices into one knot.*

| 项 | 值 |
|---|---|
| 版本 | v0.8（概念视图 + 细化文档 + admin web 可单独 Docker 部署） |
| 日期 | 2026-12-18 |
| 状态 | 设计阶段，未开工（§13 的 D1–D5 已拍板，见 docs/decisions.md） |
| 产品名 | **Necto**（中文：结绳） |
| 目标平台 | Windows / Android / macOS / NAS（Linux，无头）；**iOS 预留壳，暂不实现** |

> **细化文档已补齐**，入口：[docs/README.md](docs/README.md)（总索引 + 术语表）。
>
> | 文档 | 内容 |
> |---|---|
> | [docs/decisions.md](docs/decisions.md) | ADR：D1–D5 的决定、代价、重审条件 |
> | [docs/stack.md](docs/stack.md) | **v0.5 技术栈总览**：Go 核心（桌面/NAS）+ Wails + React Native（`core-ts` + QUIC 桥）+ Go daemon + Vite/React Web |
> | [docs/protocol.md](docs/protocol.md) | 线协议字段级（帧 / 握手 / 信封 / 消息 / 错误码） |
> | [docs/security.md](docs/security.md) | 密钥层级、配对、轮换撤销、威胁模型 |
> | [docs/storage.md](docs/storage.md) | 设备库与 NAS 库 DDL、CAS、GC |
> | [docs/clipboard.md](docs/clipboard.md) | 剪贴板管道、防回环、敏感内容 |
> | [docs/transfer.md](docs/transfer.md) | 分块、收敛加密、清单、drop、惰性粘贴 spike |
> | [docs/platform.md](docs/platform.md) | 四端集成细节 |
> | [docs/runtime.md](docs/runtime.md) | 启动顺序、`necto.toml`、IPC、CLI |
> | [docs/testing.md](docs/testing.md) | 验收→用例映射、golden vectors、CI |
>
> 本文保持概念视图（why / what）；**字段与 schema 以细化文档为准**。

---

## 目录

1. [产品定位](#1-产品定位)
2. [命名](#2-命名)
3. [竞品格局](#3-竞品格局)
4. [总体架构](#4-总体架构)
5. [四端能力矩阵与硬约束](#5-四端能力矩阵与硬约束)
6. [传输层](#6-传输层)
7. [剪贴板同步设计](#7-剪贴板同步设计)
8. [文件同步设计](#8-文件同步设计)
9. [安全模型](#9-安全模型)
10. [协议草案](#10-协议草案)
11. [功能路线（可玩性）](#11-功能路线可玩性)
12. [里程碑](#12-里程碑)
13. [待定决策](#13-待定决策)
14. [风险清单](#14-风险清单)
15. [附录：仓库结构](#15-附录仓库结构)

---

## 1. 产品定位

### 1.1 它是什么

一个**自托管、端到端加密的跨设备信息总线**。核心是两件事：

- **剪贴板同步**：在一台设备上复制，在另一台上粘贴。
- **文件共享**：投递、同步、备份，以 NAS 为常驻节点。

NAS 不是"第四个客户端"，而是**永远在线的那个节点**：它是会合点、中继、存储，以及离线消息的队列。

### 1.2 与现有产品的差异

一句话：**别人的同步是"发过去"，我们的是"放进去"。**

主流工具是**瞬时的**——A 直接推给 B，B 不在线就失败。Necto 是**持久的**——东西先落到一个永远在的地方，谁上线谁取。这个差别带来三个能力：

1. 手机离线时 PC 发的东西不会丢。
2. 大文件可以后台慢慢传，不占着界面。
3. 有一份历史，可以回看、回溯、重取。

### 1.3 设计信条

按优先级排列，冲突时上位胜出：

1. **NAS 是常在线节点，不是客户端。** 任何"必须两端同时在线"的设计都要重新想。
2. **协议先行。** 先定线格式，再写 UI。四个 UI 是四个消费者，不是四个产品。
3. **核心只写一遍（有明确例外）。** 发现、传输、分块、加密、冲突处理全部在一个 **Go 模块 `necto-core`** 里，桌面与 NAS 直接 import；**移动端 React Native 是独立的 TypeScript 核心 `core-ts`**——同一份 `necto/1` 协议 + golden vectors，经薄 QUIC 桥接入同一套 QUIC 绑定（ADR-0020）；WSS 只作回退。
4. **剪贴板是私密的。** 默认不越界；可疑内容默认不同步；永远有一键暂停。
5. **大文件不走剪贴板通道。** 剪贴板只传轻量描述符，真实字节走文件通道。
6. **手动优于自动。** 在系统限制死的地方（尤其 Android），让用户点一下，比和系统打架强。

---

## 2. 命名

### 2.1 定名：Necto / 结绳

| 维度 | 内容 |
|---|---|
| 词源 | 拉丁语 `nectere`——系、结、连接。`connect`、`annex`、`nexus`、`nectary` 同源 |
| 语义 | 同时覆盖两件事：**连上**，以及**系成死结、不会散** |
| 中文名 | **结绳**——结绳记事，人类最早的信息记录与传递方式。四根绳（四端），一个结（NAS） |
| 判定理由 | `nexus` 被用滥、`nodus` 已被占，`necto` 是中间那块空地 |

### 2.2 命名系统

整套命名对齐，这是好项目名的标志——名字、命令、进程、协议、配置全都自洽：

| 用途 | 名称 |
|---|---|
| 产品名 | Necto |
| 守护进程 | `nectod`（NAS 与所有客户端都跑它） |
| 命令行 | `necto` |
| 共享核心库 | `necto-core` |
| 协议标识 | `necto/1` |
| 配置 | `necto.toml` |
| 数据目录 | 平台原生数据根（NAS：`/var/lib/necto`），见 docs/storage.md §1 |
| 配对二维码 schema | `necto://pair?...` |

**CLI 动词表**（先定形，实现按里程碑推进）：

```
necto pair                     # 生成/扫描配对码
necto clip                     # 打印当前共享剪贴板内容
necto clip --push <file>       # 推一段文本/文件到剪贴板
necto send <path> [--to dev]   # 投递文件，默认全端可见
necto pull <id>                # 从 NAS 取回
necto ls                       # 列出在线设备与待取项
necto pin <id>                 # 钉住，不进回收站
necto status                   # 诊断：发现/连接/中继/队列
necto paused on|off            # 全局暂停同步
```

### 2.3 备选与取舍

| 名字 | 词源 / 含义 | 优点 | 弃用原因 |
|---|---|---|---|
| **Texo / 织** | 拉丁 `texere` = 编织，`text`/`textile`/`context` 同源 | 双关极美：**text 本义就是"织出来的"** | 语义偏抽象，需一句解释；留作备选 |
| **Veho / 载** | 拉丁 `vehere` = 承载，`vehicle` 同源 | "载"字极准：承载、装载、载入 | 动词化不顺手 |
| **Weft / 纬** | 经纬：设备是经线（固定），数据是纬线（穿梭） | 语义最喜欢 | npm + crates + 一个 Chrome 插件三重撞车 |
| **Isthmus / 地峡** | 两块大陆间最窄的通道 | 隐喻精准 | 拼写成本太高，念了没人会拼 |
| **Nodus / 结** | 拉丁 `nodus` = 结，`node` 的词源 | 词源暗合"节点" | crates.io 上已有活跃的 Rust CLI 包管理器 |
| **Ferry / 摆渡** | store-and-forward 的完美隐喻，可当动词 | 语义最佳 | **已存在同款商业产品**，见下 |

### 2.4 命名体检记录（2026-12-18 实测）

查询源：`registry.npmjs.org/<name>/latest`、`crates.io/api/v1/crates/<name>`、`api.github.com/users/<name>`。

| 名字 | npm | crates.io | GitHub | 结论 |
|---|---|---|---|---|
| `weft` | 占（Google Fonts 封装） | 占（模板引擎） | 占 | 弃 |
| `nodus` | 占（Nest 框架） | **占且活跃**（Rust agent 包管理器 v0.5.x） | 占 | 弃 |
| `ferry` | 占（React 路由） | 占 | 占 | 弃 |
| `causeway` | 占（Redis 路由） | 占 | 占 | 弃 |
| `necto` | 占（redux 工具，2019 死项目） | 占（个位数下载） | 占（普通用户，非组织） | **可用**，见下 |
| `veho` | 占（数组糖） | 占 | 占 | 备选可用 |
| `texo` | 占（不可变列表） | 占 | 占（空组织） | 备选可用 |

**关键判断：包名被占不是真问题，同领域撞名才是。**

- 短英文词在 npm 上 100% 被占，且多半是早年死掉的 JS 库——不构成认知冲突。
- 当时按 Rust 生态核查：`necto-core` / `nectod` / `necto-cli` **全部为空**，主名被占零痛感。**v0.3 起栈改为 Go**，Go module 路径（`github.com/<org>/necto`）未核查——开工前补一次（不影响本文的设计结论）。
- 真正的红线只有两条：**同领域有活跃产品**、**商标已注册**。
- 需要单独核查（未做）：`necto` / `necto.app` / `necto.dev` 域名，以及"剪贴板同步"类目下的商标。

---

## 3. 竞品格局

| 产品 | 覆盖 | 缺口（我们的机会） |
|---|---|---|
| **Ferry**（[ferryclip.com](https://ferryclip.com/)） | Win / Mac / iPhone / Android，剪贴板历史 + 同步、扫码配对、E2E、免费+同步付费 | **明确声明"不是传文件的工具"**；无常在线节点，手机离线即断 |
| KDE Connect / GSConnect | Linux + Android 很强 | macOS/Windows 支持弱；无 store-and-forward；配置繁琐 |
| Syncthing | 文件同步强、去中心化扎实 | 没有剪贴板/通知；无"投递"式体验 |
| LocalSend | 文件投递体验好 | 一次性传输；无持续同步；无剪贴板 |
| Deskflow / Synergy | 键鼠共享（KVM） | 只解决输入设备 |
| Tailscale / Headscale | 组网 | 只到网络层，不碰应用层语义 |
| Phone Link / Unison | Win + Android | 绑微软账号；无 macOS/NAS；不可自托管 |
| Apple 通用剪贴板 | Apple 生态内 | 跨厂商不可用，需同 Apple ID + 蓝牙 + Handoff |

**空位结论**：自托管 + 端到端加密 + 以 NAS 为中心的 Windows / Android / macOS 三端信息总线，目前没有人把这个组合做完整。

⚠️ 重要：Ferry 已证明"剪贴板同步"这个子集有付费市场。它的两个结构性缺陷——无常在线节点、不做文件——正好是 NAS 论点的落点。**定位上要主动打这两点，而不是回避这个竞品。**

---

## 4. 总体架构

### 4.1 拓扑

```
                    ┌─────────────── NAS (Linux, 无头) ───────────────┐
                    │  nectod (Go)：rendezvous / relay / store         │
                    │  Web：Vite + React（go:embed 进 nectod）         │
                    └───┬──────────────┬───────────────┬─────────────┘
              │ QUIC/TLS(桌面) │ QUIC(移动)     │
              ┌─────────┴──┐   ┌───────┴────┐   ┌──────┴───────────┐
              │  Windows   │   │   macOS    │   │   Android        │
              │  Wails 2   │   │  Wails 2   │   │ React Native     │
              │  (Go 后端)  │   │ (Go 后端)   │   │ (TS) + Kotlin 模块│
              │ React+Vite │   │ React+Vite │   │ core-ts → QUIC桥  │
              └────────────┘   └────────────┘   └──────────────────┘
                        └── necto-core (Go，桌面/NAS) ── core-ts (TS，移动) ──┘
              iOS：React Native 壳（可编译，暂不实现，不进验收）
```

### 4.2 进程与仓库划分

| 层 | 技术 | 职责 |
|---|---|---|
| `core/`（`necto-core`） | **Go**（纯 Go 优先） | 桌面/NAS 的发现、连接、协议编解码、分块、加密、剪贴板数据模型、冲突处理 |
| `nectod` | **Go** | 把 core 跑成常驻服务：本地 IPC（Unix socket / Named Pipe）、队列、文件监听、内嵌 Web |
| `necto`（CLI） | **Go** | 命令行客户端，走本地 IPC |
| 桌面壳 | **Go + Wails 2**，前端 **React + TS + Vite** | 托盘图标、设置页、剪贴板历史面板、拖放目标 |
| Android | **React Native（TS）** + **TypeScript 核心 `core-ts`** + Kotlin 原生模块 + 薄 QUIC 桥 | 前台服务、分享入口、磁贴、通知监听；QUIC（`lan`/`direct`/`relay`），WSS 回退 |
| iOS（预留） | React Native 壳，可编译、不实现 | — |
| NAS | 同一份 `nectod` + **Vite + React** 管理页 | Docker 镜像 + 版本/回收站 + WebDAV |

**为什么 Go 核心 + 薄壳**：

- 剪贴板/文件监听是平台 API，任何跨平台 UI 框架都要写原生胶水，省不掉。
- 网络、分块、加密是纯逻辑，写两遍就是两份 bug。
- 桌面（Wails）与 NAS 都直接 import 同一个 Go core；**移动端不复用 Go core**（ADR-0019，去掉了 gomobile）：React Native 里的 **`core-ts`** 按同一份 `necto/1` 规范实现。**传输**上它通过一个薄 QUIC 桥（`c-shared` + JNI 封 `quic-go`，ADR-0020）接入**与桌面相同的 QUIC 绑定**（`lan`/`direct`/`relay` 三态 + mDNS），WSS 仅作回退。**这是"核心只写一遍"的明确让步**：Go + TS 两份实现，靠 golden vectors + 互操作测试保持一致。
- 前端统一在 **React + TypeScript + Vite** 生态：Wails WebView 前端、NAS 管理页；移动是 React Native（共享 TS 类型，不共享 DOM 组件）。

**栈重置（2026-12-18）**：之前选的是 Rust + Tauri + Kotlin/UniFFI。现按用户要求改为 Go + Wails + React Native + Go daemon + Vite/React Web；移动端不用 gomobile，改用 TypeScript 核心；**随后按用户要求把移动端加回 QUIC**（薄原生桥，ADR-0020），WSS 降为回退。完整理由与代价 → [docs/stack.md](docs/stack.md)、[docs/decisions.md](docs/decisions.md) ADR-0017/0019/0020。**iOS 目前只保留可编译的空壳，不做功能。**

### 4.3 核心依赖（Go 桌面/NAS + TypeScript 移动）

| 用途 | 选择 |
|---|---|
| 传输 | `quic-go`（QUIC + TLS 1.3）；`quic-go` 不自带打洞 |
| 局域网发现 | `grandcat/zeroconf`（纯 Go mDNS） |
| 哈希 | `lukechampine.com/blake3` |
| 分块 | FastCDC（纯 Go 实现，参数与切点用 golden 向量冻结） |
| 加密 | `x/crypto/chacha20poly1305`（XChaCha20-Poly1305）+ `crypto/ed25519` / `x/crypto/curve25519` / `x/crypto/hkdf` |
| 序列化 | `fxamacker/cbor/v2`（CBOR，自写规范编码器） |
| 本地库 | `modernc.org/sqlite`（纯 Go，**不是** mattn/go-sqlite3） |
| 文件监听 | `fsnotify` |
| 剪贴板 | 平台原生：Windows API（`x/sys/windows`）/ macOS cgo+ObjC 小桥 / Android Kotlin 原生模块 |
| 压缩 | `klauspost/compress/zstd` |
| 移动核心 | **`core-ts`（TypeScript）**：`@noble/ciphers`、`@noble/hashes`、`@noble/curves`、CBOR 库 |
| 移动传输 | **QUIC**（经 `quicbridge` c-shared + JNI 封 `quic-go`，同一 `binding_method=0x01` + exporter）；**WSS 回退** `/ws/v1`；发现用 Android `NsdManager` |
| 桌面 | Wails 2（Go 后端 + React/TS/Vite 前端） |

> Go 依赖白名单（ADR-0018，已修订：纯 Go 优先而非强制）与移动 TS 白名单（ADR-0019）→ [docs/decisions.md](docs/decisions.md)；栈总览 → [docs/stack.md](docs/stack.md) §5。WSS 回退绑定 → [docs/protocol.md](docs/protocol.md) §2.5；移动端 QUIC 桥 → ADR-0020。

---

## 5. 四端能力矩阵与硬约束

### 5.1 矩阵

| 能力 | Windows | macOS | Android | NAS |
|---|---|---|---|---|
| 读剪贴板 | ✅ 免权限 | ✅ 免 TCC（轮询 `changeCount`） | ❌ **后台读不到** | — |
| 写剪贴板 | ✅ | ✅ | ✅ | — |
| 文件拖放目标 | ✅ | ✅ | ✅（分享入口） | — |
| 后台常驻 | ✅ 托盘 | ✅ 菜单栏 agent | ⚠️ 前台服务 + 厂商杀后台 | ✅ 原生 |
| 自动启动 | 注册表/启动项 | LaunchAgent | 开机自启（受限） | systemd/Docker |
| 大文件惰性粘贴 | ✅ `CFSTR_FILECONTENTS` | ✅ `NSPasteboardItemDataProvider` | ✅ `FileProvider` content URI | — |

### 5.2 各平台注意事项

**Windows**

- `AddClipboardFormatListener` 需要消息循环，且**必须在用户会话内运行**。Session 0 的服务读不到剪贴板 → 做成登录自启的托盘程序，**不要做 Windows 服务**。
- 发布签名：无 EV 证书会被 SmartScreen 拦。可先用未签名 + 说明页过渡。

**macOS**

- 轮询 `NSPasteboard.general.changeCount` 无需任何授权。
- 若要"自动粘贴进前台 App"（`CGEvent` 模拟 ⌘V），需要辅助功能（Accessibility）授权——**列为可选增强，不作默认路径**。
- 分发需公证（Apple Developer $99/年），否则 Gatekeeper 拦。

**Android**

- 后台读剪贴板自 Android 10 起被系统封死；Android 13+ 读取还会弹系统提示。
- 后台保活是持久战：需要前台服务 + 电池优化白名单引导；国产 ROM 还需额外的自启动权限。
- 分发：Play 商店 vs 侧载 APK，两条路都要考虑（侧载对自托管用户更友好）。

**NAS**

- 交付形态：单二进制 + Docker 镜像（`linux/amd64` + `linux/arm64`，覆盖群晖/威联通/树莓派）。
- 注意 Docker 挂载权限、SMB/NFS 与本地存储的边界。
- NAS 端只需要一个 Web 管理页，不需要 GUI 框架。

### 5.3 Android 剪贴板专项（最重要的约束）

**结论：Android 上的"自动读取"基本不可行，不要为它设计。**

| 方案 | 可行性 | 说明 |
|---|---|---|
| 后台 Service 读 | ❌ | Android 10+ 系统级封禁 |
| 默认输入法（IME）读 | ⚠️ 技术可行 | 要用户换输入法，接受度极低 |
| `AccessibilityService` | ⚠️ 可行但危险 | Play 商店政策风险，OEM 兼容性差，隐私上不可接受 |
| 分享菜单（Share Target） | ✅ 推荐 | 用户主动、零权限、体验稳定 |
| 快捷设置磁贴 | ✅ 推荐 | "把剪贴板发到 PC"一键触发 |
| 悬浮球 / 通知快捷动作 | ✅ 推荐 | 触发面更大 |

**设计取向：手势触发，而非全自动。** 用户"点了一下"这件事本身是安全特性——剪贴板里经常有密码。Android → PC 走分享/磁贴，PC → Android 直接推送（写方向没有限制）。

---

## 6. 传输层

### 6.1 发现

- **同局域网**：mDNS/DNS-SD 广播 `_necto._udp.local`，携带设备 ID、协议版本、公钥指纹前 8 字节。
- **跨网段**：由 NAS 的 rendezvous 提供在线设备列表，客户端定期心跳。
- 发现结果只用于"找到人"，实际连接一律加密。

### 6.2 连接与穿透

**v1 不自研 NAT 穿透。** 三条路线，按推荐度排序：

| 路线 | 做法 | 开发量 | 用户体验 | 结论 |
|---|---|---|---|---|
| **A. 依赖用户已有 overlay** | 要求装 Tailscale / 自建 Headscale | 最低（减 70%） | 需要用户多装一个东西 | **v1 选这条** |
| **B. 一体化打洞（Go 生态）** | QUIC + 打洞 + 中继，一个库/服务搞定 | 中 | 最好，零配置 | v1.5 评估目标（不绑定具体库） |
| **C. 自研 STUN/TURN + 打洞** | 全自己写 | 最高 | 可控 | 明确不做 |

传输用 QUIC 的理由（**桌面 / NAS / 移动端**，设备间同一套绑定）：多路复用（剪贴板小包不排队在大文件后面）、0-RTT 重连、连接迁移（手机 WiFi ↔ 4G 不断线）。

> v0.5：移动端与桌面一样走 QUIC 的三态寻址（`lan` / `direct` / `relay`），mDNS 用 Android `NsdManager`；`wss://<nas>/ws/v1` 只在 UDP 被封 / 反代环境时回退。移动端不做 relay 服务端。

> **细化决定（ADR-0001，v0.3 库名修订）**：用 **`quic-go`** 自组连接管理 + 三态寻址（`lan` / `direct` 用户 overlay / `relay` NAS 盲转发）。中继就是 NAS 自己；没有 overlay 又没公网 NAS 时跨网段不可用（明确的功能缺口）。上层藏在 Go 接口 `Transport` 后面，换实现不动上层。详见 [docs/decisions.md](docs/decisions.md) ADR-0001 与 [docs/protocol.md](docs/protocol.md) §2。

### 6.3 中继与存储转发

- 中继**只见密文**。中继节点无法解密任何内容，包括 NAS。
- 离线队列：目标设备不在线时，消息落 NAS 队列，上线后按序投递。
- 队列策略：剪贴板类消息设 TTL（默认 7 天），文件类消息保留至被取走或用户删除。

---

## 7. 剪贴板同步设计

### 7.1 数据模型

```text
struct ClipItem {
    id: Uuid,                    // 内容寻址 ID
    origin: DeviceId,            // 来源设备，用于防回环
    seq: u64,                    // 单调递增，冲突时裁决
    ts: i64,                     // 来源端时间（仅展示用，不参与排序）
    kind: ClipKind,              // Text | Html | Rtf | Image | Files
    payload: PayloadRef,         // 内联（小）或内容寻址（大）
    sensitive: bool,             // 命中敏感规则
    pinned: bool,
    ttl: Option<Duration>,
}

enum PayloadRef {
    Inline(Vec<u8>),             // 阈值以下，直接进消息
    Blob { hash: Blake3, len: u64 },  // 阈值以上，走文件通道
}
```

内联阈值建议 **256 KiB**：再大就走 blob 通道，剪贴板消息本身永远是小包。

> **细化（ADR-0009）**：`ClipItem` 是概念模型。正式结构把"一次复制"（`event_id`、`origin`、`seq`）与"一段内容"（`content_id`、`kind`、`payload`）**分成两张表、两种消息**——同内容复制两次 = 两个 event、一份 content。见 [docs/clipboard.md](docs/clipboard.md) §2 与 [docs/protocol.md](docs/protocol.md) §7.1（含 `content_id` 定义与 `PayloadRef` 四字段）。

### 7.2 格式映射

| 语义 | Windows | macOS | Android |
|---|---|---|---|
| 纯文本 | `CF_UNICODETEXT` | `public.utf8-plain-text` | `text/plain` |
| HTML | `CF_HTML`（带 header 偏移量，坑） | `public.html` | `text/html` |
| RTF | `Rich Text Format` | `public.rtf` | — |
| 图片 | `CF_DIB` / `PNG` | `public.png` / `public.tiff` | `image/*` |
| 文件列表 | `CF_HDROP` | `public.file-url` 列表 | `content://` URI 列表 |
| 敏感标记 | `ExcludeClipboardContentFromMonitorProcessing` | `org.nspasteboard.ConcealedType` | `ClipDescription.EXTRA_IS_SENSITIVE` |

映射原则：

1. **降级要可见**。目标端不支持 HTML 就退纯文本，并在历史里标注"已降级"，不要静默丢内容。
2. `CF_HTML` 的 `StartHTML/EndHTML` 偏移量必须重算，跨端粘贴 HTML 最常见 bug 就在这。
3. 图片统一转 PNG 中转，避免 DIB/TIFF 的字节序问题（体积换正确性）。

### 7.3 防回环

三个机制叠加，不靠时间窗口：

1. **origin 标记**：消息带来源 `DeviceId`，收到自己发的直接丢弃。
2. **内容哈希**：`(kind, hash)` 相同视为同一内容，不重复应用。
3. **应用抑制**：本端写入剪贴板导致的 `changeCount`/`WM_CLIPBOARDUPDATE` 事件，在写入时预先登记指纹，事件回来时匹配并吞掉。

> 只靠"最近 N 秒内我写过"这种时间窗口会在慢网络下翻车，必须用指纹匹配。

### 7.4 敏感内容

**默认尊重系统标记，永不覆盖。**

- 读到 `ExcludeClipboardContentFromMonitorProcessing`（Win）/ `org.nspasteboard.ConcealedType`（macOS）/ `EXTRA_IS_SENSITIVE`（Android）→ **不同步、不入库、不显示**。
- 本地启发式检测（仅在无系统标记时）：私钥块、`AKIA`/`ghp_`/`sk-` 前缀、高熵字符串 + 短长度、疑似密码字段。命中则标记 `sensitive`，默认只在本地保存，跨端需手动确认。
- 全局暂停开关：`necto paused on`，托盘/磁贴一键。

### 7.5 大文件惰性引用（关键技术点）

复制大文件时，**不传字节，只传描述符**；对端粘贴的瞬间才开始拉取。

| 平台 | 机制 | 注意事项 |
|---|---|---|
| Windows | `CFSTR_FILEDESCRIPTOR` + `CFSTR_FILECONTENTS` 延迟渲染 | Explorer 处理 `FILECONTENTS` 相当挑剔，需要大量实测 |
| macOS | `NSPasteboardItemDataProvider` | 相对规范，按需回调提供数据 |
| Android | `FileProvider` + `content://` URI | 需要处理 URI 授权范围与过期 |

> 这条做成了就是杀手锏（"在 Windows 上复制一个文件，去 Finder 里直接粘贴"），做不成就是卡死。**优先级：P2，但要尽早做技术验证（spike）**，因为 Windows 侧的不确定性最高。

### 7.6 历史与检索

- 本地 SQLite 存全量历史（含敏感标记），跨端只同步"引用"，按需拉取全文。
- 检索：FTS5 全文 + 按设备/时间/类型筛选。
- 置顶片段（snippet）：跨端同步，可设固定快捷键。
- 保留策略：默认 30 天或 5000 条，可配置；回收站 7 天。

---

## 8. 文件同步设计

### 8.1 分块与寻址

- **内容寻址**：BLAKE3 全文件哈希做 ID；**FastCDC** 做内容定义分块（天然去重 + 断点续传 + 增量）。
- **清单（manifest）**：`{path, size, mtime, chunks: [hash], file_hash}`。
- **增量**：比对两份 manifest，只传缺失块。跨设备重复文件只存一份（NAS 侧 dedup）。
- **断点续传**：分块天然支持，失败重试只补缺口。

> **细化（ADR-0008）**：drop 的清单是 `{version, name, size, chunker, epoch, chunks[], mime, created_at_ms, compress}`（**不含 mtime 与目录 path**；sync 模式才需要）。每块 `ChunkRef = {offset, len, chunk_id, plain_len, cid}`：`cid` 是明文块哈希（收敛密钥的输入），`chunk_id` 是**密文**哈希（NAS 的 CAS 地址）。块用 `chunk_key = HKDF(knot_key[epoch], "necto/1/chunk" ‖ cid)` 加密、固定全零 nonce（每块唯一密钥）；去重限于单个 knot 的同一 epoch。分块参数 min/avg/max = 64/256/512 KiB，< 64 KiB 整块。见 [docs/transfer.md](docs/transfer.md) §2–§4。

### 8.2 三种模式，分开实现

| 模式 | 语义 | 冲突处理 |
|---|---|---|
| **投递（drop）** | 一次性发送，发完即忘 | 无冲突概念 |
| **同步（sync）** | 双向，多端保持镜像 | 需要冲突策略 |
| **备份（backup）** | 单向，本端 → NAS，带版本 | 无冲突概念 |

⚠️ 这三种不要混成一个抽象。混在一起是这类项目最常见的架构债。

### 8.3 冲突策略

v1 **只做最笨的**：检测到双方都改了，保留两份，文件名为 `name (conflicted copy from <device> 2026-12-18).ext`，等用户裁决。

- CRDT 只用于纯文本笔记类内容，**不用于任意二进制文件**。
- 时间戳不可靠（时钟偏移），用 `(file_hash, vector_clock)` 判断因果，不能用 mtime 当权威。

### 8.4 NAS 侧

- 内容寻址存储 + 引用计数，删除走回收站（7 天）。
- WebDAV 出口：让任何支持 WebDAV 的客户端都能访问同步目录。
- 可选 SMB 出口（复用系统能力，不自己实现）。
- Web 管理页：设备列表、队列状态、存储用量、审计日志（谁什么时候同步了什么）。
- **Web 管理页的发送（ADR-0021）**：输入剪贴板文本 → 同步到各设备；选择文件 → 下发到各设备。浏览器先经 SAS 配对**解锁成 `platform=web` 的成员**，用 `core-ts` 加密签名，经 **WSS `/ws/v1`** 发标准 `ClipPut` / `FileOffer`；管理员账号登录（Bearer token）只够读面板。
- **Web 管理页的登录（ADR-0023）**：账号 + 密码（Argon2id 哈希存 NAS，无默认账号）→ `POST /api/auth/login` 返回 **JSON Bearer token**（`Authorization: Bearer`，前端放 `sessionStorage`），**不用 cookie**。`necto admin add <username>` / `passwd` / `disable` 在 NAS 本机管理账号。
- **部署形态（ADR-0024）**：默认 `apps/admin` 的 `dist` 用 `go:embed` 嵌进 `nectod`；可选单独的 admin 静态 Docker 镜像 —— 同源反代按 `/`→admin、`/api/*` + `/ws/v1` + `/healthz`→`nectod`，此时 `nectod` 设 `[web] admin = "off"`、只出 API。

---

## 9. 安全模型

### 9.1 身份与配对

- 每台设备首次启动生成 `Ed25519` 身份密钥对，设备 ID = 公钥哈希前 128 位。
- **配对**：扫码（QR 内含 `necto://pair?...`）或 6 位短认证串（SAS）双向确认，防中间人。
- 配对后交换长期密钥，建立设备组（group）。

### 9.2 加密

- **端到端**：内容用 `XChaCha20-Poly1305` 加密（24 字节随机 nonce），密钥由设备组共享密钥 + 每条消息随机 nonce 派生。**细化** → [docs/security.md](docs/security.md) §2（三层密钥：每连接会话层 + 每连接 `knot_key[epoch]` 内容层；子密钥 HKDF 派生）。
- **传输层**：QUIC/TLS 1.3 作为外层保护（双重加密，外层只防链路监听）。
- **中继不可解密**：NAS 存的是密文；只有持有组密钥的设备能解开。
- **元数据**：尽量少留——中继只知道"谁给谁发了多大数据"，不知道内容。**细化** → [docs/protocol.md](docs/protocol.md) §11 的明文头字段清单与隐私预算。

### 9.3 撤销与轮换

- 移除设备 → 生成新组密钥，向剩余设备分发（用各自公钥封装），旧密文自然失效。
- 撤销列表（CRL）同步到所有设备与 NAS，撤销的设备无法再取新内容。
- **必须诚实说明**：撤销**不追溯**——被移除设备仍持有旧 `knot_key[epoch]`，已送达或仍存在 NAS 上的旧信封它仍能解；不做前向保密 ratchet。流程、保留期与限度 → [docs/security.md](docs/security.md) §5。

### 9.4 威胁模型（初版）

| 威胁 | 应对 |
|---|---|
| 局域网嗅探 | 全程加密，发现包不含敏感信息 |
| 恶意中继 / NAS 被入侵 | E2E 加密，中继只见密文 |
| 设备丢失 | 远程撤销 + 密钥轮换 |
| 剪贴板泄密 | 尊重系统敏感标记 + 默认不外发 |
| 中间人配对 | SAS 短认证串双向确认 |
| 恶意设备混入 | 配对必须由已信任设备批准（新设备不能自行加入） |

---

## 10. 协议草案

> 状态：**字段级规范已写** → [docs/protocol.md](docs/protocol.md)。本节保留概念视图，字段以该文档为准。
> 细化时定下的关键点：帧头多一个 `flags` 与 `frame_type`（语义类型藏进信封）；握手 4 条消息 + TLS exporter 通道绑定；
> 内容层 `Envelope`（明文头 + 密文 body，NAS 可存可转不可读）；`content_id` 与 `event_id` 分离；块走独立的 `BLOB_CHUNK` 流。

### 10.1 帧

```
┌────────┬─────────┬──────────┬─────────────┐
│ magic  │ version │ type:u16 │ payload_len │
│ "NCTO" │  u8=1   │          │   u32       │
└────────┴─────────┴──────────┴─────────────┘
                 payload: CBOR（加密后）
```

- 单帧上限 1 MiB；大对象走 blob 分块，每块独立帧。
- 加密载荷为 `nonce(24) || ciphertext || tag(16)`。
- 明文字段仅 `type`，其余全部在密文内。

### 10.2 消息类型

| type | 名称 | 方向 | 说明 |
|---|---|---|---|
| `0x01` | `Hello` | C→S/C | 设备 ID、协议版本、能力位图、公钥指纹 |
| `0x02` | `HelloAck` | S→C | 接受/拒绝、NAS 能力、服务器时间 |
| `0x10` | `ClipPut` | 任意 | 新剪贴板条目（含 origin、seq、kind、payload 引用） |
| `0x11` | `ClipAck` | 任意 | 确认应用，含 `(origin, seq)` |
| `0x12` | `ClipFetch` | 任意 | 按 hash 拉取 blob |
| `0x20` | `FileOffer` | 任意 | 投递意图：名、大小、清单摘要 |
| `0x21` | `FileAccept` | 任意 | 接受，返回所需块列表 |
| `0x22` | `FileChunk` | 任意 | 单个数据块 |
| `0x23` | `FileDone` | 任意 | 传输完成，含全文件哈希校验 |
| `0x30` | `DevList` | S→C | 在线设备与状态 |
| `0x31` | `Ping/Pong` | 双向 | 心跳、RTT 测量 |
| `0x40` | `Error` | 双向 | 错误码 + 可读信息 |

**版本策略**：主版本不同不兼容；次版本通过能力位图协商降级。

---

## 11. 功能路线（可玩性）

### T0 — 骨架（不做就不成立）

- 文本剪贴板互传
- 文件拖放 / 分享投递
- 局域网 mDNS 自动发现
- 扫码/SAS 配对 + E2E 加密
- 设备列表与在线状态

### T1 — 好玩且真有人用

| 功能 | 价值 | 备注 |
|---|---|---|
| **跨设备通知镜像** | KDE Connect 最受欢迎的功能，macOS 侧基本空白 | Android `NotificationListenerService` → 桌面 toast + 直接回复 |
| **短信验证码自动上桌面** | 极高频率 | 本地正则识别 6 位码 + 桌面悬浮提示 + 一键复制 |
| **剪贴板历史 + 搜索 + 置顶** | 比系统自带好用十倍 | FTS5 + 跨端共享 |
| **截图即同步** | 顺手 | 截图后自动进所有设备剪贴板 |
| **Drop Zone 悬浮窗** | 心智简单 | 拖进去 = 所有设备可见 |
| **手机当副屏输入** | 好玩 | 数字键盘 / 宏键盘 / PPT 翻页 / 远程触控板 |
| **相机胶卷自动回传 NAS** | 刚需 | 增量、只传新照片 |
| **"继续阅读"** | 体验加分 | PC 没看完的网页/文档，手机接着看 |

### T2 — 脑洞（差异化）

| 功能 | 说明 |
|---|---|
| **剪贴板时间机器** | 任意设备回滚任意时刻复制过的东西 |
| **跨设备 KVM-lite** | 一套键鼠控多台机器，胜在能跨 Android |
| **AI 处理层** | 复制即翻译 / 长文摘要 / 图片 OCR 后进剪贴板；小模型跑在 NAS 上，隐私友好 |
| **NAS 遥控器** | 手机一键把 URL/磁力丢给 NAS 下载；WoL 唤醒 |
| **自托管 Send** | 跨设备传密码/密钥，阅后即焚 |
| **设备总览面板** | 谁在线、电量、磁盘余量、正在播放 |
| **大文件惰性粘贴** | 见 §7.5，技术上最"哇"的一个 |

---

## 12. 里程碑

### P0 — 打通（2–3 周）

**范围**：NAS hub + Windows 托盘 + macOS 托盘；文本剪贴板 + 文件拖放 + 局域网发现 + 配对加密。

**明确不做**：Android、文件夹同步、通知镜像、跨网段（靠 Tailscale）。

**开工前置（v0.5）**：Go 核心与 `core-ts` 的 **golden vectors 必须逐字节一致**（含 QUIC 握手 transcript 与 WSS 回退 `binding_method=0x02` + `eph_pub` 分支）；Android 的 `quicbridge`（c-shared + JNI）要能编出 4 ABI 的 `.so` 并真机拨通 QUIC。**iOS 不在 P0/P1/P2 范围内**——`apps/mobile/ios` 只是可编译的 React Native 空壳。

**验收标准**：

1. Windows 复制一段文字，3 秒内出现在 macOS 剪贴板。
2. Windows 拖一个 100 MB 文件进托盘，macOS 侧收到并校验哈希一致。
3. 断网重连后自动恢复，不重复投递（origin + seq 去重生效）。
4. 复制密码 → 不跨端（系统标记生效）。

### P1 — 补齐四端

**范围**：Android 分享入口 + 快捷磁贴 + 通知镜像；**admin web 发送**（ADR-0021：剪贴板输入 + 文件下发）。

**验收标准**：

1. 手机分享菜单能把文本/图片/文件发到 PC。
2. 手机通知在桌面弹出，可从桌面回复。
3. 手机断网 1 小时后上线，能收到这期间 PC 发的条目（store-and-forward 生效）。
4. admin web 解锁（SAS 配对成 web 成员）后输入一段文字 → 所有设备剪贴板都收到；拖入一个文件 → 设备收到且哈希一致。
5. 只有管理员账号登录（未解锁）不能发送。

### P2 — 持久化与增量

**范围**：文件夹双向同步（CDC 增量）+ 版本/回收站 + 大文件惰性剪贴板。

**验收标准**：

1. 1 GB 文件改动 1 MB，仅传输增量。
2. 两端同时改同一文件，产生 conflicted copy 而非覆盖。
3. 从 Windows 复制一个 500 MB 视频，在 Finder 粘贴，进度可见。

---

## 13. 待定决策

> 2026-12-18 已拍板。完整理由 / 代价 / 重审条件 → [docs/decisions.md](docs/decisions.md)。

| # | 问题 | 决定 | ADR | 代价（必须记住的） |
|---|---|---|---|---|
| **D1** | 跨网段怎么做 | **`quic-go` + 三态寻址**（`lan` / `direct` 用户 overlay / `relay` NAS 盲转发）；v1 不自研穿透 | ADR-0001 | 没装 overlay 又没公网 NAS 时，跨网段不可用——明确的功能缺口 |
| **D2** | Android 定位 | **只做手动触发**：分享菜单 / 磁贴 / 通知动作；不用 AccessibilityService | ADR-0002 | Android 上"复制即同步"不存在，用户必须多点一下 |
| **D3** | 技术栈 | **Go 核心（桌面/NAS）+ 薄壳**：桌面 **Go + Wails**（React+TS+Vite 前端）、移动 **React Native**（Android 先做，iOS 留壳；**TypeScript 核心 `core-ts`** + **薄 QUIC 桥**，`lan`/`direct`/`relay`；WSS 回退）、NAS **Go 服务 + Vite/React Web** | **ADR-0017 / 0019 / 0020**（推翻 ADR-0003） | 协议/加密 Go + TS 两份实现（golden vectors 兜底）；Android 多一个 c-shared+JNI 桥（`.so`、NDK、ABI 维护）；WSS 回退无通道绑定；iOS 暂无功能 |
| **D4** | 分发方式 | **侧载优先**：Windows 未签名 NSIS + SHA256；macOS 未公证 ad-hoc；Android 自签 APK；NAS Docker 为主 | ADR-0004 | 三端都有安装信任摩擦，是用户流失点 |
| **D5** | 序列化 | **CBOR + 规范编码**（整数键、键升序、禁浮点） | ADR-0005 | 手写 codec；换来 transcript 哈希可复现 |

同时定下的还有：**XChaCha20-Poly1305 三层密钥**（ADR-0007）、**块级收敛加密去重限于单 knot**（ADR-0008）、
**`event_id` 与 `content_id` 分离**（ADR-0009）、**本地 IPC = JSON-RPC 2.0 over UDS / 命名管道**（ADR-0006）。

**仍待验证**：惰性粘贴的可行性（ADR-0016，P0 后 3 天 spike，Windows 先做）。

---

## 14. 风险清单

| 风险 | 等级 | 应对 |
|---|---|---|
| Android 保活被 OEM 杀 | 高 | 前台服务 + 电池白名单引导 + 文档明确说明；真机覆盖主流 ROM 测试 |
| Windows 延迟渲染文件不工作 | 高 | P0 后立刻做 spike 验证，失败则降级为"复制即开始传输" |
| 四个平台的安装器/签名/公证 | 高 | 分阶段：先跑起来（未签名）→ 再补签名与公证 |
| 冲突处理做复杂了 | 中 | v1 只做 conflicted copy，拒绝 CRDT 诱惑 |
| 自研 NAT 穿透吞时间 | 中 | 已决定 v1 不自研（见 §6.2） |
| 剪贴板泄漏密码 | 中 | 系统标记优先 + 全局暂停 + 审计日志 |
| 与 Ferry 等产品正面撞名/撞功能 | 中 | 命名已避开；功能上主打"文件 + 常在线节点" |
| 范围膨胀（四端 + 一堆功能） | 高 | 严格按 P0/P1/P2，非当前里程碑的功能只记进 §11，不实现 |

---

## 15. 附录：仓库结构

> 完整目录约定（每个目录的边界、构建入口）见 [docs/stack.md](docs/stack.md) §4；这里只留一眼能看懂的速览（v0.7，已收敛）。

```
necto/
├── README.md / design.md / docs/     # 入口 → 概念视图 → 细化文档
├── cmd/                              # Go 入口：nectod · necto（CLI）· quicbridge（c-shared）
├── core/                             # 共享 Go 核心：codec/crypto/frame/clipboard/transfer/store/sync/ipc
│   └── platform/                     # 平台接口 + build-tag 实现（windows / darwin / linux）
├── apps/
│   ├── desktop/                      # Wails 2：main.go + wails.json + frontend/（React+TS+Vite）
│   ├── mobile/                       # React Native：android/ + ios/（壳）+ src/
│   └── admin/                        # NAS 管理页（Vite+React+TS）：读面板 + 发送（ADR-0021）；embed.go 的 //go:embed dist
├── packages/
│   ├── core-ts/                      # 移动端 TS 核心（pnpm workspace）
│   └── web-shared/                   # admin / desktop 共享 TS 类型 + tokens
├── deploy/docker/
└── tests/{e2e,vectors}/              # 双进程回环 + golden vectors
```

三条约束：`cmd/` 只放 main；`core/` 不 import 平台专属包（平台差异都在 `core/platform/`）；移动端协议是 `packages/core-ts`（另一份实现，靠 golden vectors 对齐）。

**下一步建议顺序**：

1. ~~把 §13 的 D1–D5 拍板~~ → 已拍板，见 [docs/decisions.md](docs/decisions.md)。
2. ~~写 `docs/protocol.md`~~ → 已写；同时补齐了 security / storage / clipboard / transfer / platform / runtime / testing。
3. 搭 `necto-core` 骨架：`codec` + `frame` + `ids` 的 golden vector 先行（[docs/testing.md](docs/testing.md) §4）。
4. 按 [docs/runtime.md](docs/runtime.md) §1.1 的启动顺序做 `nectod` 最小闭环：SQLite → IPC → FakeTransport 下的文本剪贴板。
5. 在这台 Windows 上跑双进程回环测试（`NECTO_ROOT` + `FakeClipboard`），验证防回环与去重（[docs/testing.md](docs/testing.md) T10/T11/T03）。
6. 接真实 QUIC + NAS 队列，跑 P0 验收 A1–A4。
7. 再动第一个 UI。

**待验证清单（不是结论）**：**`core-ts` 与 Go 的 golden vectors 是否逐字节一致、TS 密码学在目标 Android 机上的性能**（ADR-0019，P0 前必做）；**`quicbridge` 的 c-shared+JNI 构建、`ExportKeyingMaterial` 透传、Android 真机 QUIC 直连与 `NsdManager` mDNS**（ADR-0020）；Windows `IDataObject` 惰性粘贴（ADR-0016）；Android `TileService` 读剪贴板需否透明 Activity（platform.md §3.4 / testing.md §10）；macOS 15 本地网络 plist 项；`eager` 上传的 NAS 带宽与存储占用实测。

---

*文档由设计讨论整理，技术细节待实现验证。标注 ⚠️ 的部分是已知的不确定项，不是结论。*

*v0.2（2026-12-18）：§13 拍板、入口指向 docs/ 的细化文档；字段级规范见 [docs/protocol.md](docs/protocol.md)。*

*v0.3（2026-12-18）：技术栈按用户要求重置为 Go + Wails + React Native + Go daemon + Vite/React Web（Rust/Tauri/UniFFI 旧栈全部退役）；新增 [docs/stack.md](docs/stack.md)，ADR-0003 标为已推翻，新增 ADR-0017/0018；iOS 仅保留可编译空壳。*

*v0.4（2026-12-18）：按用户意见去掉 gomobile。移动端改为 TypeScript 核心 `core-ts`，只经 NAS 的 WSS 通道（`/ws/v1`）；新增 ADR-0019，ADR-0018 标为已修订；WSS 握手用 ephemeral X25519（protocol.md §2.5 / §4.3）。*

*v0.5（2026-12-18）：按用户要求移动端加回 QUIC。新增 ADR-0020：薄 QUIC 原生桥（c-shared + JNI 封 `quic-go`），恢复 `lan`/`direct`/`relay` 三态与 mDNS；WSS 降为回退绑定。*

*v0.6（2026-12-18）：按用户要求 admin web 增加发送：输入剪贴板内容同步到各设备 + 文件下发（ADR-0021）。浏览器经 SAS 配对解锁成 web 成员，用 `core-ts` 经 WSS `/ws/v1` 发标准 `ClipPut` / `FileOffer`。*

*v0.7（2026-12-18）：admin web 登录改账号密码 + Bearer token（`Authorization`，`sessionStorage`），不再使用 cookie / admin token（ADR-0023）；新增 `admins` / `admin_sessions` 表与 `necto admin ...` 命令。*

*v0.8（2026-12-18）：admin 可单独 Docker 部署（静态 SPA 镜像 + 同源反代；`[web] admin` / `allowed_origins`）——ADR-0024。*

*实现备注（2026-12-19）：§12 P2 的文件夹增量同步、备份模式、冲突副本、版本/回收站与 macOS 惰性文件剪贴板已落地；配置与边界见 [docs/p2.md](docs/p2.md)。WebDAV/SMB 不在本次范围。*

*实现备注（2026-12-19，续）：§7.4–§7.6 的 FTS5 检索与筛选、敏感启发式/黑名单/手动发送、置顶与删除跨端同步、降级可见、Windows 剪贴板事件监听及移动端 SQLite 历史已落地，见 [docs/history.md](docs/history.md)。*

*实现备注（2026-12-19，续）：Wails 桌面端未配对时只展示 NAS 连接入口（粘贴 `necto://pair`），不启动剪贴板监听、同步引擎或 LAN/mDNS 发现；配对成功后在同一进程内立即启用这些能力。*

*实现备注（2026-12-19，续）：被撤销的设备在下一次握手收到 `ERR_REVOKED` 后回到待连接状态——桌面端清除 hub binding 与 knot 密钥并停止监听/发现，移动端清除绑定与同步状态并停止前后台监听；两端都保留设备身份，并在连接入口提示本机已被移出 knot。*

*实现备注（2026-12-19，续）：被撤销设备可用新的配对码重新加入。携带 `Hello.id_pub` 的配对候选由 hub 的 `PairingPeerLookup` 当作未知设备进入配对流程，原成员行与各端 peer 记录由新的 SAS 配对确认后重新激活；旧的撤销状态不会在未重新授权的情况下自动恢复。*

*实现备注（2026-12-19，续）：移动端扫码改为竖屏居中的独立扫码页并提供返回按钮；总览的连接错误提示与统计卡片之间保留间距。配对新增 `PairReject` 控制消息：手机取消 SAS 时通知邀请方清掉待确认提示，重复使用已消费或过期的配对码时邀请方立即回绝，手机与桌面端都给出明确提示而不再等待 `PairAccept` 超时。*

*实现备注（2026-12-20）：桌面设备管理页移除底部提示条，普通操作反馈改用应用统一 Toast；等待新设备连接的文案紧贴一次性配对码。手机进入 SAS 时自动弹出 6 位验证码核对弹窗（仅“确认”），确认后不再重复打扰，可从配对码下方重新打开。Android 启动图标及自适应图标改用 Necto 品牌图标，iOS AppIcon 同步补齐。*

*实现备注（2026-12-20，续）：桌面端与移动端将「剪贴板历史」和「文件历史」合并为单一「历史」入口，页内用二级标签切换两个视图，保留原有筛选、详情、投递与清理操作；总览中的文件记录会直达文件历史视图。*

*实现备注（2026-12-20，续）：对桌面端、移动端与 admin 管理台做了一轮中文文案统一：品牌固定为 Necto，界面移除 knot / hub / SAS / epoch / KeyGrant / outbox / Wails 等协议与实现词，统一「设备组、6 位验证码、密钥版本、剪贴板历史、已移除」等术语；同时把空状态、错误与敏感内容的绝对承诺改为可验证的表述。规范见 [docs/copy.md](docs/copy.md)。本轮不新增语言切换器。*

*实现备注（2026-12-20，续）：移动端底部导航改为同一 24px 画布上的矢量图标集（总览、历史、设备、设置），未选中为线框、选中为实心强调色，不再给选中项铺整块底色。修复桌面端「局域网直连 · 测试」成功后手机误报「本地直连出错」：对端正常关闭直连会话现在归类为 `PeerClosedError`，不再写入全局错误横幅；错误横幅的感叹号与首行文字改为同一行高对齐。*

*实现备注（2026-12-20，续）：NAS 暂时不可达时，同一局域网内的已配对桌面端与手机继续直连。桌面端增加可被手机发现的 QUIC 直连监听与 mDNS 广播；手机在 NAS 离线时仍可发送文字、带格式的剪贴板和分享文件，失败时保留分享队列稍后重试；桌面端接收直连文件后，确认与分块请求沿同一会话返回。局域网路径仍为端到端加密、成员身份固定；当时不允许新增配对，随后已用一次性邀请 + SAS 打开局域网配对（见下方最新备注）。详见 [docs/lan.md](docs/lan.md)。*

*实现备注（2026-12-20，续）：桌面端不再把 NAS 传输失败并入「剪贴板监听错误」——只有剪贴板读取失败才使用该提示；NAS 连接失败统一写入同步状态说明，并把 `wss: dial ...`、超时、地址解析失败等原始错误归类为可操作的中文提示。手机端连接与连接中断的错误也经过同样的分类，不再把 `websocket transport error`、`websocket closed` 直接展示给用户。*

*实现备注（2026-12-20，续）：桌面端剪贴板历史的敏感内容详情重新整理操作区：「放回剪贴板」单独占一行，确认发送与置顶两个按钮等分剩余宽度，删除按钮保持固定图标宽度；按钮文字不换行。普通详情仍保持单行操作。*

*实现备注（2026-12-20，续）：局域网配对。手机或桌面端现在可以在 NAS 不可达时生成 5 分钟一次性配对码；同局域网的新设备通过 mDNS 找到邀请方并用只允许 Pair* 控制的 QUIC 会话完成 PairHello/PairAccept/PairConfirm 与 6 位 SAS 核对。配对码附带 NAS 公开身份；配对成功后双方立即可以局域网直连，新成员的 MemberAdmit 持久排队，NAS 恢复后由邀请方补发登记。详见 [docs/lan.md](docs/lan.md)。*

*实现备注（2026-12-20，续）：手机端配对体验对齐桌面端——邀请方收到新设备后弹出 6 位验证码核对弹窗，确认后可从配对码下方重新打开；配对成功或新设备取消/超时后自动关闭配对码卡片，并用 Toast 显示结果（成功：新设备已加入并完成配对；失败：配对码已失效，请重新生成）。手机作为新设备加入成功时也显示「配对成功。验证码：…」提示；关闭配对码会关闭仍待确认的连接，之后到达的确认不会生效。*

*实现备注（2026-12-20，续）：桌面端与移动端新增「主动发送」入口，集中发送文字、当前剪贴板（优先 HTML、RTF、PNG 图片或文件列表，退回纯文字）与文件。桌面端新增不写入系统剪贴板的文字发送接口，并支持拖入或选择任意格式文件；移动端保留分享菜单发送文件，并提供同样完整的带格式剪贴板发送。原有总览、剪贴板历史与文件历史中的发送表单及「读取当前剪贴板」入口一并收拢至该页面，历史页只负责查看与管理记录。*

*实现备注（2026-12-20，续）：Android 分享视频等大文件改为原生分片读取、`DeviceSession.sendPreparedFile`/`sendFileStream` 流式上传，不再把整个文件经一次 base64 跨 React Native 桥传递或在内存中保留全部密文分块；NAS 在线时按 FastCDC 分块直接上传，完成后照常写入文件历史。新装 Android 端由 `cmd/quicbridge` 的 Go core 辅助函数完成 FastCDC 扫描与 XChaCha20 分块加密，React Native 桥只逐块传回已加密 ChunkFrame，JS 只负责 FileOffer/ack/取消状态机；旧原生库仍回退到 `sendFileStream`，其 FastCDC 已改为只依赖低 20 位的等价 32 位整数运算，避免逐字节 BigInt 卡死主线程。流式上传等待传输层写入队列的背压并及时让出事件循环；App 顶部显示节流更新的文件发送进度和「取消」操作，取消会中止传输、发送 FileCancel、清理原生准备句柄并丢弃待分享文件；分享失败使用一次性 Toast，不再留在全局状态里长期显示。NAS 离线且局域网不可达时仍回填待发送队列稍后重试。*

*实现备注（2026-12-20，续）：Android QUIC 上行文件发送再下沉一层。`QuicBridgeModule.uploadPreparedFile` 让 Go core 在同一次调用内完成 FastCDC、分块加密、会话层 BLOB_CHUNK 加密和 4 字节长度前缀的整帧写入；JS 不再逐块经过 React Native 桥（不再逐块 JSON/base64 往返、JS XChaCha20 或帧编码）。每条 QUIC stream 的原生写锁保证文件帧与普通控制帧不会在字节层交错。上传进度按原子字节/块计数供 JS 每 500ms 轮询刷新顶部进度条；取消通过原子标记在下一块边界停止，再由会话层发送 FileCancel 并清理句柄。WSS、旧原生库或没有原生上传能力的传输仍回退到 `sendPreparedFile` 的 JS 帧循环/`sendFileStream` 路径。*

*实现备注（2026-12-20，续）：文件进度到达总大小时不再受 500ms 节流影响——立即刷新为 100% 并进入「等待对方确认」状态；此前最后一次进度更新常被节流丢弃，界面会停在旧百分比直到 FileDone 返回，看起来像发送完成后又卡了一会儿。*

*实现备注（2026-12-20，续）：界面文案不再把常驻服务节点写作「NAS」，桌面端、移动端与 admin 管理台统一称「服务器」（地址写「服务器地址」）；服务可部署在 NAS、电脑、VPS 或 Docker 等任意位置。同步更新本地网络权限说明、托盘与错误提示、服务器队列详情、CLI 提示、示例配置默认名称和 docs/copy.md 的术语约定。*

*实现备注（2026-12-20，续）：平台值 4 的 Go 常量由 PlatformNAS 改名为 PlatformServer，并由 `necto pair bootstrap` 的临时 Hub bootstrap 成员使用；数值 4 保持不变，正常服务器进程仍按宿主系统上报 Windows、macOS 或 Linux。*
