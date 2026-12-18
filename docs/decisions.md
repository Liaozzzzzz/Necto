# 决策记录（ADR）

> 配套：[design.md](../design.md) §13。这里把"倾向"变成"决定"，并记录**代价**与**重审条件**。
> 一条决策只有一个当前状态：`已定` / `试验中` / `已推翻`。推翻不删记录，追加新条目并交叉引用。

| # | 决策 | 状态 | 日期 |
|---|---|---|---|
| ADR-0001 | 传输层：v1 用 `quic-go` + 三态寻址，不自研穿透 | 已定（v0.3 修订库名） | 2026-12-18 |
| ADR-0002 | Android 只做手动触发，不用 AccessibilityService | 已定 | 2026-12-18 |
| ADR-0003 | ~~Rust 核心 + 薄壳（Tauri 2 / Kotlin+UniFFI）~~ | **已推翻** → ADR-0017 | 2026-12-18 |
| ADR-0004 | 分发：侧载优先，签名后补 | 已定 | 2026-12-18 |
| ADR-0005 | 序列化：CBOR + 规范编码 | 已定 | 2026-12-18 |
| ADR-0006 | 本地 IPC：JSON-RPC 2.0 over UDS / 命名管道 | 已定 | 2026-12-18 |
| ADR-0007 | 加密：XChaCha20-Poly1305 + 三层密钥 | 已定 | 2026-12-18 |
| ADR-0008 | 大对象：块级收敛加密，去重范围限于单个 knot | 已定 | 2026-12-18 |
| ADR-0009 | 剪贴板事件与内容分离（`event_id` ≠ `content_id`） | 已定 | 2026-12-18 |
| ADR-0010 | 文件冲突：v1 只做 conflicted copy + 向量时钟 | 已定 | 2026-12-18 |
| ADR-0011 | 信任组：v1 单 knot，schema 预留多 knot | 已定 | 2026-12-18 |
| ADR-0012 | 帧 1 MiB / 块 256 KiB，控制流与块流分离 | 已定 | 2026-12-18 |
| ADR-0013 | 剪贴板历史只存本地，跨端传引用 | 已定 | 2026-12-18 |
| ADR-0014 | 明确不做：protobuf / CRDT 处理二进制 / 自研 NAT | 已定 | 2026-12-18 |
| ADR-0015 | 运行时布局：平台原生数据根（配置随数据根），单实例锁 | 已定 | 2026-12-18 |
| ADR-0016 | 大文件惰性粘贴：P0 后立刻 spike，失败即降级 | 试验中 | 2026-12-18 |
| ADR-0017 | **技术栈重置**：Go 核心（桌面/NAS）+ Wails 桌面；React Native 移动；Go daemon + Vite/React Web（移动接入由 0019/0020 修订） | 已定 | 2026-12-18 |
| ADR-0018 | 核心依赖纯 Go（无 cgo）以支持 gomobile | **已修订** → ADR-0019 | 2026-12-18 |
| ADR-0019 | **不用 gomobile**：移动端 TypeScript 核心 `core-ts` + 只经 NAS 的 WSS 通道 | 已定；**传输部分已修订** → ADR-0020 | 2026-12-18 |
| ADR-0020 | **移动端加回 QUIC**：c-shared + JNI 薄桥封 `quic-go`；恢复 `lan`/`direct`/`relay` 与 mDNS 发现；WSS 降为回退 | 已定 | 2026-12-18 |
| ADR-0021 | **Admin Web 增加发送**：浏览器经 SAS 配对解锁成 web 成员；`ClipPut` + 文件下发；只走 WSS + `core-ts` | 已定 | 2026-12-18 |
| ADR-0022 | **Admin Web 密钥管理（方案 A 落地）**：持久化 `KeyGrant` 密文到 IndexedDB，`knot_key` 仅内存；刷新/重启免配对 | 已定 | 2026-12-18 |
| ADR-0023 | **Admin Web 登录改为账号密码 + Bearer token**：不用 cookie、不用 admin token | 已定 | 2026-12-18 |
| ADR-0024 | **Admin 可单独 Docker 部署**（可选）：静态 SPA 容器；`nectod` 只出 API + `/ws/v1` | 已定 | 2026-12-18 |

---

## ADR-0001 传输层：`quic-go` + 三态寻址

**决策**

自研 NAT 穿透已排除（design.md §6.2 路线 C）。v1 用 `quic-go`（Go 的 QUIC + TLS 1.3 实现）自组连接管理，地址来源三态：

| 态 | 地址来源 | 覆盖场景 | 前置条件 |
|---|---|---|---|
| `lan` | mDNS `_necto._udp.local` 广播的 `host:port` | 同局域网，零配置 | 同一广播域（含 VPN 的 L2 延伸） |
| `direct` | NAS rendezvous 下发的候选地址列表 | 用户已有 overlay（Tailscale/Headscale/WireGuard） | 用户自己装好并登录 overlay |
| `relay` | NAS 的中继端点（仅密文） | NAS 公网可达但两端打不通 | NAS 有公网 IP 或端口映射 |

**为什么不自带打洞**：`quic-go` 只给传输（连接、流、TLS），不含"打洞 + 中继 + 寻址"一体化方案。自研打洞（STUN/TURN）已排除；v1 靠 `lan` 与用户 overlay 的 `direct`，打不通就走 `relay`。中继就是 NAS 自己，不需要再引入另一个 relay 服务。

**代价**

- 没有内建打洞，`relay` 态下所有流量过 NAS，带宽受 NAS 上行限制。
- 用户不装 overlay 又没公网 NAS 时，跨网段不可用——**这是 v1 明确的功能缺口，写进文档，不做隐性兜底**。
- `quic-go` 的 0-RTT 与连接迁移要自己接（`quic.Conn`），不是免费。

**护栏**：传输层从第一天就藏在 Go 接口 `Transport` 后面（`Dial` / `Accept` / `OpenStream`），换实现不动上层。

**重审条件**：v1 上线后，"跨网段配不通"成为主要投诉项，或 NAS 上行成为瓶颈 → 评估内置打洞（v1.5）。

---

## ADR-0002 Android 只做手动触发

**决策**：Android → 桌面只走用户主动触发：分享菜单（`ACTION_SEND` / `ACTION_SEND_MULTIPLE`）、快捷设置磁贴、通知动作、桌面快捷方式。桌面 → Android 是写方向，无系统限制，直接推。

**理由**：Android 10+ 后台读剪贴板被系统封死；`AccessibilityService` 在 Play 政策与隐私上都不可接受（design.md §5.3）。

**代价**：Android 上"复制完自动同步"不存在，用户必须多点一下。这条要写进首启引导，不能靠用户自己发现。

**护栏**：磁贴与分享入口的行为必须**与剪贴板同步走同一条管道**（同一个 `ClipPut`、同一套敏感判定），否则就是两套语义两套 bug。

**重审条件**：Google 放开后台剪贴板读取，或 Android 提供官方剪贴板监听 API。

---

## ADR-0003 Rust 核心 + 薄壳

**状态**：**已推翻**（2026-12-18，由 ADR-0017 取代）。下面保留原文，仅作历史记录。

**决策**：`necto-core`（Rust lib）承载发现、握手、协议、分块、加密、数据模型、冲突；`nectod` 是它的常驻宿主；桌面走 Tauri 2（同进程链接 core），Android 走 UniFFI（`cargo-ndk` 交叉编译 4 个 ABI）。

**代价**：Android 侧要维护 UniFFI 生成的绑定层；Tauri 与 Kotlin 的 UI 代码无法复用。

**护栏**：core 里禁止出现 `std::fs` 直接路径假设与 `cfg(target_os)` 分支超过 3 处；平台差异通过 trait 注入（`ClipboardBackend` / `KeyStore` / `NetInfo`）。

---

## ADR-0004 分发：侧载优先

**决策**

| 平台 | v1 渠道 | 签名/证书 | 备注 |
|---|---|---|---|
| Windows | 未签名 NSIS 安装包 + 官方 SHA256 | 暂不买证书 | SmartScreen 会拦，文档给"更多信息 → 仍要运行"截图 |
| macOS | 未公证 `.dmg`（ad-hoc 签名） | 无 | 用户需 `右键 → 打开`；文档说明 |
| Android | 侧载 APK（ARM64 + ARMv7） | 自签 | 自托管用户对侧载接受度高；不上 Play |
| NAS | Docker 镜像（amd64 + arm64）+ 裸二进制 | — | 主推 `docker compose` |

**代价**：三个平台都会遇到"安装时的信任摩擦"，用户流失点集中在这里。

**重审条件**：v1 有真实用户量后，优先补 Windows EV 证书（摩擦最大）；macOS 公证（$99/年）次之。

---

## ADR-0005 序列化：CBOR + 规范编码

**决策**：CBOR，**整数键**而非字符串键（省字节、避免拼写漂移），并要求**确定性编码**：map 键升序、最短长度形式、禁止浮点（时间戳用整数、大小用整数）。Go 实现用 `fxamacker/cbor/v2`（v0.3 起；v0.2 曾写 `ciborium`）。

> v0.3：序列化选择不变，Go 实现库改为 `fxamacker/cbor/v2`（规范编码由 `necto-core/codec` 自己强制，不依赖库的"默认"）。

**为什么不能松**：协议里有两处要对结构本身做哈希——握手 transcript hash、配对 SAS 派生。编码不唯一，transcript 就不唯一，握手会假失败。

**约定**（`core/codec`）：

| 规则 | 值 |
|---|---|
| 键类型 | `u8` 整数键，`0x01` 起 |
| 键顺序 | 严格升序 |
| 整数 | 最短形式，不用 bignum |
| 浮点 | **禁止**，一律定点或整数 |
| 时间 | `i64` Unix 毫秒（UTC），或单调计数器 |
| 字节串 | `bstr`，不用 base64 字符串 |
| 未知键 | **跳过**（前向兼容），但已定义键类型不符即拒帧 |
| 未知枚举值 | 保留值 `0xFF` 视为 `Unknown`，不报错 |

**代价**：手写编解码比 derive 多一点代码，但换来可审计的线格式。

**重审条件**：单帧吞吐成为瓶颈（预计不会，帧本来就是小包）。

---

## ADR-0006 本地 IPC：JSON-RPC 2.0

**决策**：`nectod` 在 `unix socket`（Linux/macOS）/ 命名管道 `\\.\pipe\necto`（Windows）上暴露 **JSON-RPC 2.0**，一行一条消息（NDJSON），另有一条订阅流用于服务端推送事件。

**为什么不是 CBOR**：IPC 的消费者是 UI 壳和 `necto` CLI，人肉调试价值极高（`necto ls` 出问题时能直接 `nc` 上去看）。IPC 只在同一台机器，性能不是瓶颈。

**大对象不过 IPC**：blob 走文件路径 / blob handle（`BlobHandle {blob_id, local_path_opt}`），不 base64 进 JSON。

**无 Kind 的边界**：Android 不跑 IPC，移动端 `core-ts` 在 React Native 的 JS 线程里直接跑（ADR-0019）；`nectod` 的 IPC 面与移动端 `core-ts` 的 API **语义对齐**（同名方法、同参数）。

**详见**：[runtime.md](./runtime.md) §3。

---

## ADR-0007 加密：XChaCha20-Poly1305 + 三层密钥

**决策**：AEAD 用 **XChaCha20-Poly1305**（24 字节随机 nonce），不是 ChaCha20-Poly1305——design.md §10.1 写的 `nonce(24)` 只有 XChaCha 版本成立。

| 层 | 密钥 | 用途 | 生命周期 |
|---|---|---|---|
| 身份层 | `Ed25519` 长期签名 / `X25519` 长期 DH | 认证设备、握手、封装组密钥 | 设备生命周期 |
| 传输层 | QUIC/TLS 1.3 | 防链路监听 | 每连接 |
| 会话层 | `k_hs` → `k_out`/`k_in` | 加密所有**控制帧** | 每连接 |
| 内容层 | `knot_key[epoch]` → 派生子键 | 加密剪贴板内容、块、清单、队列 | 每个密钥 epoch |

内容层与传输层分离的理由：消息要在 NAS 上**静止保存**（store-and-forward），只有内容层密钥能做到"NAS 存密文、重启后仍可投递"。若只靠 TLS，NAS 必须解包才能排队，那中继就不可信了。

**详见**：[security.md](./security.md) §2、§3。

---

## ADR-0008 块级收敛加密，去重限于单 knot

**决策**：文件按 FastCDC 切块，**每块**用 `chunk_key = HKDF(knot_key[epoch], info = "necto/1/chunk" || BLAKE3(plaintext_chunk))` 加密，固定 nonce（全零，因每块明文对应唯一密钥），AEAD 的 AAD 绑定 `chunk_id`。NAS 按 `chunk_id = BLAKE3(ciphertext)` 去重。

**为什么这样能去重又不漏明文**：密钥由明文哈希派生 ⇒ 相同明文必然得到相同密文 ⇒ NAS 只比较密文哈希就能去重，**不需要知道明文哈希**。反过来，攻击者拿到密文但没有 `knot_key`，无法离线验证猜测（因为要先算出密钥）。这比"NAS 存明文 BLAKE3 做 ID"强一档——后者对短内容是个猜测确认预言机。

**代价（必须写清）**

1. 去重只在一个 knot 内生效，跨 knot 不共享。
2. 相同块在同一 knot 内**密文相同**，NAS 能看出"两台设备存了同一块"——这是去重的定义，不掩饰。
3. **密钥轮换会打断去重链**：轮换后新写入的块用新 epoch 派生，与旧块不重合；已有块不主动重加密，只在需要再次传输时按新 epoch 重新加密上传（懒重加密）。

**重审条件**：出现"NAS 被入侵后能推断内容"的可行攻击，或轮换过于频繁导致存储膨胀。

---

## ADR-0009 事件与内容分离

**决策**：`content_id`（内容地址，跨设备稳定，用于去重）与 `event_id`（一次同步动作，UUIDv7）分开。`ClipContent` 与 `ClipEvent` 是两张表、两种消息语义。

**为什么**：同一段文字在一天内被复制 10 次，是 10 个事件、1 份内容。合成一个 ID 会导致：重复上传、历史里出现 10 条、以及"哪次复制更晚"无法判断（幂等与排序被绑死在一个字段上）。

**详见**：[clipboard.md](./clipboard.md) §2。

---

## ADR-0010 文件冲突：conflicted copy + 向量时钟

**决策**：v1 检测到因果并发（双方向量时钟互不支配）就保留两份，命名 `name (conflicted copy from <device> 2026-12-18).ext`。禁止用 mtime 当权威。

**代价**：用户会看到"莫名其妙多出来的文件"，这是行为成本，用 UI 提示与一键合并缓解。

**明确不做**：CRDT 处理二进制、文本自动合并（P2 之后再看，且只对纯文本笔记类）。

---

## ADR-0011 单 knot，schema 多 knot

**决策**：v1 一台设备只加入一个 knot（一个 NAS = 一个 knot）。但数据库所有表带 `knot_id`，消息里带 `knot_id`，为将来"一台设备连两个 NAS"留路。

**代价**：v1 里 `knot_id` 恒等于唯一值，多一层"永远相同的字段"，但改 schema 的代价远大于此。

---

## ADR-0012 帧与流

**决策**：控制流 1 条（QUIC 双向流 0），承载所有小消息；块流按需新建（每条传输一个双向流），并发上限 16。

| 限制 | 值 | 理由 |
|---|---|---|
| 控制帧上限 | 1 MiB | design.md §10.1 |
| 控制帧典型值 | < 4 KiB | 剪贴板内联阈值 256 KiB 是上限而非常态 |
| 数据块上限 | 256 KiB（+ AEAD 开销） | 必须 < 帧上限，且控制帧不能被块饿死 |
| 并发块流 | 16 | 手机内存与 NAS 文件句柄的折中 |
| 单连接总在途块 | 64 | 防止小连接打满 NAS 带宽 |

**为什么控制流与块流分开**：QUIC 多流的意义就在这里——传 100 MB 文件时剪贴板小包必须插队，不能排在大文件后面（design.md §6.2 已定，这里是落地）。

---

## ADR-0013 剪贴板历史只存本地

**决策**：全量历史（含正文）只在产生它的设备上。跨端同步的是**事件 + 内容**，让对端自己决定存不存；不回传"某设备的完整历史"。`ClipQuery` / `ClipPage`（§protocol 可选）留作 P2 的"拉取最近 N 条"。

**代价**：新设备加入后历史是空的，用户会觉得"没同步上"。UI 要显式说明这是设计，而不是缺陷。

---

## ADR-0014 明确不做

| 不做 | 原因 | 反悔成本 |
|---|---|---|
| protobuf | ADR-0005：可读性与确定性优先 | 低（codec 已隔离） |
| CRDT 处理任意二进制 | design.md §8.3 | 高（会污染文件模型） |
| 自研 STUN/TURN | design.md §6.2 | 极高（吞时间） |
| Windows 服务 | §5.2：Session 0 读不到剪贴板 | 中 |
| AccessibilityService | ADR-0002 | 高（政策风险） |
| WebDAV 写回（v1） | 只读出口，避免双写冲突 | 低 |

---

## ADR-0015 运行时布局

**决策**

| 平台 | 数据根（配置 `necto.toml` 就在根下） | IPC |
|---|---|---|
| Windows | `%LOCALAPPDATA%\necto` | `\\.\pipe\necto` |
| macOS | `~/Library/Application Support/necto` | `<数据根>/nectod.sock` |
| Linux 桌面 | `~/.local/share/necto` | `$XDG_RUNTIME_DIR/necto/nectod.sock`（没有则 `<数据根>/nectod.sock`） |
| Android | 应用私有目录 | 无（TS 核心 `core-ts` 在 RN 进程内） |
| NAS | 数据根 `/var/lib/necto`；配置例外，在 `/etc/necto/necto.toml` | `/run/necto/nectod.sock` |

design.md §2.2 写的 `~/.necto` 是概念简称；实际路径以上表为准（不往 `$HOME` 根目录下扔点目录）。

**单实例**：`nectod` 启动即尝试独占数据目录下的 `nectod.lock`（`flock` / `LockFileEx`）；未持锁就退出并让出给已有实例。锁文件里写 pid，便于 `necto status` 报错。

---

## ADR-0016 惰性粘贴：先 spike

**状态**：试验中（spike 未跑）

**决策**：P0 验收里**不含**惰性粘贴。P0 结束后立刻起一个 3 天的 spike：

| 平台 | spike 内容 | 通过标准 |
|---|---|---|
| Windows | 自定义 `IDataObject` 提供 `CFSTR_FILEDESCRIPTORW` + `CFSTR_FILECONTENTS`（`lindex` 区分文件） | 在 Explorer 里复制、粘贴到**本地磁盘**与**桌面**均成功，Explorer 显示进度，取消能中断 |
| macOS | `NSFilePromiseProvider` 延迟写入 | Finder 粘贴成功，进度可见 |
| Android | 无（材料化后走分享） | — |

**未通过时降级**：复制即开始后台传输，完成后通知"可以粘贴了"。这是明确的 Plan B，不是失败。

**为什么 Windows 先做**：design.md §7.5 已判定 Windows 侧不确定性最高。**技术要点**见 [platform.md](./platform.md) §1.4。

---

## ADR-0017 技术栈重置：Go 核心 + Wails 桌面；React Native 移动；Go daemon + Vite/React Web

**状态**：已定（2026-12-18）。取代 ADR-0003 的整套技术栈。**移动端的接入方式已被 ADR-0019 修订**：不再用 gomobile，改为 TypeScript 核心；**其传输部分又被 ADR-0020 加回 QUIC**（WSS 降为回退）。

**决策**

| 面 | 技术 | 目标 |
|---|---|---|
| 共享核心 | **Go module `necto-core`** | 桌面 / NAS（直接 import）与 CLI |
| 桌面 | **Go + Wails**，前端 React + TypeScript + Vite | Windows、macOS |
| 移动 | **React Native**（TypeScript），原生模块 Kotlin / Swift | **Android 先做**；**iOS 只留可编译的空壳** |
| 移动协议实现 | **TypeScript 核心 `core-ts`**（见 ADR-0019） | Android 现在；iOS 以后 |
| NAS | **Go 常驻服务 `nectod`** + **Vite + React** Web 管理页（`go:embed` 进同一二进制） | Linux 无头 |
| CLI | Go，走本地 IPC | 同以前 |

```
                    ┌───────────── NAS（Go，无头）─────────────┐
                    │ nectod：rendezvous / relay / store          │
                    │ 内嵌 Web：Vite + React → go:embed → net/http│
                    └───────┬───────────────┬────────────────────┘
              quic-go       │               │ WSS (/ws/v1)
        ┌───────────────────┴──┐      ┌─────┴────────────────────┐
        │ Windows / macOS       │      │ Android（iOS 壳预留）       │
        │ Wails 2（Go 后端）     │      │ React Native（TS）         │
        │ 前端 React+TS+Vite    │      │ 原生模块 Kotlin/Swift       │
        │ 同进程 import core    │      │ core-ts：协议 + 加密         │
        └───────────────────────┘      └────────────────────────────┘
                     └── necto-core（Go，桌面/NAS）── core-ts（TS，移动）──┘
```

**决定要点**

1. **Go 核心用于桌面与 NAS**：协议、握手、加密、分块、存储、同步引擎都在 Go module `necto-core`，桌面的 Wails 与 `nectod` 直接 import。**移动端是独立的 TypeScript 核心**（ADR-0019）：React Native 里的 `core-ts` 实现同一份 `necto/1` 协议（同 golden vectors），**不共享 Go 二进制**。**传输已由 ADR-0020 加回 QUIC**：主传输 `lan`/`direct`/`relay`（薄 `quicbridge`），WSS 降为回退。
2. **UI 层**：桌面 Wails 的 WebView 前端与 NAS 管理页都是 React + TypeScript + Vite（可共享类型与部分组件）；移动是 React Native（TS），共享 TS 类型定义，不共享 DOM 组件。
3. **iOS**：`apps/mobile` 保留 iOS target（Xcode 工程 / Swift 占位原生模块），**可编译、不可用**——不进 P0/P1 验收，界面显示"iOS 尚未实现"。不写 iOS 专属平台逻辑（分享扩展、后台服务）。
4. **Wails 版本**：v2 稳定线起步；v3 正式发布后再评估。
5. **Go 依赖**：以 ADR-0018 的白名单为默认（纯 Go 优先，静态交叉编译友好）；不再有"必须无 cgo"的硬约束。

**代价（必须记住）**

- 移动端需要一份 TS 协议/加密实现：协议改动要改两处（Go + TS），靠 golden vectors + 互操作测试兜底（ADR-0019）。
- 移动端 QUIC 需要一个薄原生桥（c-shared + JNI 封 `quic-go`，ADR-0020）；WSS 回退没有 TLS exporter 通道绑定（内容层仍 E2E）。
- Wails 桌面 = WebView 应用：剪贴板监听、托盘、菜单栏、拖放、COM `IDataObject`、macOS AppKit 仍需少量 Go + 平台原生代码（Windows `x/sys/windows`；macOS cgo + Objective-C 小桥）。
- 手机端 RN 的 Kotlin 原生模块仍只做系统集成（剪贴板、前台服务、磁贴、分享），不是"零原生代码"。
- 放弃 Rust 生态（`quinn`、`rusqlite` 等）的现成方案。

**护栏**

- `necto-core` **不得** import 平台专属包；平台差异用 build tags（`clipboard_windows.go` 等）放在 `core/platform/`，通过接口注入。
- Wails Bind / IPC 只调到同一组 `core.Service` 方法；移动端 `core-ts` 的 API 同名同义。
- TS 侧的密码学只允许 ADR-0019 的白名单（`@noble/*` 等），不引入第二套自研实现。
- 核心只依赖 ADR-0018 的白名单。

**重审条件**

- 若移动端 TS 核心的维护成本过高 → 评估 `c-shared` + JNI 复用 Go core（**不回 gomobile**）。
- Wails 的 WebView 无法满足托盘/拖放体验 → 局部原生 helper，不换框架。
- RN 的构建与原生模块维护成本高于预期 → 不换栈，先缩小原生胶水面。

**文档联动**：架构与依赖表在 design.md §4；技术栈总览在 [stack.md](./stack.md)；平台细节在 [platform.md](./platform.md)；运行时在 [runtime.md](./runtime.md)；测试矩阵在 [testing.md](./testing.md)。

---

## ADR-0018 核心 Go 依赖：纯 Go 白名单（已不再强制）

**状态**：**已修订**（2026-12-18）。ADR-0019 去掉 gomobile 后，本约束不再是硬性要求；下表仍是**默认选型**。

**原决策（因 gomobile 起，已失效）**：为了能被 `gomobile` 打包，`necto-core` 及绑定依赖不得使用 cgo。
**现行规则**：Go 依赖**优先纯 Go**（静态交叉编译、少系统依赖）；允许 cgo 作为桌面壳或特定库的备选。新增依赖需评审。

**核心依赖白名单（v0.3）**

| 用途 | 选择 | 备注 |
|---|---|---|
| 传输 | `github.com/quic-go/quic-go` | QUIC + TLS 1.3；Go 1.23+ 的 `tls.ConnectionState.ExportKeyingMaterial` 做通道绑定 |
| 哈希 | `lukechampine.com/blake3`（纯 Go 模式） | |
| AEAD | `golang.org/x/crypto/chacha20poly1305`（`NewXChaCha20Poly1305`） | |
| 签名 / DH / HKDF | `crypto/ed25519`（std）、`golang.org/x/crypto/curve25519`、`golang.org/x/crypto/hkdf` | 不引入第二套 |
| 序列化 | `github.com/fxamacker/cbor/v2` | 规范编码由 `necto-core/codec` 强制（键排序、最短形式、禁浮点） |
| 本地库 | `modernc.org/sqlite`（纯 Go） | 默认；`mattn/go-sqlite3` 可用但需 cgo、不作默认 |
| mDNS | `github.com/grandcat/zeroconf` | 纯 Go |
| 文件监听 | `github.com/fsnotify/fsnotify` | 只桌面 / NAS 用 |
| 压缩 | `github.com/klauspost/compress/zstd` | 纯 Go |
| UUID | `github.com/google/uuid` | |
| 分块 | FastCDC：自实现（~150 行）或纯 Go 实现 | 切点由 golden 向量冻结 |
| 随机 | `crypto/rand` | 不用 `math/rand` |

**仍被排除**：core 里的 `unsafe`（除经评审的白名单外）；核心逻辑里的平台专属 syscall（放 `core/platform/`）。

**Go 版本**：**1.23+**（`tls.ConnectionState.ExportKeyingMaterial` 自 Go 1.23 提供）。

**代价**：纯 Go SQLite 比 cgo 版慢（约 2–3×，本项目写入频率无感）；某些库需要自己实现或用小库。

**验证**：不再需要 gomobile 打包 spike。改为移动端 `core-ts` 与 Go 核心的 **golden vectors + 互操作测试**（见 ADR-0019、[testing.md](./testing.md)）。

---

## ADR-0019 不用 gomobile：移动端 TS 核心 `core-ts`（传输部分已由 ADR-0020 修订）

**状态**：已定（2026-12-18）。修订 ADR-0017 的移动接入方式；使 ADR-0018 的"必须纯 Go"失效。
**2026-12-18 续**：ADR-0020 把移动端加回 QUIC（薄原生桥，不用 gomobile）——**`core-ts` 保留**，但"只经 NAS 的 WSS"这一段作废：主传输是 QUIC（`lan`/`direct`/`relay`），WSS 降为回退。以下保留原文作历史。

**决策**

1. 移动端（React Native）**不通过 gomobile 复用 Go core**。新增 **TypeScript 核心 `core-ts`**，按 necto/1 规范实现移动端需要的那部分协议：帧、握手、Envelope、`ClipPut` / `ClipAck` / `ClipFetch`、`DevList`、`KeyGrant`、P1 子集的 `FileOffer` / `FileAccept` / `ChunkFetch`、队列与去重。
2. 移动端**只走 NAS 的 WSS 通道**：`wss://<nas>:<web-port>/ws/v1`。一条 WebSocket **二进制消息 = 一个完整 necto 帧**。移动端不做 mDNS、不做 QUIC、不做 LAN 直连、不做 relay 角色。
3. React Native 的 WebSocket 拿不到 TLS exporter。因此 WSS 绑定下握手增加 **ephemeral X25519**（`Hello` / `HelloAck` 各带 `eph_pub`），会话密钥的 ikm 用 X25519 共享秘密；transcript 仍绑定设备签名与 nonce。详见 [protocol.md](./protocol.md) §4.3。
4. 平台集成仍由少量 **Kotlin 原生模块**完成：剪贴板读写（前台）、分享入口、磁贴、前台服务、通知。**系统集成留在原生；协议与加密留在 TS。**
5. `core-ts` 依赖白名单：`@noble/ciphers`（XChaCha20-Poly1305）、`@noble/hashes`（BLAKE3、HKDF/SHA-256）、`@noble/curves`（Ed25519、X25519）、`cbor-x`（或同类纯 JS CBOR）、React Native 内置 `WebSocket`。本地库用 RN SQLite 库（如 `@op-engineering/op-sqlite`）；密钥经 Kotlin 模块进 Android Keystore。

**为什么**（用户确认不需要 gomobile）

- gomobile 限制多：不能带 cgo 依赖、导出类型受限（`context.Context` / 泛型 / 复杂 struct 都不行）、增加 Go runtime 体积、构建链多一层。
- React Native 的常规路径是 JS/TS 生态；协议已字段级 + golden vectors 化，TS 实现可验证。

**代价（必须记住）**

- **协议 / 加密有两份实现**：Go（桌面/NAS/CLI）与 TS（移动）。这是"核心只写一遍"信条的明确让步；任一字段改动都要改两处。
- 移动端**没有 QUIC**：只能连 NAS 的 WSS。没有 NAS 可用时移动端不能直接与桌面同步；不参与 `lan` / `direct` 直连。NAS 的 Web 端口需要可达（默认只监听 127.0.0.1 → 需显式 `web.bind` 或反向代理）。
- **WSS 绑定没有 TLS exporter**：无法做通道绑定。主动 MITM 可以把两条 TLS 连接拼起来充当 relay（能看到会话层明文，但**内容层仍 E2E**，解不开 Envelope 内容）。等价于已接受的"恶意 relay"威胁。QUIC 路径仍保留 exporter 绑定。
- TS 的纯 JS 密码学比 Go 慢（文本无感；大文件分块/加密在手机上要实测）。P1 的移动端只做剪贴板 + 小文件。
- RN 的 JS 线程在后台的存活依赖前台服务 + 厂商白名单（本来就在约束里）。

**护栏**

- 协议 / 消息 / 密钥派生的**每个改动**必须同时改 `core/`（Go）、`packages/core-ts/`（TS）、`tests/vectors/`，CI 跑双端向量对比。
- 移动端只实现 `necto/1` 能力的子集，用 `capabilities` 位图声明；**不发明移动专属字段**。
- TS 侧不允许自研密码学、不允许白名单之外的密码库；日志不打印密钥/正文。
- `core-ts` 的对外 API 与 `core.Service` 方法同名同义（`status` / `devices` / `sendText` / `pause`…），只实现移动需要的部分。
- WSS 端点 `/ws/v1` 只接受 necto 帧，非该路径或协议帧直接拒绝；连接超时/重连语义与 QUIC 一致。

**重审条件**

- TS 侧性能或维护成本不可接受 → 评估 `c-shared` + JNI 复用 Go core（**不回 gomobile**）。
- NAS 必须公网可达成为体验瓶颈 → 评估移动端的非 QUIC 局域网通道（mDNS/TCP+TLS）。

**文档联动**：[protocol.md](./protocol.md) §2.5/§4；[platform.md](./platform.md) §3；[stack.md](./stack.md)；[testing.md](./testing.md)。

---

## ADR-0020 移动端加回 QUIC：c-shared + JNI 薄桥；恢复 LAN 直连与 mDNS

**状态**：已定（2026-12-18）。修订 ADR-0019 的"移动端只经 NAS 的 WSS"；**保留** `core-ts`（TS 协议核心）与"不用 gomobile"。

**决策**

1. **移动端主传输改为 QUIC**：和桌面 / NAS 用同一套 QUIC 绑定（`quic-go`、ALPN `necto/1`、TLS 1.3、`binding_method=0x01`、transcript 绑 TLS exporter）。移动端重新拥有三态寻址：`lan`（mDNS）、`direct`（NAS 给的候选 / overlay）、`relay`（NAS 的 QUIC 中继）。
2. **不用 gomobile 怎么在 RN 里跑 QUIC**：加一个**很薄的原生 QUIC 桥**：
   - Go 侧 `cmd/quicbridge`（或 `native/quicbridge`）：用 `go build -buildmode=c-shared` 产出 `libquicbridge.so`（Android ABI：arm64-v8a / armeabi-v7a / x86_64 / x86）。**只封 `quic-go` 的传输原语**：监听 / 拨号、accept、开流 / 受流、流读写、关闭、`ConnectionState().ExportKeyingMaterial(label, nil, n)`、连接 / 流事件。
   - Kotlin 侧 `QuicBridge.kt`（JNI → .so）→ React Native TurboModule → JS。
   - **协议与加密仍在 `core-ts`**：JS 做 `Hello` / `Auth`、读帧、验签、派生会话密钥（exporter 由桥返回）——桥只搬字节。
3. **mDNS 发现（Android）**：`NsdManager` 做 register + browse `_necto._udp`（mDNS / DNS-SD）。需要 `CHANGE_WIFI_MULTICAST_STATE`（部分机型还要 `WifiManager.MulticastLock` 才收得到组播）。移动端 **advertise 自己的 UDP 端口**，也能 **browse 桌面 / NAS**；它的 QUIC **server 监听**（在桥里）允许桌面直连过来。配对 / 握手 / 成员校验与桌面完全一样。
4. **WSS 保留为回退**：UDP 被封或只能走反代时用 `wss://<nas>/ws/v1`（§2.5，`binding_method=0x02` + eph X25519）。它不再是唯一路径，但仍在实现范围。
5. **移动端可做 relay 的客户端**：经 NAS 的 QUIC 中继；**仍不做 relay 服务端**（不转发他人流量）。
6. `core-ts` 主体不变（协议、加密、队列、敏感判定）；新增 `packages/core-ts/src/transport/quic`（调原生桥）与 discovery 适配。

**代价**

- APK 又带上 Go runtime + quic-go 的 `.so`（每 ABI 10–20 MB 量级，待测）；回到了"Android 上有 Go"，但只是传输桥，不是整个 core。
- 手写 JNI + c-shared 构建链（NDK、交叉编译、Android 15+ 的 16 KB page size 兼容）；桥的 ABI 要稳。
- 移动端要维持 QUIC **server** 监听（UDP）与前台服务；Doze / 厂商杀后台依旧。
- Android mDNS 真机坑：组播锁、部分 ROM 的 `NsdManager`、`_necto._udp` 的服务注册限制——要真机验证。
- 维护两条移动传输（QUIC + WSS 回退）。

**护栏**

- 桥的 API 面 ≤ 10 个函数；**只包 `quic-go`**，不含任何 necto 协议逻辑（协议只在 `core-ts`）。
- 移动端 QUIC 与桌面共用完全相同的握手 transcript 与绑定（`binding_method=0x01` + exporter）；只有 WSS 回退用 `0x02` + eph X25519。
- 桥返回的 exporter 必须来自**这条** QUIC 连接（`ConnectionState().ExportKeyingMaterial`），不能用别的值。
- 与桌面共用 golden vectors（包括 QUIC 握手的 transcript）。
- 直连不跳授权：桌面 ↔ 移动的 QUIC 直连仍走 §4 握手 + 成员表检查。

**重审条件**

- 桥的维护/构建成本压过收益 → 回到 WSS-only（ADR-0019 旧方案），或评估 Kotlin 原生 QUIC 库替换 Go 桥。
- 移动端 LAN 直连真机不稳定 → 先保 QUIC relay，LAN 作为增强。

**文档联动**：[protocol.md](./protocol.md) §2.1/§2.5/§4；[platform.md](./platform.md) §3；[stack.md](./stack.md)；[testing.md](./testing.md)。

---

## ADR-0021 Admin Web 增加发送：浏览器解锁成 web 成员，经 WSS 发送剪贴板与文件

**状态**：已定（2026-12-18，按用户要求）。**登录方式后由 ADR-0023 修订**：admin token + cookie → 账号密码 + `Authorization: Bearer` token；下文提到 "admin token" 的地方一律按 ADR-0023 的登录凭据理解。

**背景**：原来 `apps/admin` 只读（设备 / 队列 / 存储 / 审计），用 admin token 登录；它是 NAS 控制台，不是 knot 成员，手里没有 `knot_key`。现在要求在 admin web 上**主动输入剪贴板内容同步到各设备**、并**下发文件**。内容必须用 `knot_key[epoch]` 加密、由成员私钥签名——admin token 解不开也签不了。

**决策**

1. **浏览器通过既有配对 / SAS 流程解锁成成员**（`platform=5`，web）：
   - 操作员在已信任设备上运行 `necto pair --sas` 生成 6 位码 → 在 admin 页的「解锁 / 配对」里输入 → 走 [protocol.md](./protocol.md) §4.6 的配对帧（经 `/ws/v1`）完成 `PairHello` / `PairAccept` / `PairConfirm`。
   - 浏览器在本机生成 Ed25519 / X25519 身份（私钥进 IndexedDB），得到 `device_id`，收到 `KeyGrant` 里封装的 `knot_key[epoch]`；成员表新增 `platform=web` 的成员。
- **解锁与密钥持久化**：`knot_key` 只在内存；持久化的是 `KeyGrant` 密文（用浏览器 X25519 公钥封的），刷新 / 重启后由浏览器解封——细节见 **ADR-0022**。
- **登录凭据（ADR-0023 后为账号密码 + Bearer token）不是成员凭据**：登录只能读面板，不能发送。发送必须先解锁。
2. **新增「发送」页**（P1 追加）：
   - **发剪贴板**：文本框（纯文本 `kind=0`）→ 标准 `ClipPut`；默认 `recipients=[]`（= knot 全员，不含自己），可多选设备。
   - **发文件**：拖拽 / 选择文件 → 浏览器分块（FastCDC）→ 每块收敛加密 → 经 WSS 发 `BLOB_CHUNK` 上传 NAS → 发 `FileOffer`（`mode=drop`，eager 上传已完成）。接收方从 NAS `ChunkFetch` 取块（与现有 drop 流程一致）。
   - 两者都是**标准 necto 消息 / 同样的 Envelope 格式与加密**；设备端不需要区分"来自 admin web"。
3. **通道 = WSS `/ws/v1`**（[protocol.md](./protocol.md) §2.5：`binding_method=0x02` + eph X25519）。浏览器只有 WebSocket，不能用 QUIC——**对 admin web 这是主通道，不是回退**。
4. **复用 `packages/core-ts`**：admin web 也 import 它做 CBOR、签名、加密、Envelope、分块（`@noble/*` 在浏览器可用）。`packages/web-shared` 仍只放 web 类型 / UI token。
5. **`seq`**：浏览器在 IndexedDB 里维护单调计数（origin = 浏览器的 `device_id`）；清掉 IndexedDB 就重新配对成新 device，旧 seq 不需要迁移。
6. **审计**：新增 `web.unlock`、`web.clip_put`、`web.file_offer`（只记 id / kind / size / 收件人数，不记正文）。
7. 原有只读接口与页面保留，登录读权限不变。

**代价 / 安全（必须记住）**

- **解锁后的 admin web 就是一个持有 `knot_key` 的成员**：它（技术上）能解 Envelope，和任何成员一样。页面 UI 只提供发送、不提供浏览历史；但密码学上按成员对待（吊销走 `device.remove` + 轮换）。
- 浏览器里放密钥 → 同源 XSS 可窃。要求：严格 CSP（禁第三方脚本 / 内联）、依赖白名单、`knot_key` 仅留内存（`KeyGrant` 密文可持久化，见 ADR-0022）、登录 token 按 ADR-0023（Bearer + sessionStorage）；可用 `necto devices remove` 吊销该 web 成员。
- 浏览器分块 / 加密受内存限制：P1 先限制大文件（几百 MB 量级，实测后再放开）。
- WSS 绑定没有 TLS exporter 通道绑定（同移动端 WSS 回退的既有风险）；admin web 没有 QUIC 选项。
- SAS 必须双方确认（沿用 §4.6 规则）。

**重审条件**

- "浏览器持 `knot_key`" 不可接受 → 只保留只读面板；发送仍由桌面 / CLI 完成。
- 浏览器端大文件 / 内存受限 → 先只做剪贴板文本；文件下发推到 P2。

**文档联动**：[platform.md](./platform.md) §4.5；[protocol.md](./protocol.md) §2.5 / §7.7；[security.md](./security.md) §8.4；[testing.md](./testing.md) T38–T40；[stack.md](./stack.md)；[design.md](../design.md) §8.4。

---

## ADR-0022 Admin Web 的密钥管理（方案 A 落地）：持久化 `KeyGrant` 密文，`knot_key` 仅内存

**状态**：已定（2026-12-18）。用户确认按方案 A（浏览器端加密，NAS 只排队转发），并追问重启后的 key 管理。

**要解决的问题**：ADR-0021 只写了"`knot_key` 只在内存，刷新要重新解锁"。那样每次刷新浏览器 / 重启电脑都要再拿一次 SAS 码，管理页不好用。

**决策**

1. **浏览器身份不换**：`platform=web` 的 Ed25519（签名）+ X25519（KeyGrant 解封）密钥对在浏览器首次解锁时生成，私钥存 **IndexedDB**（同源码）；不导出、不上传（只把公钥/签名发出去）。换浏览器 / 清站点数据 = 新设备，需重新 SAS 配对。
2. **持久化的是 `KeyGrant` 密文，不是 `knot_key` 明文**：把刚才收到的那份 `KeyGrant`（`epoch`、`kem`、`nonce`、`ct`、`issued_at_ms`…）原样存 IndexedDB。它本来就是用浏览器 X25519 公钥封的，没有浏览器私钥解不开。
3. **页面加载时解封**：用浏览器 X25519 私钥 + `KeyGrant.kem` 做 ECDH → HKDF → 解 `ct` → 得到 `knot_key[epoch]`，**只在内存**（页面关闭 / 刷新即丢，下次再解封）。因此 **刷新 / 重启浏览器不再需要 SAS 配对**，也不用让用户"重新导入"任何东西。
4. **可选的口令门**：设置里可以打开「每次打开需输入口令」——用 Argon2id(口令, salt) 派生 KEK，再把 `KeyGrant` 封一层。默认关闭（即"记住此浏览器"：和浏览器记住登录等价）。也可以选「仅本次会话」（`KeyGrant` 不落盘，刷新要重新解锁）。
5. **epoch 轮换**：收到新的 `KeyGrant` 就覆盖本地存的那份（只保留当前 epoch；浏览器只发送，不需要解旧内容）。被 `device.remove` 后，新 epoch 不会发 KeyGrant 给它；本地旧 grant 解新内容无意义，页面应在握手/解封失败时清掉本地 grant 并提示重新配对。
6. **`seq`**：与身份一起存 IndexedDB（落在同一设备上）；清数据 = 新 device，重新计数即可。
7. **锁定 / 忘记此浏览器**：清内存里的 `knot_key`（锁）；清 IndexedDB 的 KeyGrant + 私钥（忘记，需重新配对 / 同时去设备列表 remove 旧 web 成员）。

**安全含义**

- 这**没有改变 E2E**：NAS 仍只拿到 `KeyGrant` 密文（它本来就能看到，解不开——没浏览器私钥），`knot_key` 明文从不落盘。
- "浏览器重启自动解封"等价于"浏览器 profile 里的登录态还在"：能打开这个浏览器 profile 的人就拥有这个 web 成员。要更强 → 开口令门 / 选「仅本次会话」。
- 同源 XSS 仍是最大边界：严格 CSP、依赖白名单、无第三方脚本。私钥在 IndexedDB（同源），由浏览器存储保护。
- IndexedDB 被清 / 换浏览器 → 重新 SAS 配对；旧 web 成员条目仍然存在，建议同时 `necto devices remove`。

**重审条件**

- 要求"每次打开都必须重新认证" → 默认开口令门或「仅本次会话」。
- 浏览器存储能力限制（WebCrypto Ed25519 支持等）→ 退回 `@noble/*` 的原始字节存储（仍在 IndexedDB）。

**文档联动**：[platform.md](./platform.md) §4.5；[security.md](./security.md) §8.4；[testing.md](./testing.md) T38 / §5.6；[decisions.md](./decisions.md) ADR-0021。

---

## ADR-0023 Admin Web 登录：账号密码 + Bearer token（不用 cookie）

**状态**：已定（2026-12-18，按用户要求）。取代 `necto admin-token` + HttpOnly cookie 会话（ADR-0021 的登录部分）。

**背景**：原来的"admin token 换 HttpOnly cookie"是一个共享 bearer 口令 + 浏览器 cookie 的混合；用户要求改成**账号 + 密码**登录，**不要 cookie**。

**决策**

1. **管理员账号存在 NAS**：`admins` 表（`storage.md` §4.1）—— `username`、`password_hash`（Argon2id PHC 串）、`created_at_ms`、`last_login_ms`、`disabled`。可以是多个账号。
   - Argon2id：salt 16 B（随机）、m=64 MiB、t=3、p=2，hash 32 B；参数随 PHC 串存，可随硬件升级而改。
   - **没有默认账号 / 默认密码**。首次在 NAS 本机：`necto admin add <username>`（提示输入两遍口令；**不接受命令行参数传密码**，避免进 shell 历史）。`necto admin passwd <username>` 改密，`necto admin disable <username>` 停用。
   - **`necto admin-token` 及 token 机制删除**；旧 token 立即失效。
2. **登录接口**：`POST /api/auth/login`，JSON `{username, password}`。
   - 成功 200：`{ token, expires_at_ms, username }`（**JSON body，不是 Set-Cookie**）。
   - 失败 401：统一 `invalid_credentials`（不区分"无此用户"/"密码错"）；对同一 username / IP 做失败计数与退避（5 次 → 30s，逐次加倍，封顶 5 min）；记审计，不记口令。
3. **Bearer token**：32 字节随机 → base64url；**服务端只存 `SHA-256(token)`**（`admin_sessions` 表：`token_hash`、`username`、`created_at_ms`、`last_seen_ms`、`expires_at_ms`、`revoked_at_ms`）。所有 `/api/*`（除 `/healthz` 和 `/api/auth/login`）都要 `Authorization: Bearer <token>`。
   - TTL **30 分钟滑动**（每次成功请求续到 30 分钟后），**绝对上限 12 小时**；过期 → 401 → 前端清 token 回登录页。
   - `POST /api/auth/logout` 吊销当前 token；`necto admin passwd` / 禁用账号 → 吊销该用户全部会话。
   - 会话落 SQLite → `nectod` 重启不掉线（直到过期）。
4. **前端怎么存 token**：`sessionStorage`（每 tab）或内存；**不用 cookie、不用 localStorage**。同 tab 刷新仍在，关 tab 即要重新登录。每个请求带 `Authorization` 头；**服务端从不发 `Set-Cookie`**。
5. **没有 cookie 就没有 CSRF**：浏览器不会自动携带 `Authorization`；跨站请求读不到也带不上 token。仍然只允许同源（CORS 默认关闭；需要开放时必须白名单 origin）。**非 loopback 访问必须 HTTPS**（token 是 bearer secret）。
6. **发送解锁（SAS → web 成员）不变**：账号密码登录只够读面板；要发 `ClipPut` / `FileOffer`，仍需 ADR-0021 的 SAS 解锁（拿到 `knot_key`）。两层互不替代；管理员账号与 knot 成员无关。
7. **审计**：`admin.login.ok`、`admin.login.fail`、`admin.logout`、`admin.account.add`、`admin.account.disable`、`admin.passwd.change`（不带口令）。

**代价 / 安全**

- token 在 `sessionStorage` 里，**同源 XSS 可以偷**（以前 cookie 是 HttpOnly 的，JS 读不到）→ 严格 CSP / 无第三方脚本 / 依赖白名单比之前更重要。反过来不再有 cookie 自动携带，CSRF 面更小。
- 口令在浏览器 → 必须 HTTPS；日志/审计/错误消息里都不出现口令或 token。
- 账号体系多了"创建/改密/停用/锁定"的运维面（CLI 就能做，P1 不做网页上的用户管理）。
- 忘记管理员口令 → 只能在 NAS 本机 `necto admin passwd <username>` 重置。

**文档联动**：[platform.md](./platform.md) §4.5；[security.md](./security.md) §8.4；[storage.md](./storage.md) §4.1（`admins` / `admin_sessions`）；[runtime.md](./runtime.md) §4（`necto admin ...`）；[testing.md](./testing.md) T42–T44；[README.md](../README.md)。

---

## ADR-0024 Admin Web 可单独 Docker 部署（可选；默认仍内嵌）

**状态**：已定（2026-12-18，按用户问题）

**决策**

- 两种形态并存：
  1. **默认（内嵌）**：`apps/admin` 的 `dist` 经 `apps/admin/embed.go` 的 `//go:embed dist` 嵌入 `nectod` 单二进制；`web.admin = "embed"`。
  2. **单独 Docker（可选）**：镜像 `ghcr.io/<org>/necto-admin:<version>` —— **只含构建好的静态 SPA**（构建阶段用 node，运行阶段 nginx/Caddy，无 Node 进程）；`nectod` 设 `web.admin = "off"`，只出 `/api/*`、`/ws/v1`、`/healthz`。
- **推荐同一个反向代理、同一个 origin 按路径分流**：`/` → admin 容器；`/api/*`、`/ws/v1`、`/healthz` → `nectod:8080`。前端继续用相对路径 `/api/...`、`/ws/v1`，**不需要 CORS**；Bearer token 仍走 `Authorization` 头（无 cookie）。
- 反代必须转发 `/ws/v1` 的 **WebSocket Upgrade**（HTTP/1.1；Nginx 要 `proxy_set_header Upgrade $http_upgrade; Connection "upgrade"`；Caddy 天然支持）。
- **不同 origin**（admin 与 API 不同域名）也支持：前端用运行时 config 拿 API / WS 基址（或构建期 `VITE_*`）；`nectod` 配 `web.allowed_origins = ["https://admin.example.com"]`，对 `/api/*` 做精确 CORS（**不要 `*`**；不设 `Allow-Credentials`；预检允许 `Authorization, Content-Type`）。WebSocket 不走 CORS → `nectod` 要校验 `Origin` 头。非 loopback 两端都必须 HTTPS。
- 网络：`nectod` 的 web 端口**只在 compose 内网暴露**、由反代访问，不要再把 `8080` 映射到公网；容器内可 `web.bind = "0.0.0.0:8080"`。
- 镜像与 compose：`deploy/docker/Dockerfile.admin` + `admin.nginx.conf` + `compose.yaml`（`nectod` / `admin` / 反代，或复用你已有的 Caddy/Nginx）。两者用**同一个 release tag**；`/api/status` 返回 `version`，前端发现 admin 与 API 版本不匹配要提示。
- 新增配置（[runtime.md](./runtime.md) §2.1）：`[web] admin = "embed" | "off" | "<dir>"`（`--web-dir` 可覆盖 dir）；`[web] allowed_origins = []`。
- 不变的：同一份 `apps/admin` 代码、同一套 API / 认证 / 发送解锁 / E2E。

**代价**：多一个镜像和版本同步；反代 + CORS + WS Upgrade / Origin 配错会登录不上、收不到 SSE、WS 连不上；运维面变大（**P0 单机内嵌仍是默认**，单用户场景没必要拆）。

**文档联动**：[platform.md](./platform.md) §4.5「部署形态」；[stack.md](./stack.md) §6 构建产物；[runtime.md](./runtime.md) §2.1 `[web]`；[testing.md](./testing.md) T45。
