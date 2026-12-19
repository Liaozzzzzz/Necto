# 技术栈总览（v0.5）

> 2026-12-18 按用户要求重置。决策依据与代价 → [decisions.md](./decisions.md) ADR-0017（栈重置）、ADR-0018（Go 依赖白名单，已修订）、ADR-0019（不用 gomobile：移动端 TS 核心）、**ADR-0020（移动端加回 QUIC：c-shared + JNI 薄桥；WSS 降为回退）**。
> 本文是"用什么、怎么拼、边界在哪"的快照；细节在各模块文档。

---

## 1. 一句话

**Go 写核心与所有后台；Wails 做桌面；React Native + TypeScript 核心做移动（只实现 Android，iOS 留壳）；NAS 是 Go 常驻服务 + Vite/React 管理页（读面板 + 发送，ADR-0021）；移动端主传输是 QUIC（与桌面同一套绑定，恢复 LAN 直连），WSS 作回退（admin web 则始终走 WSS）。**

**没有 gomobile。** 移动端不复用 Go 核心，而是 `core-ts` 另实现一份 `necto/1` 协议（同一套 golden vectors）；它通过一个**薄 QUIC 原生桥**（c-shared + JNI 封 `quic-go`，ADR-0020）接入与桌面相同的 QUIC 绑定。WSS（`wss://<nas>:<web-port>/ws/v1`）仅在 UDP 被封 / 只能走反代时回退使用。

---

## 2. 技术栈矩阵

| 层 | 技术 | 目标平台 | 说明 |
|---|---|---|---|
| 共享核心（桌面/NAS） | **Go**（`go 1.23+`） | 桌面、NAS、CLI | 协议、握手、加密、分块、清单、存储、同步引擎 |
| 桌面壳 | **Go + Wails 2** | Windows、macOS | 后端是 Go（与 core 同进程）；前端是 WebView |
| 桌面 WebView | **WebView2**（Win）/ **WKWebView**（macOS） | — | Wails 负责嵌入 |
| 桌面前端 | **React + TypeScript + Vite + Tailwind CSS v4 + Headless UI** | 两个桌面平台 | 与 NAS 管理页同一套前端工具链；下拉框统一使用 Tailwind 风格的 Listbox |
| 移动 UI | **React Native**（TypeScript，RN CLI，不用 Expo） | **Android（先做）**；iOS（壳） | |
| TS 协议核心 | **`core-ts`（TypeScript）** | 移动 + **admin web** | 独立 pnpm workspace 包：帧、握手、Envelope、ClipPut/Ack、ChunkFetch、队列、敏感判定 |
| 移动传输 | **QUIC**（经 `quicbridge`：c-shared + JNI 封 `quic-go`）；**WSS 回退** | Android | 与桌面同一 `binding_method=0x01` + TLS exporter；`lan`/`direct`/`relay` 三态 + mDNS（`NsdManager`） |
| 移动原生模块 | **Kotlin**（Android）/ **Swift**（iOS 占位） | — | 系统集成：剪贴板、分享、磁贴、前台服务、Keystore + **QUIC 桥 JNI**；**不含 necto 协议** |
| NAS 服务 | **Go** `nectod` | Linux（amd64 / arm64） | 常驻：rendezvous / relay / store + 内嵌 Web（`/ws/v1` 为移动端 WSS 回退） |
| NAS 管理页 | **Vite + React + TypeScript + Tailwind CSS v4 + Headless UI** | — | `pnpm build:admin` → `dist/` → `go:embed` → `net/http` 静态服务（默认）；**可选单独 Docker 静态镜像（ADR-0024）**。**读面板 + 发送（ADR-0021）** |
| CLI | **Go** `necto` | 桌面 / NAS | 走本地 IPC（JSON-RPC 2.0） |
| 本地数据库 | **SQLite**：Go 用 `modernc.org/sqlite`；移动用 RN SQLite 库 | — | schema 见 [storage.md](./storage.md) |
| 序列化 | **CBOR**（Go：`fxamacker/cbor/v2`；TS：`cbor-x` 或同类）| — | 见 ADR-0005 |

> 不再使用：Rust / Tauri 2 / UniFFI / `quinn` / `rustls` / `rusqlite` / `arboard` / `ciborium`（v0.2 及以前），**以及 gomobile / AAR / XCFramework**（v0.3 的移动接入方式，已由 ADR-0019 取代）。旧的 ADR-0003、ADR-0018 保留为历史/修订记录。

---

## 3. 进程与复用边界

```
┌──────────────────────────── Windows / macOS ────────────────────────────┐
│  necto-desktop（Go + Wails）                                             │
│    Go：app 生命周期 + core 运行时（go 包直接调用，无 IPC） + 本地 IPC server│
│    WebView：React + TS + Vite（设置、历史、设备、托盘窗口）                  │
│    平台适配：Windows x/sys/windows；macOS cgo + Objective-C 小桥           │
└──────────────────────────────────────────────────────────────────────────┘
┌──────────────────────────── Android ─────────────────────────────────────┐
│  React Native（TS）UI                                                     │
│    └─ core-ts（TS，JS 线程内）── quicbridge（JNI → quic-go .so）── QUIC ──▶ 桌面/NAS │
│         └─ （UDP 被封时回退 wss://<nas>/ws/v1）                            │
│  Kotlin 原生模块：剪贴板、分享、磁贴、前台服务、Keystore、QuicBridge（不含 necto 协议）│
└──────────────────────────────────────────────────────────────────────────┘
┌──────────────────────────── iOS（壳）──────────────────────────────────────┐
│  React Native iOS target 可编译；Swift 原生模块占位；无业务功能           │
│  将来复用同一份 core-ts（TS 跨平台）+ iOS 原生 QUIC/系统模块（未实现）      │
└──────────────────────────────────────────────────────────────────────────┘
┌──────────────────────────── NAS（Linux，无头）─────────────────────────────┐
│  nectod（Go）：quic-go 监听、rendezvous/relay/store、hub.db、CAS、GC          │
│  net/http：/healthz、/api/*、/ws/v1（移动端 WSS 回退）、静态资源（go:embed dist）│
└──────────────────────────────────────────────────────────────────────────┘
```

**三条边界（评审必看）**

1. **Go core 不含平台 API**：`core/...` 不 import `x/sys/windows`、cgo、AppKit。平台差异走接口 + build tags，都收在 `core/platform/`（[platform.md](./platform.md) §0）——这只服务桌面/NAS。
2. **移动端是独立的 TS 核心 `core-ts`**：它按 `necto/1` 规范实现，**不共享 Go 二进制**。移动端主传输是 **QUIC**（经 `quicbridge`，与桌面同一绑定与三态寻址，能 LAN 直连、能经 NAS relay）；WSS 只是回退。**协议与加密有两份实现**——这是"核心只写一遍"的明确让步，靠 **golden vectors + 互操作测试**保持一致。
   - **QUIC 桥只搬字节**：`cmd/quicbridge`（Go，c-shared）只封 `quic-go` 的连接/流/`ExportKeyingMaterial`；握手、验签、加密、状态机全在 `core-ts`。
3. **一个 `core.Service`，两个 Go 门面**：Wails Bind、本地 IPC 都调它；移动端的 `core-ts` API 与 `core.Service` **同名同义**（`status` / `devices` / `sendText` / `pause`…），但只是语义对齐、不是同一份代码。

---

## 4. 仓库结构（v0.7，已收敛）

```
necto/
├── README.md                      # 唯一入口：文档导航 + 速览
├── design.md                      # 概念视图（why / what）
├── .gitignore / .editorconfig
├── docs/                          # 细化文档（本目录）
├── cmd/
│   ├── nectod/                    # Go 常驻服务 + 内嵌 Web + /ws/v1（回退）
│   ├── necto/                     # CLI（本地 IPC）
│   └── quicbridge/                # c-shared：quic-go 原语桥（Android .so）
├── core/                          # 共享 Go 核心（桌面 / NAS / CLI）
│   ├── codec/ crypto/ frame/ clipboard/ transfer/ store/ sync/ ipc/
│   └── platform/                  # 接口 + build-tag 实现（windows / darwin / linux）
├── apps/
│   ├── desktop/                   # Wails 2：main.go + wails.json + frontend/（React+TS+Vite）
│   ├── mobile/                    # React Native：android/ + ios/（壳）+ src/
│   └── admin/                     # NAS 管理页（Vite + React + TS）：读面板 + 发送（ADR-0021）
├── packages/
│   ├── core-ts/                   # TS 协议核心（移动端 + admin web 复用；pnpm workspace 包）
│   └── web-shared/                # admin / desktop 共享 TS 类型 + tokens
├── deploy/docker/                 # Dockerfile（nectod）/ Dockerfile.admin / admin.nginx.conf / compose
└── tests/{e2e,vectors}/
```

**怎么读这棵树**

- 顶层只有：**cmd**（Go 入口）· **core**（Go 共享核心）· **apps**（三个交付界面）· **packages**（共享 TS 库）· **docs** · **tests** · **deploy**。
- 一个 Go module；`cmd/*` 只放 `main` + 参数解析，逻辑在 `core/`。
- **平台差异集中在 `core/platform/`**：接口 + 带 build tag 的实现同包。`core/` 的其它包不 import 平台专属包（`x/sys/windows`、cgo、AppKit）。
- **桌面是 `apps/desktop` 一整块**：Wails 的 `main.go` / `wails.json` / `frontend/` 都在里面，不再拆在 `cmd/` 和 `web/` 两处。
- **NAS 管理页是 `apps/admin`**：纯 Vite+React SPA。`apps/admin/embed.go` 用 `//go:embed dist` 导出 `embed.FS`，`cmd/nectod` import 它（Go 的 embed 不能 `../` 跨目录）；`go build` 前先 `pnpm build:admin`。除了只读面板还有**发送页**（剪贴板输入 + 文件下发，ADR-0021）。
- **`packages/core-ts`** 是 TS 协议核心（pnpm workspace 包），`apps/mobile` 与 `apps/admin` 都引用它（admin 用它经 WSS 发消息）；**`packages/web-shared`** 只被 `apps/admin` / `apps/desktop/frontend` 使用。移动端不引 DOM 组件。
- **没有 `bindings/mobile` / gomobile / AAR / XCFramework**。Android 用 `go build -buildmode=c-shared` 产出 `libquicbridge.so`（每个 ABI 一份，不入库）。
- **不预建占位文件**：目录按上面规划保留，但只在真要写文件时才新建 `.go` / `.ts` / `.md`；没有 `.gitkeep`，也没有一层一个 README（文档统一在 `docs/`）。
- 构建产物不进 git（`dist/`、`node_modules/`、`*.so`、`*.db`、`*.log`）。

> `go.mod` 还没建：先定 module 路径（`github.com/<org>/necto`），再 `go mod init`。

`core/` 各包的职责（原 `core/README.md` 的内容收在这里，不再一层一个 README）：

| 包 | 职责 |
|---|---|
| `codec/` | 规范 CBOR（键序、最短形式、禁浮点） |
| `crypto/` | 密钥、XChaCha20-Poly1305、HKDF、Ed25519 / X25519 |
| `frame/` | 帧、握手消息 |
| `clipboard/` | 内容归一化、敏感判定、同步状态机 |
| `transfer/` | 分块（FastCDC）、清单、传输状态机 |
| `store/` | SQLite、CAS、队列 |
| `sync/` | 同步引擎（可注入 `Transport` / `Clock`） |
| `ipc/` | 本地 IPC：JSON-RPC 2.0 over NDJSON（Unix socket / named pipe） |
| `platform/` | 接口 + build-tag 实现：`ClipboardBackend` / `SecretStore` / `NetInfo` |

---

## 5. 依赖白名单

### 5.1 Go（桌面 / NAS）

| 用途 | 库 | 纯 Go? |
|---|---|---|
| QUIC | `github.com/quic-go/quic-go` | ✅ |
| BLAKE3 | `lukechampine.com/blake3` | ✅ |
| XChaCha20-Poly1305 | `golang.org/x/crypto/chacha20poly1305` | ✅ |
| Ed25519 / X25519 / HKDF | std + `golang.org/x/crypto` | ✅ |
| CBOR | `github.com/fxamacker/cbor/v2` | ✅ |
| SQLite | `modernc.org/sqlite` | ✅（默认） |
| mDNS | `github.com/grandcat/zeroconf` | ✅ |
| fsnotify | `github.com/fsnotify/fsnotify` | ✅ |
| zstd | `github.com/klauspost/compress/zstd` | ✅ |
| UUID | `github.com/google/uuid` | ✅ |
| Wails | `github.com/wailsapp/wails/v2` | 桌面 |
| WebSocket（NAS `/ws/v1`） | `github.com/coder/websocket`（或 `nhooyr.io/websocket`） | 纯 Go |

- 纯 Go **优先**（ADR-0018 已不再强制）：方便静态交叉编译、少系统依赖。桌面壳允许 cgo。
- Go 1.23+（`tls.ConnectionState.ExportKeyingMaterial`）。
- `cmd/quicbridge` 是**唯一**用 cgo 的移动相关 Go 代码：`CGO_ENABLED=1` + NDK 交叉编译成 c-shared；它仍用同一份 `quic-go`。

### 5.2 TypeScript（`packages/core-ts`；移动端 + admin web）

| 用途 | 库 | 备注 |
|---|---|---|
| XChaCha20-Poly1305 | `@noble/ciphers` | 纯 JS，Hermes 可用 |
| BLAKE3 / HKDF / SHA-256 | `@noble/hashes` | |
| Ed25519 / X25519 | `@noble/curves` | |
| CBOR | `cbor-x`（或 `@levischuck/tiny-cbor`） | 规范编码由 `packages/core-ts/src/codec` 自己强制 |
| 传输（主） | **quicbridge**（Kotlin JNI → Go c-shared `.so`，封 `quic-go`） | QUIC/TLS 1.3、ALPN `necto/1`、exporter 由桥返回 |
| 传输（回退） | React Native 内置 `WebSocket` | `wss://<nas>/ws/v1`，UDP 被封时用 |
| 发现 | Android `NsdManager`（register + browse） | mDNS `_necto._udp`；`CHANGE_WIFI_MULTICAST_STATE`，部分机型需 `MulticastLock` |
| 本地 SQLite | RN SQLite 库（如 `@op-engineering/op-sqlite`） | |
| 密钥存储 | Android Keystore（Kotlin 模块） | 只包 Seal/Open |
| UI 测试 | Jest + `@testing-library/react-native` | |
| 逻辑测试 | Vitest（Node） | `core-ts` 单测 + golden |

- **不用** Node 专属 API（Hermes 没有 WebCrypto；纯 JS 的 `@noble/*` 是刻意的选择）。
- **不**引入白名单之外的密码库；**不**自研密码学。

---

## 6. 构建与产物

| 产物 | 命令（示意） | 平台 |
|---|---|---|
| NAS 服务 | `go build ./cmd/nectod` → `nectod`（静态链接） | linux/amd64, linux/arm64 |
| Docker 镜像 | `docker buildx build --platform linux/amd64,linux/arm64 -f deploy/docker/Dockerfile .` | — |
| CLI | `go build ./cmd/necto` | linux / darwin / windows |
| 桌面 | `wails build -platform windows/amd64`、`wails build -platform darwin/universal` | Windows、macOS |
| 桌面前端 | `pnpm --filter ./apps/desktop/frontend build` | — |
| NAS 管理页 | `pnpm build:admin` → `dist/`；`//go:embed` 进 `nectod` | — |
| Admin 静态镜像（可选） | `docker buildx build -f deploy/docker/Dockerfile.admin .` → `necto-admin:<version>`（node build → nginx 只发静态 dist，ADR-0024） | — |
| TS 核心 | `pnpm --filter ./packages/core-ts test` + `tsc --noEmit` | — |
| Android QUIC 桥 | `GOOS=android go build -buildmode=c-shared -o libquicbridge.so ./cmd/quicbridge`（arm64-v8a / armeabi-v7a / x86_64 / x86，NDK） | Android |
| APK | `cd apps/mobile && npm install && sh scripts/build-quicbridge.sh && npm exec react-native run-android` / `cd android && ./gradlew assembleRelease` | Android |
| iOS 壳 | `cd apps/mobile/ios && pod install`，Xcode 打开可编译（无业务） | iOS |

- Wails 用 `wails.json` 指定 `frontend:install` / `frontend:build`；产物是单个 `.exe` / `.app`。
- NAS 管理页经 `apps/admin/embed.go` 的 `//go:embed dist` 嵌进 `nectod`（单二进制）；开发时 `--web-dir` 指到 `dist`。
- **可选单独 Docker**（ADR-0024）：admin 静态镜像用同一 release tag；`nectod` 设 `[web] admin = "off"`，只出 API + `/ws/v1`；推荐同 origin 反代按路径分流（`/`→admin，`/api/*`、`/ws/v1`→nectod）。
- `core-ts` 发布在 pnpm workspace 内，不是发布到公共 npm registry 的包。
- **构建里没有 gomobile / AAR / XCFramework**；有的是 `c-shared` 的 `libquicbridge.so`（每个 ABI 一份）。

---

## 7. 依赖与构建风险（必须 spike）

| 风险 | 影响 | 验证方式 | 失败时 |
|---|---|---|---|
| **Go 与 `core-ts` 两套实现漂移** | 移动端解不开/验不过桌面发的数据 | 同一批 golden inputs，两端输出逐字节对比（`T34`） | 阻止合并；改到一致为止 |
| **`core-ts` 的 TS 密码学在真机上的性能** | 大文件/大量剪贴板时卡 | 真机 bench：BLAKE3 + XChaCha20-Poly1305 吞吐、一次 ClipPut 的耗时 | 限制移动端 P1 只做小文件；P2 再优化 |
| **RN 的 JS 线程后台存活** | 后台收不到 | 前台服务 + 真机长测（各 ROM） | 文档说明 + 电池白名单引导 |
| **QUIC 桥（c-shared + JNI）构建 / ABI** | NDK 交叉编译、JNI 内存与线程、16 KB page size（Android 15+） | 打 `libquicbridge.so` 4 ABI → 真机拨号 echo | 回退 WSS-only；或评估 Kotlin QUIC 库 |
| **Android mDNS 真机** | `NsdManager` + 组播锁在不同 ROM 上表现不一 | 同局域网 register/browse + 直连成功 | 用 NsdManager 结果兜底 NAS 候选；文档写明 |
| **WSS 回退无 TLS exporter** | MITM 可当 relay（仅回退路径） | 无（协议设计接受） | 文档写明，见 security §8.2 |
| **WSS 回退暴露面** | `web.bind=127.0.0.1` 默认，移动端用 WSS 回退时连不上 | 配对引导检查 `/ws/v1` 可达 | 提示 `web.bind` / 反代 Upgrade |
| **Wails 的 WebView2 运行时** | Win 老系统缺 WebView2 | 安装引导 / bootstrapper | 文档要求安装 WebView2 Runtime |
| **macOS 平台代码（cgo + ObjC）** | 桥的维护 | 最小 ObjC 桥只做 NSPasteboard/NSWorkspace | 用现成 Go 绑定库并审计 |
| **Android 后台限制依旧** | 功能边界 | 不变（[decisions.md](./decisions.md) ADR-0002） | — |
| **RN 原生模块接口稳定性** | 升级 RN 会碰 | 锁 RN 版本；原生接口层 ≤ 5 个方法 | 只改适配层，不改 `core-ts` |
| **admin web 解锁后持有 `knot_key`** | 同源 XSS 可窃密钥；浏览器成为成员 | 严格 CSP / 无第三方脚本 / `knot_key` 仅内存 / `necto devices remove` 可吊销；`T40` | 回退到只读；发送回到桌面 / CLI |

> 这个表的第 1 行是 **P0 之前**必须做的验证：**Go 与 `core-ts` 的 golden vectors 逐字节一致**（含 QUIC 握手 transcript、WSS 回退的 `binding_method=0x02` + `eph_pub` 分支）。第 2 行做真机 bench。

---

## 8. 已废弃的旧栈

| 旧 | 新 |
|---|---|
| Rust `necto-core` crate | Go `core/`（桌面/NAS）+ TypeScript `core-ts`（移动） |
| `quinn` / `rustls` | `quic-go`（TLS 1.3 + `tls.ConnectionState.ExportKeyingMaterial`） |
| Tauri 2 桌面（Rust） | Wails 2 桌面（Go + WebView） |
| Kotlin + UniFFI | React Native + Kotlin 原生模块（无协议） |
| **`gomobile` → AAR → Kotlin TurboModule** | **`core-ts`（TS）+ QUIC 桥（c-shared+JNI，ADR-0020）+ WSS 回退** |
| 移动端只走 WSS（ADR-0019 初版） | **QUIC 主传输**（`lan`/`direct`/`relay`）+ WSS 回退（ADR-0020） |
| `nectod` = Rust bin | `nectod` = Go bin |
| `rusqlite` | `modernc.org/sqlite`（Go）/ RN SQLite（移动） |
| `ciborium` | `fxamacker/cbor/v2`（Go）/ CBOR 库（TS） |
| `arboard` | 平台原生（Windows API / macOS NSPasteboard via cgo；Android 经 Kotlin 模块） |
| 桌面 Tauri 前端（未指定） | React + TS + Vite |
| NAS 管理页（未指定，原为独立 Web 页） | Vite + React + TS，嵌进 Go 服务 |

---

## 9. 验收里的栈相关项

- `go test ./...` 全绿；`-race` 只在可跑 race 的包（core）。
- `pnpm --filter ./packages/core-ts test` 全绿；golden vectors Go ↔ TS 逐字节一致（`T34`）。
- `core-ts` ↔ 真实 `nectod` 走通 `/ws/v1`（`T33`）。
- Android QUIC 桥：`libquicbridge.so` 4 ABI 能构建；真机（模拟器）能拨通桌面 / NAS 的 QUIC，能经 `lan` 直连与 `relay`。
- 移动端 mDNS：Android `NsdManager` 注册/浏览 `_necto._udp`，桌面能发现并直连移动端。
- Wails 桌面在 Windows 与 macOS 都能 `wails build`；托盘/剪贴板 API 工作（平台见 [platform.md](./platform.md)）。
- NAS `nectod` 二进制内嵌管理页；`GET /healthz` 200；`/` 打开 React 页面；`/ws/v1` 可升级。
- 详见 [testing.md](./testing.md) §8 的 CI 矩阵（按 Go / Node / Android / Wails 改写）。
