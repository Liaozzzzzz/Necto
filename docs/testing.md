# 验收与测试设计

> 配套：[design.md](../design.md) §12、[protocol.md](./protocol.md)、[transfer.md](./transfer.md)。
> 一页纸原则：**每条验收标准都能追到一个测试**。本文把 design.md §12 的 9 条 P0 验收项拆成可执行的用例，并补上协议层的 golden vector 与回归清单。

---

## 1. P0 验收 → 用例映射

design.md §12 的 P0 验收标准（4 条），逐条展开：

| # | 验收标准（原文） | 用例 | 怎么测 |
|---|---|---|---|
| A1 | Windows 复制一段文字，3 秒内出现在 macOS 剪贴板 | `T01-text-roundtrip` | 真机：Win 端 `Clipboard.SetText("…")` 计时到 Mac 端 `pb.string()` 出现；重复 20 次，P95 ≤ 3 s，全部成功。也跑假平台版（`FakeClipboard`）做 CI |
| A2 | Windows 拖一个 100 MB 文件进托盘，macOS 侧收到并校验哈希一致 | `T02-file-100mb` | 生成 100 MiB 伪随机文件（seed 固定）；Win 端 `file.send`；Mac 端落盘后 `BLAKE3 == blob_id` 且 `size` 一致 |
| A3 | 断网重连后自动恢复，不重复投递（origin + seq 去重生效） | `T03-reconnect-dedupe` | 拔网 X 秒（或 `iptables`/防火墙）→ 恢复 → 断言：事件只被应用 1 次、`ClipAck` 只 1 个、`seen_messages` 无重复；重连后发的新事件也到 |
| A4 | 复制密码 → 不跨端（系统标记生效） | `T04-system-marker` | 用带 `ExcludeClipboardContentFromMonitorProcessing` 的内容写剪贴板（Fake 或真机辅助程序）；断言：对端没收到、本端库无该正文、日志无正文、无 preview |

### 1.1 额外的 P0 必测（不属验收 4 条，但错了就发不出去）

| 用例 | 断言 |
|---|---|
| `T05-cold-start` | 首次启动（空 root）→ 生成身份、未配对；`status` 显示 `paired=false` |
| `T06-pair-qr` | 生成 QR → 另一实例用 `pair.accept_qr` → 双方 `devices.list` 出现对方；`knot_key` 已在两端可用（发一条 clip 成功） |
| `T07-pair-expired` | 二维码 5 min 后（FakeClock 推进）→ `accept_qr` 失败；token 已用一次 → 再扫失败 |
| `T08-pair-wrong-token` | 篡改 token → 失败，且 T 的成员表没变 |
| `T09-sas-mismatch` | SAS 不一致 → 中止、不配对 |
| `T10-loopback-same-device` | 本端写入 → 系统事件回来 → 被指纹吞掉（`applied_fingerprints` 命中），未产生第二个事件 |
| `T11-blocks-sender` | origin == self 的 ClipPut → 被丢（即使伪造一个回来） |
| `T12-degraded` | 对端不支持 HTML（能力位清掉）→ 收到文本 + `degraded_from=html`，history 标"已降级" |
| `T13-inline-threshold` | 256 KiB + 1 字节 → 走 blob，不 inline；`ClipPut` 帧 < 1 MiB |
| `T14-offline-queue` | B 离线，A 发 5 条 clip；B 上线 → 全收到且按 `(origin,seq)` 顺序 |
| `T15-ttl-expire` | FakeClock 推进 7 天 → NAS 队列清掉、设备收到时丢弃并回 `EnvelopeReject(expired)` |
| `T16-paused` | `pause.set(true)` → 捕获停、应用停；`pause.set(false)` 恢复 |
| `T17-revoke` | 移除设备 B → epoch+1 → B 的握手被拒（`ERR_REVOKED`）；B 用旧 epoch 发的信封被拒；A/C 仍能互发（新 epoch） |
| `T18-keygrant-catchup` | C 在轮换时离线 → 上线后从队列拿到 `KeyGrant(epoch+1)` → 能解新内容 |
| `T19-canonical-cbor` | 同一结构的两种编码（键序不同）→ 解析出同一结构 → 重新编码字节完全一致（golden） |
| `T20-frame-limits` | `payload_len > 1 MiB` → 拒帧；magic 错/version=2 → 拒帧；未知 frame_type → 忽略（不断连） |
| `T21-auth-bad-sig` | 篡改 `Auth.sig` → 握手失败；同一 IP 连续 10 次 → 冷却 |
| `T22-exporter-binding` | 两段 TLS 拼接（模拟中间人）→ transcript 不同 → 握手失败 |
| `T23-gc` | 块无引用 + `gc_grace` 过后 → 被删；有引用 → 不删；`chunk_refs` 先删，块后删 |
| `T24-sqlite-migration` | 空库 → `user_version` 到 TARGET；`user_version > TARGET` → 拒绝启动；golden schema 一致 |
| `T25-ipc-named-pipe` | Windows 命名管道 DACL 仅当前用户；Unix socket 0600；`necto status --json` 可解析 |
| `T26-quota` | `quota.bytes` 撑满 → 新 `FileOffer` 被拒（`quota_exceeded`）；已有队列不崩 |
| `T27-file-resume` | 传一半断网 → 重连 → `FileAccept.have` 含已收到的块 → 只传缺口；最终哈希一致 |
| `T28-file-checksum` | 篡改一个块的密文 → 解密/哈希失败 → `FileCancel(checksum_mismatch)`，不产出文件 |
| `T29-chunkfetch-nas` | A 上传后下线；B 上线 → `ChunkFetch` 从 NAS 拿块 → 校验通过（eager 的核心） |
| `T30-paste-no-op` | 本端剪贴板已经是该内容 → 不写系统剪贴板（changeCount 不变），仍 ack(applied) |
| `T31-dedupe-event` | 同一内容复制两次 → 2 个 event，1 个 content；NAS 只存一个 content 的 body 两次事件照样发 |
| `T32-large-inline-reject` | 伪造 inline > 256 KiB 的 ClipPut → 按 `ERR_TOO_LARGE` 拒 |
| `T33-wss-binding` | **WSS 回退**：`core-ts` ↔ `nectod` 经 `/ws/v1`，绑定 0x02（带 `eph_pub`）握手成功；一条 WS 二进制消息 = 一帧；`ClipPut` 往返；缺 `eph_pub` → `ERR_BAD_HS`；QUIC 多带 `eph_pub` → 拒 |
| `T34-ts-go-vectors` | Go 与 `core-ts` 对同一批 golden inputs 输出**逐字节相同**（content_id / cid / 密文 / 帧 / transcript） |
| **已实现的第一片（2026-12-18）** | `packages/core-ts` 的规范 CBOR、ContentId、SAS、CID/块密钥/密文、frame-sealed 与 handshake transcript/key 多套 `tests/vectors` 已回放；Envelope、Clipboard ClipPut、Pairing URI/messages/wrap 向量已接，并新增 TS session/WSS 客户端真实 WebSocket 集成、配对双方状态机、WSS 配对会话、Web 成员 ClipPut 发送、KeyGrant 向量与 admin IndexedDB 成员态测试、TS FastCDC 分块、manifest/file 消息与 MemberSession sendFile 测试 |
| `T35-mobile-quic` | Android：`core-ts` 经 `quicbridge`（c-shared + JNI）拨 NAS 的 QUIC；绑定 0x01 + **TLS exporter** 握手；`ClipPut` 往返；WSS 关掉也能同步 |
| `T36-mobile-lan-direct` | 同一 Wi‑Fi：`NsdManager` register/browse `_necto._udp` → 桌面发现移动端（或反过来）；QUIC 直连 `ClipPut` 成功，**不经过 NAS**（关 NAS 也通）。含 WifiManager `MulticastLock` 开启/未开时的对照 |
| `T37-mobile-relay` | 移动端走 NAS 的 QUIC `relay`：LAN 直连被防火墙挡住时仍能同步；移动端不转发他人流量 |
| `T38-admin-web-unlock` | admin web：已用账号密码登录（Bearer token）但**未 SAS 解锁**时发送被拒；在已信任设备 `necto pair --sas` 得 6 位码 → 在页面输入 → 走 `/ws/v1` 配对 → 浏览器成为 `platform=web` 成员（出现在 `devices` / `DevList`）；`KeyGrant` 存 IndexedDB；**刷新 / 重启浏览器后自动解封免配对**；清 IndexedDB 后才要重新 SAS 配对 |
| `T39-admin-web-clip` | admin web 文本框输入 → 发到全部设备（默认 `recipients=[]`）：所有设备（桌面 + 手机）都收到并应用；`event_id` 的 `origin` 是 web 成员；NAS 只存 Envelope 密文；可选只发给多选设备 |
| `T40-admin-web-file` | admin web 拖入文件 → 浏览器 FastCDC 分块 + 收敛加密 → `BLOB_CHUNK` 上传 → `FileOffer`；桌面收到文件且 `blake3` 与源一致；浏览器关掉后接收方仍能从 NAS `ChunkFetch` 取块 |
| `T41-admin-web-revoke` | 用 `necto devices remove <web device_id>` → 轮换 epoch → 该 web 成员握手被拒、新内容解不开；管理员账号登录仍可读面板 |
| `T42-admin-login` | `necto admin add admin`（口令两遍）→ `POST /api/auth/login`：错密码 401（统一错误）、对密码 200 返回 JSON `{token, expires_at_ms, username}`；无 `Authorization` 访问 `/api/status` → 401；带 Bearer → 200；logout 后 token 失效；连续失败触发退避 |
| `T43-admin-no-cookie` | 登录响应**没有 `Set-Cookie`**；只带 cookie 不带 Bearer 访问 `/api/*` → 401；token 存 `sessionStorage`（同 tab 刷新在、关 tab 没了）；不在 localStorage |
| `T44-admin-passwd-change` | `necto admin passwd admin` → 旧会话全部 401；旧口令登录失败、新口令成功；审计有 `admin.passwd.change` 且不含口令 / token |
| `T45-admin-standalone` | 单独 Docker 的 admin（ADR-0024）：同源反代按路径分流（`/`→admin、`/api/*`、`/ws/v1`→nectod）时登录 / 读面板 / 发送都通；`nectod` 的 8080 未直接映射到公网；不同 origin + `allowed_origins` 时 CORS 预检与 WS Origin 校验通过，未列入的 origin 被拒 |

---

## 2. 单元测试（`necto-core`，无 IO）

| 模块 | 测什么 |
|---|---|
| `codec` | 规范 CBOR：键升序、最短整数、禁止浮点；round-trip 字节相等；拒绝未知键类型错误；深层嵌套拒 |
| `ids` | `device_id` 派生、`content_id` 对同内容稳定、对空白差异敏感（`"a "` ≠ `"a"`）、`cid` 的域分离 |
| `crypto` | 各层 AAD 覆盖检查（改 AAD 任一字节 → 解密失败）；nonce 不复用（statistical + 代码审查）；`chunk_key` 确定；`clear` 后缓冲无残留（写一条专门用例） |
| `frame` | 解码器对 fuzz 输入不 panic（Go 原生 fuzz：`go test -fuzz`）；长度超限拒 |
| `envelope` | 签名验证；`origin != sender` 拒；`recipients` 空 = 全体（且不含 sender） |
| `core/clipboard` 的归一化 | 文本不 trim；HTML header 剥离 + 重算；DIB→PNG 的 alpha；文件名 sanitize（`../`, `CON`, NUL） |
| `sensitive` | 规则表（每条模式正/反例）；系统标记优先级（高）→ 启发式（低） |
| `chunk` | 确定性分块（同输入同切点）；<64 KiB 整块；`cid`/`chunk_id` 稳定；固定 nonce 只在此模块 |
| `manifest` | chunk 数 = 清单长度；offset/len 与原始文件一致；`cid` 在 ChunkRef 里且能解 |
| `state` | 队列状态机转换（queued → delivered → acked；非法转换拒绝）；TTL 到期 |
| `dedupe` | `(origin, seq)` 全表唯一；`(sender, msg_id)` 唯一；seen TTL |

**性质测试（Go 原生 fuzz / `testing/quick` 或 `pgregory.net/rapid`）**：

- 任意 0–2 MiB 字节 → 分块 → 重组 == 原字节（分块器是 lossless）。
- 任意 `ClipContent` → `content_id` 确定 + 不同内容（除哈希碰撞）不同。
- 任意合法 Envelope → 编码 → 解码 → 再编码 == 原字节。
- 任意两个乱序到达的 `(origin, seq)` 消息 → 结果与到达顺序无关（历史集合一致）。

---

## 3. 假平台 / 假传输：测试的骨架

### 3.1 `FakeClipboard`

```go
type FakeClipboard struct { mu sync.Mutex; state ClipboardState; changeCount atomic.Uint64 }
func (f *FakeClipboard) SetSystem(raw RawClip)  // 模拟用户复制（触发 watcher）
func (f *FakeClipboard) Current() RawClip       // 断言用
```

- 写入（我们）→ change_count += 1，触发 watcher（与真机一致）。
- 与真机语义对齐的**唯一**差异：没有 OS 的格式转换；`RawClip` 直接是归一化前的内容。

### 3.2 `FakeTransport`（内存总线）

```go
type Transport interface { Dial(addr) / Accept() / OpenStream() / SendFrame() / RecvFrame() }
```

- `MemNetwork`：一个 `HashMap<DeviceId, VecDeque<Frame>>`，可配置丢包/延迟/乱序/断连。
- `FakeClock`：`Advance(d time.Duration)` 触发所有 timer；不 `time.Sleep`；CI 在毫秒内跑完 7 天 TTL 用例。
- **关键**：用 `FakeTransport` 的测试跑**同一套** `SyncEngine` 逻辑（别为测试写第二套）；真实 QUIC 只在 `T02/T03/T29` 之类的集成用例里用。

### 3.3 测试夹具

- `NewFixture()`：临时 `NECTO_ROOT`、`FakeClipboard`、`MemNetwork`、`FakeClock`、一个"已配对"的两个设备（`pairedPair()` 直接注入 knot_key，而不是走配对流程——配对流程有独立用例）。
- 每个用例独立 root + 独立 DB，**不共享全局状态**。

---

## 4. Golden vectors（写进仓库，防协议漂移）

在 `tests/vectors/` 下放**确定的**输入/输出字节（用固定 seed 的身份）：

| 文件 | 内容 |
|---|---|
| `cbor-01.bin` | 一个 `ClipPut` body 的规范 CBOR（十六进制可读版 + `.hex`） |
| `content-id-01.txt` | `"hello"` / `"hello "` / 空串 的 content_id |
| `cid-01.bin` | 一个 64 KiB 块的 `cid`、`chunk_id`、密文（固定、seed 派生的 `knot_key`） |
| `envelope-01.bin` | 含签名的一封完整 Envelope |
| `frame-01.bin` | `SEALED` 帧的完整字节（含会话层加密，固定 session key） |
| `sas-01.txt` | transcript → 6 位 SAS 的样例 |

- 测试：`assert_eq!(encode(&x), include_bytes!("…"))`。
- 任何对编码规则的修改都必须同时改向量并写变更记录（否则 CI 红）。

---

## 5. 平台层测试

### 5.1 `CF_HTML`（最容易错）

- 固定样本：Windows 程序写入的 `HTML Format` 字节（含 5 个偏移量字段）→ 解析 → 取 fragment → 断言等于预期字符串。
- 我们的写入：构造完整 HTML → 检查 `StartHTML/EndHTML/StartFragment/EndFragment` 的实际位置：`buf[StartHTML..].starts_with("<html>")`、`buf[StartFragment..].starts_with(fragment)`、`buf[..EndFragment].ends_with("<!--EndFragment-->")` 前……**写一个"按偏移量回读"的校验函数**，两向都测。
- Windows 真机：`clip.exe` 写一段 HTML（若可行）、或一个 PowerShell 脚本用 `Set-Clipboard`（UTF-8），再从共享剪贴板读。

### 5.2 Windows 剪贴板

- 真机脚本（`tests/e2e/win/`）：`PowerShell` 调 `System.Windows.Forms.Clipboard.SetText` → 等 watcher 捕获 → 断言事件。
- 敏感标记：无法用 .NET 直接设置自定义格式 —— 用一个小 Win32 C 程序/或 `WinForms` 的 `DataObject.SetData("ExcludeClipboardContentFromMonitorProcessing", …)`（`DataObject` 允许自定义格式）。
- 大文件拖拽：`IDropTarget` 的单元测试不现实 → 真机手动清单。

### 5.3 macOS

- 轮询基线：启动后第一次不产生事件；`pbcopy` → 750 ms 内捕获。
- `org.nspasteboard.ConcealedType`：`osascript` 或小 Swift 程序设置。
- macOS 15 本地网络授权：手工验证 `Info.plist` 的 `NSBonjourServices` / `NSLocalNetworkUsageDescription` 有没有（缺了不弹窗）。

### 5.4 Android

- 单元（JVM）：`ClipTileService` 的逻辑抽成纯函数（读 `ClipData` → `ClipPut` 的映射），用 Robolectric 测。
- 仪器（可选）：`TileService` 点击行为需真机；**P1 才有**。
- **P0 的 Android 不在验收里**（design §12 P0 明确不做 Android）。P0 只保证 `core-ts` 的单测/golden 向量全绿、`tsc` 编译通过、RN 工程能 `./gradlew assembleDebug`。
- **React Native 界面**：`apps/mobile` 用 Jest + `@testing-library/react-native` 测纯 TS 组件（配对的 QR 展示、历史列表）；Kotlin 原生模块的纯映射函数用 JUnit 测；原生模块与 JS 的桥在模拟器/真机集成测。
- **`core-ts`（移动端 TypeScript 核心，ADR-0019 + ADR-0020）**：
- 纯逻辑单测（Vitest，Node 环境）：规范 CBOR、`content_id`、`cid`、帧编码、握手 transcript（QUIC 与 WSS 两个分支）、Envelope、ClipPut/ClipAck、队列去重、敏感判定。
- **golden vectors 双实现**：`tests/vectors/` 同一批输入，Go 与 `core-ts` 输出**逐字节相同**（`T34-ts-go-vectors`）。
- **WSS 互操作**：起一个真实 `nectod`（临时目录、测试端口的 `web.bind`），用 `core-ts` 的 WebSocket 客户端连 `ws://127.0.0.1:<port>/ws/v1` 走完整握手 + 一条 `ClipPut`（`T33-wss-binding`）。
- 拒绝用例：WSS 缺 `eph_pub` → `ERR_BAD_HS`；QUIC 多带 `eph_pub` → `ERR_BAD_HS`；一条 WS 消息里塞两帧 → 错；文本 WS 消息 → 拒。
- **密码学白名单**：`core-ts` 只能用 `@noble/*` 等 ADR-0019 的库；CI 用依赖清单检查（`pnpm list -r --depth 0`）卡住。
- **QUIC 桥（`cmd/quicbridge` + `QuicBridge.kt`）**：
  - Node/Go 侧单测桥的 C ABI 薄层（`quicbridge` 自身：dial/listen/stream/exporter 往返）；JNI 的 Kotlin 方法用 JUnit 打桩。
  - **真机/模拟器**（`T35-mobile-quic`）：`core-ts` 经桥拨 NAS 的 QUIC，验证 `binding_method=0x01` + exporter 与桌面一致（不是 WSS 的 0x02）。
  - **LAN 直连**（`T36`）：`NsdManager` 发现 + 直连；**relay**（`T37`）。
  - 桥不含协议：桥的导出符号里不应出现 `ClipPut` / `Envelope` 之类；代码评审 + 依赖检查。

### 5.5 NAS

- Docker：`docker compose up` → `GET /healthz` → `necto status`。
- 权限：容器内 uid 1000 写卷；模拟 root-owned 卷 → 报错信息可读（不是 `Permission denied` 的堆栈）。
- systemd unit：`systemd-analyze verify`。
- 两个容器（hub + 设备模拟）走真 QUIC。

### 5.6 Admin Web 登录与发送（ADR-0021 / ADR-0023）

- 纯逻辑：`core-ts` 在浏览器里的 CBOR / 签名 / 加密 / 分块与 Node 环境同一批单测 + golden（`T34`）；admin 的 `sendText` / `sendFile` 逻辑抽成纯函数用 Vitest 测。
- 登录（`T42`–`T44`）：`necto admin add` 创建账号 → `POST /api/auth/login` 换 Bearer token（JSON，非 cookie）→ `/api/*` 带 `Authorization`；错密码 401 统一错误；失败退避；logout / 改密 / 禁用 → 旧 token 401；**响应不出现 `Set-Cookie`**；token 只在 `sessionStorage`。
- 端到端（`T39` / `T40`）：起真实 `nectod`，浏览器（Playwright / 手动）用账号密码登录 → Bearer token → SAS 解锁 → 发送；断言桌面 / 手机收到、`origin = web 成员`、NAS 的 `envelopes.body` 是密文。
- 权限（`T38` / `T41`）：无 Bearer token 不能读 `/api/*`；**只有登录（未解锁）不能发送**（没有 `knot_key`、也构造不出合法签名）；解锁后按成员；`device.remove` 后失效。
- 解锁安全：`knot_key` 只在内存；IndexedDB 里只有身份私钥 + `KeyGrant` 密文（不放 `knot_key` 明文）；刷新 / 重启自动解封；CSP 检查（无 inline/第三方脚本）；可选口令门。
- CI 里 admin 的 build 与 Vitest 一起跑：`pnpm install --frozen-lockfile && pnpm test:admin && pnpm build:admin`。
- 单独部署（`T45` / ADR-0024）：`necto-admin` 静态镜像 + 同源反代的路由（`/`、`/api/*`、`/ws/v1`）；`[web] admin = "off"` 时 `nectod` 不返回页面但 API 正常；不同 origin 时 `allowed_origins` 的 CORS 与 WS `Origin` 校验；两端版本不一致时 UI 提示。
- **通知镜像（2026-12-19）**：`core/notify` + `tests/vectors/notify-01.json` 双实现 golden；`core/service` 真实 hub 的 `TestNotificationMirrorRoundTrip` 覆盖 NotifyPut → NotifyReply；桌面 App 测试覆盖应用内通知卡片与回复调用；Android `NectoNotificationListener`/`NotificationInbox` 通过 Kotlin 编译。真机通知回复仍属 §6 手工清单。
- **已实现（2026-12-18）**：admin 的 IndexedDB 成员态（只存身份私钥 + 加密 `wrap_C`，加载时解封进内存）、`SendPage` 粘贴 pairing URI 解锁并用 `confirmSAS` 确认、恢复已保存成员、发送 ClipPut 并持久化 `nextSeq`、文件选择器经 `MemberSession.sendFile` 上传 FastCDC 块并发 FileOffer；`core-ts` 已回放 FastCDC/manifest/transfer 消息测试。Web 成员连接时通过 `MemberProfile` 自报 `platform=web`（5）与 `Web 管理台 · <浏览器>` 名称。已新增 `tests/e2e/admin_web_test.go`（Playwright Chromium + 真实 nectod）：登录、进入发送页并确认仅登录没有发送表单（`NECTO_E2E=1 go test ./tests/e2e -run TestAdminWebLoginAndLockedSend -v`，需先 `pnpm build:admin` 并安装 Playwright Chromium）。`TestAdminWebSasUnlockAndSend` 进一步用真实浏览器跑空 hub bootstrap → 读取配对 URI → 确认 SAS → 成为 Web 成员 → 发送文本 ClipPut 并等待 EnvelopeAck；`TestAdminWebFileSendE2E` 用真实浏览器 SAS 解锁后上传文件，由一个进程内 Go trusted device 接收并断言落盘字节一致（T40）。`TestAdminWebRevokeE2E` 由真实 trusted device 经 `service.Rotate` 撤销 Web 成员并轮换 epoch，浏览器重载后 stored member 无法重连，而管理员 Bearer 仍可读面板（T41）。浏览器文件发送改为 `MemberSession.sendFileStream`：1 MiB 分片读取 + 增量 `StreamingFastCDC`，单块上传、按块进度，chunk 总数到流结束才确定；超过 512 块的 offer 不再内联清单：发送方先发只带 manifest digest 的 FileOffer，收到接收方的 `FileAccept.needManifest` 后再补发 manifest-only FileOffer（有单测模拟整个交换）。发送页已支持全部设备或勾选多台设备作为收件人。
- **M4 富格式 / 文件列表 / 大 blob（2026-12-19）**：`go test ./core/filelist ./core/clipboard ./core/sync ./core/localstore -count=1` 覆盖 FileList 编解码、ClipPut blob 校验、ContentId；`go test ./core/service -run 'TestLarge(Text|HTML|PNG)BlobRoundTrip|TestFileListClipboardRoundTrip' -count=1` 用真实测试 hub 覆盖 >256 KiB 文本/HTML/PNG 与文件列表的清单→CAS→ChunkFetch→应用/ClipAck 全链路；Windows 目标用 `GOOS=windows go test -c ./core/platform` 交叉编译并覆盖 `TestBuildHDrop`。macOS file-url、Windows CF_HDROP、Linux text/uri-list 的 OS 级真机往返仍需手工验收（Linux 需真实 Wayland/X11 会话与 wl-clipboard/xclip）；当前环境只完成 cross-compile 与 Go 单元/集成测试。
- **M5 relay / 直连自动化（2026-12-19）**：`go test ./core/frame ./core/wss ./core/quic -count=1` 覆盖 `RELAY_OPEN(ED)` 编解码、NAS listener 注册/发起/拒绝、两成员外层认证、内层 X25519 握手和双向转发；`go test ./core/service -count=1` 覆盖 `RelayListener` 服务接入、`SendFileToRelay` 与 LAN `FileAccept.have` 跳过；`pnpm --filter @necto/core-ts exec vitest run test/relay_client.test.ts test/relay_go_interop.test.ts test/addressing.test.ts test/direct_device_session.test.ts` 覆盖 TS relay 双端、三态寻址 2 s 超时、跨连接续传/取消，以及 **真实 Go NAS + Go listener 与 TS `RelayClient` 的跨语言互操作**（helper：`tests/interop/relaybridge`）。Android 生命周期与 relay listener 由 `pnpm --dir apps/mobile typecheck && cd apps/mobile/android && ./gradlew assembleDebug` 覆盖到编译级；T36/T37 的真机步骤仍需人工执行并记录手机型号/系统/网络条件。
- **P0 自动化覆盖（2026-12-18）**：`go test ./...` 包含 `core/quic` 握手/TLS exporter/ExpectedServerID、QUIC 与 WSS 共享会话逻辑、`core/service` 真实 hub 上 QUIC 优先与 WSS 回退、两台设备双向文本、离线队列、文件 CAS/ChunkFetch、重启后的 sender seed 和 incoming partial-chunk 续传、撤销队列清理、CAS TTL 清扫、`core/discovery` mDNS 注册/解析（无组播环境会 skip）；`core/service` / `core/wss` 覆盖上下线 DevList 广播、设备改名经 `MemberProfile` 同步到 NAS 成员表；`core/httpapi` 覆盖在线状态取实时已认证连接表。`apps/desktop` 覆盖首次启动派生 DeviceId、桌面 UI 配对后原地启动同步、设备在线列表；`pnpm test:desktop` 覆盖设备页 JoinHub、真实状态/邀请，以及文件历史页的选择文件与 Wails 文件拖放回调。真实 Windows↔macOS 手工清单仍未勾选，不能以单元/集成测试替代。

---

## 6. 手工验收清单（真机，每个里程碑一次）

**P0（Win + Mac + NAS）**

- [ ] Win 复制 → Mac 粘贴（< 3 s）— 20 次
- [ ] Mac 复制 → Win 粘贴
- [ ] Win 复制图片 → Mac 预览/粘贴
- [ ] Win 复制 HTML（网页选区）→ Mac 粘贴（富文本保持）
- [ ] Win 拖 100 MB → Mac 落盘、哈希一致
- [ ] Mac 拖 100 MB → Win
- [ ] 密码管理器复制 → 无对端事件、无本地历史、无日志
- [ ] 拔网 30 s 后恢复 → 期间的事件补到、不重复
- [ ] 两机同秒各复制 → 第三台显示两条历史，剪贴板是最后到达的
- [ ] 托盘/菜单栏：暂停、恢复、退出、打开历史
- [ ] 新设备扫码配对 → 立即能收到下一条 clip（不等重启）
- [ ] 移除设备 → 被移除端 `status` 显示 revoked；其余设备照常

**P1（Android）**（来自 design.md §12）

- [ ] 分享菜单发文本/图片/文件 → PC 收到
- [ ] 手机通知在桌面弹出 → 桌面回复 → 手机上出现回复
- [ ] 手机断网 1 h → 上线收到期间的 PC 剪贴板
- [ ] 快捷设置磁贴：`TileService.onClick` 读剪贴板路径**实测**（见 [platform.md](./platform.md) §3.4 的坑：可能要启动透明 Activity）
- [ ] 电池优化白名单后，息屏 30 min 仍在（记录机型/ROM）

**P2**

- [ ] 1 GB 文件改 1 MB → 只传增量
- [ ] 同时改同一文件 → conflicted copy
- [ ] 复制 500 MB 视频 → Finder 粘贴（惰性）— 依赖 ADR-0016 的 spike
- [ ] Windows 惰性粘贴的 Explorer 兼容（spike 清单 6 条）

---

## 7. 性能预算（测量的门槛）

| 指标 | 目标 | 测量 |
|---|---|---|
| 文本 clip 端到端（LAN） | P95 ≤ 1 s；验收 3 s | A1 |
| 文本 clip 端到端（WAN/relay） | P95 ≤ 2 s | 同上 |
| 捕获 → 构造 Envelope | ≤ 50 ms（文本 ≤ 1 KiB） | micro bench `clip_path` |
| 本端数据库写入 | ≤ 20 ms（WAL, FULL） | bench |
| 256 KiB 块加密 | ≤ 5 ms | bench |
| 100 MB 文件传输吞吐 | LAN ≥ 20 MB/s（SSD） | T02 |
| 内存（常驻，文本） | ≤ 60 MB（Wails 壳含 WebView 另算；Go 部分单独量） | RSS 采样 |
| 空闲 CPU | < 0.5%（轮询 750 ms 的 mac 是例外：< 1%） | Activity Monitor |
| SQLite（hub）1 万信封 + 1 万块查询 | 队列 SQL < 5 ms | `EXPLAIN QUERY PLAN` + bench |

---

## 8. CI 矩阵

| 平台 | 跑什么 |
|---|---|
| Linux（ubuntu-latest） | `go test ./...`（core 单测 + 性质/fuzz 种子 + golden + integ/FakeTransport）+ `go test -race ./core/...` + `go vet` + `golangci-lint` + `gofmt -l` |
| Windows（windows-latest） | 同 + `clipboard` 的 Win 后端（FakeClipboard 抽象之上）+ 命名管道 + Wails 桌面 `wails build` + WebView2 打包检查 |
| macOS（macos-latest） | 同 + 轮询逻辑单测（mock pasteboard）+ `wails build`（WKWebView） |
| Linux + `core-ts`（Node） | `pnpm --filter ./packages/core-ts test`（Vitest 单测 + golden 双实现 + WSS 互操作）；`tsc --noEmit` |
| Linux + Android | `sh apps/mobile/scripts/build-quicbridge.sh`（4 ABI，NDK）→ `cd apps/mobile && npm install && npm test -- --runInBand && cd android && ./gradlew assembleDebug`；Kotlin JUnit + Jest |
| Linux + Web | `pnpm build:admin`；`pnpm --filter ./apps/desktop/frontend build`；embedded 资源进 `nectod` 后 `healthz` 200 |
| Docker（linux/amd64） | 镜像构建 + `GET /healthz` + `/` 返回 React 页面 |

- 真机验收（§6）不进 CI，走每个 milestone 的手工 checklist。
- `go test -fuzz` 的 corpus 定期跑（frame / codec / cbor 三个 target；seed corpus 入 `testdata/fuzz/`）。
- `golangci-lint`：开 `errcheck` / `govet` / `staticcheck` / `ineffassign`；core 的非 test 代码里 `panic(` 经 grep 门禁（除启动期不可恢复错误）；禁止 `math/rand` 用于密钥与 nonce。
- iOS 壳：只跑 `xcodebuild -scheme Necto build` 的编译检查（可选，不阻断 P0/P1）。

---

## 9. 回归清单（发版前必跑）

- [ ] `T01`–`T45` 全部（核心的用 FakeTransport；A1–A4 真机；T33/T34 跑 `core-ts`；T35–T37 在 Android 真机/模拟器；T38–T44 在浏览器；T45 在 compose 环境）
- [ ] golden vectors 未变（或变更已解释）
- [ ] **Go 与 `core-ts` 的 golden 输出逐字节一致**（协议改动时必跑）
- [ ] 协议版本号、`capabilities` 位图未破坏旧端（用 `v0.1` 录下的样本帧回放）
- [ ] SQLite 从上一个发布版升级（迁移跑通）
- [ ] 从旧版本升级后，配对/密钥仍可用（`keys.db` 兼容）
- [ ] 卸载/重装不丢数据（未删数据目录时）
- [ ] 日志里 grep 不到测试用的 secret 字符串 / 剪贴板正文

---

## 10. 已知缺口（记录，不掩盖）

| 项 | 说明 | 什么时候补 |
|---|---|---|
| `TileService` 读剪贴板 | Android 10+ 在 `onClick` 里可能读不到 → 改透明 Activity；**待真机验证** | P1 前 |
| Windows `IDataObject` 惰性粘贴 | 全部不确定，需 spike（ADR-0016） | P0 后 |
| macOS 15 本地网络授权 | 缺 plist 会静默失败 → 写进 CI 的 plist 检查 | P0 |
| 跨端时钟 | 排序只用 `received_at_ms`；`created_at_ms` 仅展示——**测一下**两台时钟差 1 h 时历史顺序不乱 | 已约定 |
| 假平台与真机的差异 | `FakeClipboard` 不做 OS 格式转换 → `CF_HTML` 必须单独用 golden + 真机测 | §5.1 |
| 群组消息的扇出 | 32 成员 × 每条 ClipPut 的 `envelope_recipients` 行数 | bench，P1 |
| **Go 与 `core-ts` 两套实现漂移** | 协议改动只改一端 → 移动端解密/验签失败。靠 golden vectors + 互操作测试 + 评审清单 | 每次协议改动、P1 前 |
| **Android QUIC 桥（c-shared + JNI）** | NDK 4 ABI、JNI 线程/内存、16 KB page size、exporter 透传 | P1 前 spike（`T35`） |
| **Android mDNS（NsdManager / MulticastLock）** | 部分 ROM 收不到组播；找不到时用 NAS 候选地址 | P1 前真机（`T36`） |
| **WSS 回退无 TLS 通道绑定** | 仅 UDP 被封时走；MITM 可当 relay，内容层仍 E2E。见 [security.md](./security.md) §8.2 | 已接受，文档写明 |
| **RN JS 线程在后台的存活** | 前台服务 + 厂商白名单；部分 ROM 会杀 | P1 真机测 |
| Wails 桌面的 WebView 差异 | WebView2/WKWebView 的 JS 差异与 Wails 的 Bind 类型映射 | 实现时，见 `wails doctor` |
| iOS 壳 | 可编译但无功能，不进验收 | P1 之后 |
