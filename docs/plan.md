# 剩余增强功能实现计划

> 本文是 2026-12 之后剩余增强项的执行清单。按依赖与风险排序；每一项在实现、测试和文档补齐后才勾选完成。
> 状态约定：`[x]` 已完成并提交，`[ ]` 待办。

## 进度总览

| 阶段 | 内容 | 状态 | 验收信号 |
|---|---|---|---|
| M1 | KeyAck 发送方跟踪/重试 | 已完成 | 每个收件人的 KeyGrant 有持久状态；断开、重启和丢回执后可重试；收到真实 KeyAck 后停止 |
| M2 | ClipAck 与 `deliveries` 投递账本 | 已完成（核心） | 事件按设备记录 queued/sent/acked/skipped/failed；收件人持久化后回 ClipAck；发送方可筛选收件人并重试 |
| M3 | `upload_policy=lazy` 与发送端上传进度 | 已完成（核心） | lazy 不发块直到对方接受；发送端逐块 `bytes_done` 可见且重启可恢复；桌面 UI / CLI 显示 |
| M4 | 富格式剪贴板 | 代码已完成（内联 HTML/RTF/PNG、文件列表、>256 KiB blob、macOS/Windows/Linux 后端；真机验收待） | HTML / 图片 / RTF / 文件列表在协议、采集、应用、历史和 UI 上闭环；不支持时明确 skipped |
| M5 | 手机 QUIC server / LAN 直连 / relay | 代码已完成（三态寻址、NAS relay、直连续传/取消、生命周期事件；真机验收仍待执行） | 手机监听并广播；桌面可解析、直连 LAN，跨网经 NAS 转发；真机/模拟器验收 |
| M6 | Core-TS 跟随与全链路验收 | 核心已完成（core-ts 跟随、全量自动化验证） | Android / admin web 行为和 Go 一致；全量测试、构建和文档更新 |

> 2026-12-19 目标收口：用户目标的六项核心能力均已落地并有自动化覆盖（KeyAck、ClipAck/deliveries、lazy 与发送进度、内联富格式剪贴板、手机 QUIC server / LAN 直连、NAS 转发）。随后 M5 的 NAS relay 路由、三态寻址、直连续传/取消和 Android 监听生命周期，以及 M4 的文件列表、>256 KiB blob、Linux/Windows 剪贴板后端和 M6 文档清理也已完成。当前清单只剩**真机/模拟器手工验收**未勾选。

## 通用约束

- 不破坏现有 `necto/1` 线格式；一旦需要新字段或新 Control，先更新 [protocol.md](./protocol.md) 与冻结向量，并保留旧对端兼容路径。
- 所有持久状态都进 `core/localstore`（设备侧）或 `core/store`（NAS）迁移；迁移后可重复启动、可从旧库升级。
- 网络发送一律“先落库，再发送，收到确认才清/标 acked”；重试必须有退避、上限、幂等键和可观察状态，不能无限刷流量。
- 协议行为放 `core/*` 纯逻辑包并写单测；真实连接/重启行为放 `core/service` 集成测试。UI 改动补前端测试并同步 Wails bindings。
- 每阶段单独提交，提交信息用 `feat(scope): ...`；完成时更新 README、相关 `docs/*.md` 与 [testing.md](./testing.md) 的验证命令。

---

## M1 — KeyAck 发送方跟踪/重试

现状：`Service.Rotate` 只把每份 KeyGrant 发给 hub 队列；hub 收到收件人的 KeyAck 后只把 `key_grants.state` 置 2，发起方看不到“谁已确认”。

### 实现清单

- [x] 设备侧新增持久 `key_grants_out`（或等价表）：`grant_id`、`epoch`、`grant_to`、`body`、`state`、`attempts`、`next_try_ms`、`acked_at_ms`、`expires_at_ms`、`last_error`。
- [x] `Rotate` 在发送前把每份 KeyGrant 写入设备侧账本；发送失败的也保留，供重连/定时重试。
- [x] hub 把已接受的 KeyAck 形成给 `actor`（原发起方）的持久回执：离线时可在发起方下次连接补发，在线时即时转发。
- [x] 协议层复用现有 `KeyAck { epoch, grant_id }` 回执格式，不新增线类型；明确“hub→actor 只做通知、不改变 ack 含义”，并补文档。
- [x] `Service` 消费 `KeyAck`：校验 grant_id/epoch、只匹配本机发出的未完成 grant，更新 `acked`，不得误把别人的 ack 当作自己的成功。
- [x] 重试：连接建立后与周期 ticker 扫描到期 pending 行，按退避重发同一 grant body（幂等）；超过 TTL 标 `expired`/`failed`，不无限重试。
- [x] 状态查询：给调用方/测试提供当前 epoch 的发送方账本摘要（acked/pending/exhausted），用于 UI 后续展示。
- [x] 集成测试：A 轮换 → B 离线 → A 看到 pending；B 上线并 ack → A 收 ack 后 acked；模拟 ack 丢失 → A 重发同一 grant → B 再 ack → A 最终停止重试；重启后状态保留。

### 验收

```sh
go test ./core/keygrant ./core/store ./core/service ./core/wss -count=1
```

---

## M2 — ClipAck 与 `deliveries` 每设备投递账本

现状：`core/clipboard` 有 ClipAck 编解码，但 `core/service` 还没消费；`core/localstore` 没有 `deliveries` 表，也不知道某事件哪些设备没收到。

### 实现清单

- [x] 设备侧迁移新增 `deliveries(event_id, peer_id, state, updated_at_ms, attempts, next_try_ms, last_error, acked_at_ms)`；状态覆盖 queued/sent/acked/skipped/failed，主键 `(event_id, peer_id)`。
- [x] 发布事件时为当时所有本地已知 active peers 登记 deliveries（广播信封仍由 hub 按当时成员表解析）；同一 `(event_id, peer)` 重插不重置 terminal/重试进度。新加入或尚未出现在 DevList 的成员不在该事件账本中。
- [x] 收端在事件**持久化后**（应用成功/不支持/应用失败分别对应 applied/skipped/failed）发送 ClipAck 信封，带回 `event_id, origin, seq, result, reason, applied_at_ms`；重复消息只重发 ClipAck，不重复应用。
- [x] 发送方验证并解出 ClipAck：只更新本机发出事件的对应 peer；applied 标 acked，skipped/failed 不重试并保留原因；不能把未知/skewed event 写入剪贴板历史。
- [x] 重试器按退避重发未终态 deliveries 的原信封（30 s 起、上限 1 h、7 天窗口）；断线重连/重启恢复；hub 对同一 `(sender,msg_id)` 再次推送未终态收件人。
- [x] `deliveries` 查询 API：`EventDeliveries` 按事件列出收件人状态，`HistorySentTo`/`ListEventsSentTo` 按 recipient 筛选历史，`RetryDelivery` 定向重发。
- [x] 桌面历史详情展示 deliveries：`GetEventDeliveries` Wails 方法返回 peer/state/attempts/acked_at/reason/last_error，HistoryPage 显示每收件人的 待发送/已发送/已应用/已跳过/失败 状态并给非 acked 行提供“重试”按钮（`RetryEventDelivery` → `service.RetryDelivery`）；新增前端与 Go 状态映射/错误路径测试。历史详情还可点击收件人，以 `GetHistorySentTo` 过滤事件列表（复用 `service.HistorySentTo`），并支持清除筛选；移动端 UI 仍未做。
- [x] Go 主链路接入后，`core-ts` 的 `DeviceSession` 在应用/不支持/失败后发 ClipAck（无 `onClip` 时 skipped）；admin web 的 `MemberSession` 只发送、不消费 ClipAck。
- [x] 集成测试：A 发文本 → B 收到并 ack → A 账本 acked；C 离线保持 pending/上线后 acked；应用失败 → failed，无应用器 → skipped；`RetryDelivery` 重发同一信封 → hub 再推送 → B 只重发 ClipAck 不重复应用；未知结果/错 peer 不误改账本。
- [x] 文档：storage.md 增加 v0008 DDL 与状态机；protocol/clipboard/readme 的相关“仍未接线”段落更新。

### 验收

```sh
go test ./core/clipboard ./core/localstore ./core/service -count=1
```

---

## M3 — `upload_policy=lazy` 与发送端上传进度

现状（已完成）：`file.upload_policy` 已接入 `service.Options`；eager 先上传，lazy 等 FileAccept 后上传；接收端周期重试 ChunkFetch；发送端逐块写 `bytes_done` 并从持久前缀恢复。

### 实现清单

- [x] 把 `file.upload_policy` 接入 `service.Options`（桌面 sync、CLI 全部构造点），默认 eager。
- [x] lazy 路径：发送方只生成清单并发 `FileOffer`，不预先往 hub CAS 传块；收件人接受后才上传，接收端周期 ChunkFetch 拉块，完成 `FileDone`。不需要新协议字段。
- [x] core-ts 跟随：`DeviceSession.sendFile` 新增 `uploadPolicy: "lazy"`；hub 模式同样等待 FileAccept 后才发送块，新增 FileAccept 前零块/接受后全块的 Jest 测试。
- [x] lazy 的发送过程需要在线连接；发送方离线时接收端保持 active 并重试 ChunkFetch，发送方重连/重启后继续；取消会停止后续块并发送 FileCancel；没有额外超时失败。
- [x] 发送端逐块进度：每上传一块写 `transfers.bytes_done`（条件 UPDATE，避免覆盖终态）并触发 `OnTransferChanged`；重启后按 `bytes_done` 的 manifest 前缀继续，不重复计费。
- [x] `CancelTransfer` 覆盖 lazy 等待与上传阶段（上传循环每块检查映射/取消；终态写入可读 reason）；已有 eager 取消仍回归通过。
- [x] 桌面文件历史显示发送端 `bytes_done/size` 与状态（已有 UI，补 outgoing 进度测试）；无需新增 Wails 字段；`necto send --wait` 打印字节变化的逻辑复用同一字段。
- [x] 集成测试：eager 多块上传每个前缀进度；lazy accept 前 hub CAS 0 块、accept 后收件人拿到完整文件；取消 lazy 等待；接受标记+部分前缀+进程重启后续传；两种策略内容哈希一致。

### 验收

```sh
go test ./core/config ./core/service ./core/transfer -count=1
pnpm --filter @necto/desktop-frontend test
```

---

## M4 — 富格式剪贴板

现状：协议 `kind` 常量已有。本轮已把 **≤256 KiB 的内联 HTML / RTF / PNG** 从 `core/sync.NewClipPut`、`localstore.InsertContent/RemoteContent`、`service.PublishCapturedClip` + `Options.ApplyClip` 接到桌面采集/回写；macOS NSPasteboard 读 HTML/RTF/PNG（TIFF 会转 PNG），Windows 读写 CF_HTML / RTF / 注册 PNG，并把 CF_DIB/CF_DIBV5（24/32 位、BI_RGB/BI_BITFIELDS）与 PNG 双向转换（写 PNG 时同时提供 CF_DIBV5 与 PNG）。文件列表、>256 KiB blob 通道、Windows HDROP、Linux 后端现已补齐，仅真机验收未执行。桌面历史详情已有图片/沙箱 HTML/RTF 源码预览；core-ts 已按 `acceptedClipKinds` 分发内联 HTML/RTF/PNG；Android 用 `ClipData.newHtmlText` 写 HTML、用缓存 PNG + FileProvider content URI 写图片、用 `text/rtf` ClipDescription 写 RTF。

### 本轮已完成（内联富格式）

- [x] `core/sync.NewClipPut` 支持 HTML/RTF/PNG 内联 payload；HTML 先按 CF_HTML 归一化，ContentId 基于归一化字节，默认 MIME 与 `DegradedFrom` 可填写；`NewTextClipPut` 复用同一路径。
- [x] `localstore.InsertContent` / `InsertRemoteContent` / `GetEventContent` 支持任意内联 kind；`GetEvent` 不再把富二进制塞进 JSON `text`，历史列表保留 kind/弱预览/大小。
- [x] `service.PublishCapturedClip` 发布富事件并沿用 deliveries/ClipAck；入站 HTML/RTF/PNG 经 `Options.ApplyClip` 应用，缺少写入器返回 `AckSkipped`，不支持或 blob payload 明确 skipped；纯文本旧路径不变。
- [x] 桌面 macOS NSPasteboard 读取/写入 HTML/RTF/PNG（`ConcealedType` 优先跳过）；桌面 Windows 读取/写入 `HTML Format`（CF_HTML）/`Rich Text Format`/注册 `PNG`，跨平台编译通过。Wails 历史回写按 kind 走 `RichClipboard`，不再把二进制当文本写。
- [x] 桌面 watcher 选择最丰富格式（HTML→RTF→PNG→文本），预览使用纯文本兜底；历史详情对富格式显示弱预览/类型提示。Go/前端测试覆盖构造、历史、ClipAck、采集与应用。
- [x] 桌面历史详情富预览：`GetEvent` 按需返回 `content_base64`；PNG 显示图片预览，HTML 在 `sandbox=""` + CSP `default-src 'none'` 的 iframe 中渲染并显示源码，RTF 显示源码。新增 HistoryPage 测试覆盖图片/沙箱 HTML/RTF 源码。

### 仍需完成

### 实现清单

- [x] 文件列表：新增 `core/filelist` canonical CBOR 清单（文件条目 + transfer manifest + transfer_id/blob_id）；`ClipPut(kind=4)` 用 blob 引用清单并在 `blob` 内联同一清单，文件字节走既有 FileOffer/CAS/ChunkFetch 惰性传输。macOS `public.file-url`、Windows `CF_HDROP`、Linux `text/uri-list` 采集与写回已接。
- [x] >256 KiB 富内容：HTML/RTF/PNG/文本使用单条目 FileList 清单 + 加密分块 CAS；接收方通过 `ChunkFetch` 拉取并校验 `blob_id`/`content_id` 后应用。新增 `Options.MaxBlobBytes`（配额）、`OnBlobProgress`（进度）与 ctx 取消；未引入 `ClipFetch` 新消息，复用现有 FileOffer/ChunkFetch 通道。
- [x] Windows 图像读取：CF_DIB / CF_DIBV5 → PNG 归一化（24/32 位、BI_RGB/BI_BITFIELDS，纯 Go 解码 + 测试 + Windows 交叉编译）。
- [x] Windows 图像写回：PNG → CF_DIBV5（32 位 BGRA、top-down、RGBA bitfields、LCS_sRGB）+ 注册 PNG，同一次 `EmptyClipboard` 写入；纯 Go 往返测试与 Windows 交叉编译通过。
- [x] Windows 文件列表：`DragQueryFileW` 解析 `CF_HDROP`，写回构造 `DROPFILES` + UTF-16 双 NUL 路径列表；纯 Go `buildHDrop` 测试。
- [x] core-ts 富剪贴板分发：`ClipKind` 补齐 HTML/RTF/PNG 常量；`DeviceSessionConfig.acceptedClipKinds` 声明可应用 kind（默认仍只文本），ClipPut 记录带 `inline` 字节；已加 HTML 接受与默认跳过测试。
- [x] Android 接收内联 HTML：`MobileRuntime` 声明 Text+HTML+RTF+PNG，`DeviceSession` 分发 `onClip` 后调用 `writeClipboardRich('html', base64, preview)`，Kotlin 用 `ClipData.newHtmlText` 写系统剪贴板。
- [x] Android 接收内联 PNG：`writeClipboardRich('png', ...)` 写缓存 `necto-clipboard/*.png`，用 `FileProvider`（`<package>.necto.fileprovider`，`cache-path necto_clipboard`）取 content URI 写 `ClipData.newUri`；新增 manifest provider 与 `res/xml/necto_clip_paths.xml`。
- [x] Android 接收内联 RTF：`writeClipboardRich('rtf', ...)` 用 `ClipDescription("Necto RTF", ["text/rtf"])` + `ClipData(description, Item(rtf))` 写系统剪贴板；新增 core-ts 声明接受 RTF 的测试。
- [x] Android HTML 剪贴板采集/发送：`ClipboardRead.html`（敏感时 null）+ `DeviceSession.sendClip(kind,payload,mime,preview)` 通用 API + `MobileRuntime.sendClipboardRich`（256 KiB 内联上限、敏感跳过、无 HTML 时回退文本）+ 总览“发送剪贴板原文”按钮；`sendClip` 有 core-ts 单测。
- [x] Android PNG/RTF 剪贴板采集/发送：`ClipboardRead` 增加 `rtf` 与 `pngBase64`（PNG content URI 按 PNG 签名校验并限制 256 KiB）；`chooseClipboardContent` 按 HTML→RTF→PNG→text 选择并逐级回退，新增 Jest 测试；已接入“发送剪贴板原文”按钮。
- [ ] macOS/Linux/Android 富文本往返真机验收；Linux 后端已实现 `wl-paste`/`wl-copy` 优先、`xclip`/`xsel` 回退（含 HTML/RTF/PNG/文件 URI-list），仍需真实桌面会话验收。

- [x] 桌面历史详情富 UI：PNG 图片预览、HTML 沙箱预览与源码、RTF 源码。
- [x] 更完整富 UI：桌面历史详情新增文件列表预览（文件名、大小、是否已下载/可放回剪贴板）；移动端已支持内联 HTML/RTF/PNG 收发（M5 前完成）。HTML/RTF 排版还原仍按平台原生渲染能力，不接受远程脚本/资源。
- [x] 富格式跨端 golden vectors：`tests/vectors/clip-html-01`、`clip-png-01`、`clip-rtf-01` 与 `clipack-01`（均含 json/bin/hex）；Go 与 core-ts 都能 decode 后 byte-for-byte 重编码。
- [x] 跨端互操作：`core/service/rich_blob_test.go` 用真实测试 hub 跑通 >256 KiB HTML、PNG、文本 blob 与文件列表的往返（清单、分块、ClipAck、应用回调）。
- [x] 文件列表/大 blob 已完成并更新 README 的“P0 之后仍未实现”状态；剩余仅为真机/双机手工验收。

### 验收

```sh
go test ./core/clipboard ./core/sync ./core/service -count=1
pnpm test:core-ts
pnpm --filter @necto/desktop-frontend test
```

---

## M5 — 手机 QUIC server / LAN 直连 / relay

现状：`cmd/quicbridge` 的 listen/accept C ABI 与 Kotlin/JNI 透传已有测试；`core-ts` 的 `HandshakeServer`、`QuicServer`、`RelayClient`、`RelayListener` 已可完成 QUIC 绑定握手与 relay 内层 X25519 握手；`DeviceSession({directPeer:true})` 支持文本/文件双向收发、FileAccept.have 续传、取消与能力位检查。Android `MobileRuntime` 在配对后启动 `QuicServer` 监听、注册 `_necto._udp` 并打开 NAS relay listener；`NectoService` 通过 `NectoServiceState` 事件把前台服务启停传给 JS，退后台/服务销毁时释放 listener 和广播并在服务重建时重新注册。桌面 `onStartup` 起后台 `discovery.Browse`、设备行显示 `lan_address`、可做固定身份握手探测；hub 离线时剪贴板直投与 `sendFilesViaLAN` 先走 LAN，再走 relay 的 `RELAY_OPEN/OPENED/DATA` 双向会话（不写 hub outbox/deliveries）。手机将各会话 seen 集合合并，且**不转发第三方流量**。新增 `selectAddress`（2 s/候选、lan→direct→relay、上次成功 origin 优先）与 `sendTextToPeer`，origin 持久化于 `necto.routes.v1`。真机/模拟器验收仍未执行。

### 实现清单

- [x] `quicbridge` 的 listen/accept 服务端原语、导出函数及 loopback accept/stream/exporter/关闭测试（已有；本轮复核）。
- [x] Kotlin/JNI 的 `listen` / `accept` / `acceptStream` 透传（已有 `QuicBridgeModule`/`QuicBridgeNative`）。
- [x] Android 前台服务生命周期内调用监听，退后台/被系统杀时正确关闭和释放端口并重新 advertise。`NectoService` 在 onCreate/onDestroy 发 `NectoServiceState`，`MobileRuntime` 启停 QUIC listener/mDNS 广播并重建 relay listener；进程被杀时由操作系统释放端口，服务重启/开机由 Headless JS init 或生命周期事件恢复。
- [x] `core-ts.HandshakeServer`：QUIC/WSS transcript、Hello/HelloAck/Auth/AuthOk、客户端签名验证、允许首次配对、unknown peer 拒绝；`QuicServer.listen/accept` 基于 bridge listen/accept/acceptStream + TLS exporter，返回服务端 `QuicClient` 连接对象（已用 TS client 双向握手和 Ping/Pong 测试）。
- [x] `DeviceSession` 的 `directPeer:true` 文本角色：直接连接时对已处理入站信封回 `EnvelopeAck`，失败回 `EnvelopeReject`；`sendText` 可等待它，已用双向内存对等传输做单测。
- [x] 直接链路的文件块：`directPeer` 下先发带 manifest 的 FileOffer，收 FileAccept 后再通过 `sendChunkFrame` 直接流式发块，接收端完成后回 FileDone；hub 模式仍在 offer 前把块传 NAS CAS。已用双端内存对等传输覆盖 300 KiB 文件与进度。
- [x] 直连文件 FileDone 超时重试：`DeviceSession.sendFile` 在 directPeer 下等待 FileDone 超时后重发全部块（默认 `directRetries=2`，直接对等默认 30s 超时；幂等接收端只收缺失块）；新增丢一块后重试成功的 MemoryTransport 测试。
- [x] 完整直连断点续传与取消：直接发送依据 FileAccept.have 只补发缺失块，超时后重发 FileOffer 取新 have；`DeviceSession.cancelFile`/`AbortSignal` 发 FileCancel；`DeviceFileResumeStore` 让新 `DeviceSession` 跨连接复用已验证前缀（移动 runtime 已接入内存 store）。发送前检查 `FILE_DROP` 能力位；Go LAN 文件发送也跳过 `accept.Have` 中的块。
- [x] Android 运行时监听：`MobileRuntime` 在配对后启动 `QuicServer.listen("0.0.0.0:0")`，accept 的 QUIC 连接建立 `DeviceSession directPeer`（直接文本/文件）；`NectoModule.advertiseQuic/stopAdvertiseQuic` + `NsdLanAdvertiser` 注册/注销 `_necto._udp` TXT `id/v/fp`；暂停和重新配对时释放 listener。
- [ ] 后台生命周期真机验证：前台服务/息屏/系统杀进程时是否持续监听并正确重新 advertise；代码已接 `NectoServiceState` 启停事件与 init/pair/resume 兜底，需真机复测。
- [x] 桌面 mDNS 浏览 LAN 候选：`apps/desktop/lan.go` 周期 `discovery.Browse` 发现 `_necto._udp`，`GetDevices` 返回 `lan_address`，设备页显示“LAN 候选”；已用 fake browse + 设备列表测试。候选仍只是地址提示，不改变当前 hub 连接。
- [x] 桌面 LAN 握手探测：`ProbeLanPeer` 读取 mDNS 候选和本地 peer 公钥，以 `ExpectedServerID` 固定 device_id 做 QUIC `Dial` 并发送 Ping / 等 Pong；设备页候选点击后调用并显示结果。已测成功/失败/无候选/非法 ID 和桥接测试。
- [x] 桌面 hub 离线 LAN 直投（剪贴板捕获）：`captureText` / `captureRich` 触发 `forwardClipboardEventToLAN`，从 deliveries 找到同一封 outbox 信封，按 mDNS 候选向未终结的收件 peer 发送并等 `EnvelopeAck`；不改 outbox/deliveries 状态，hub 恢复后仍按原队列补发。测试 fake send 校验 msg_id/payload/peer/地址和 outbox 保持 pending。
- [x] 跨传输去重：`DeviceSession.mergeSeenIds` 可并入其它会话看到的 msg/event id；MobileRuntime 把合并后的 seen 集合广播给 hub 和所有 LAN 会话；新增 core-ts 测试确认已见 ClipPut 只回 Ack 不再应用。
- [x] 桌面 → 手机 LAN 文件直投：`Service.SendFileToLAN(ctx,path,peerID,endpoint)` 在直连 QUIC 上发 FileOffer（大清单可接 need_manifest）、等 FileAccept、按 prepared manifest 推送 BLOB_CHUNK 并等 FileDone；`DesktopApp.SendFiles` 在 hub 离线且有 LAN 候选时走 `sendFilesViaLAN`。新增 fake 直连 peer 测试覆盖 offer/accept/chunks/done 与持久化完成状态；写 `transfers` 历史并逐块更新 `bytes_done`，不写 hub outbox/deliveries；桌面 `CancelTransfer` 能取消 LAN 直投并写 cancelled 终态，新增 fake peer 取消测试。
- [x] 双向/常驻 directPeer 路由：Android/Go 的 LAN listener 与 NAS relay listener 常驻，手机 runtime 接受入站文本/文件；桌面 hub 离线的剪贴板和文件先 LAN 再 relay。`MobileRuntime.sendTextToPeer` 出站同顺序尝试并检查固定身份；`selectAddress` 记住上次成功 origin。direct（用户 overlay）地址由调用方作为 `directEndpoint` 提供；WSS/store-and-forward 为 hub 最终回退。
- [x] LAN 成功状态记忆：`ProbeLanPeer`、LAN 剪贴板直投和 LAN 文件直投成功后把 device_id→epoch_ms 写入 localstore meta (`lan.last_success`)；`GetDevices` 返回 `lan_last_success_ms`，地址变化/消失会清掉该设备的记录；新增 Go 测试。
- [x] 三态寻址收敛：`core-ts.selectAddress` 按 `lan → direct → relay`（上次成功 origin 优先）逐候选 2 s 超时；手机 runtime 将 origin 写入 AsyncStorage `necto.routes.v1`；手机不转发他人流量；relay 走 NAS 的 `RELAY_OPEN(ED)` + `RELAY_DATA` 约定。
- [x] relay 帧编解码（Go + TS）：`RELAY_OPEN {target_device, stream_id}` 与 `RELAY_OPENED {stream_id, ok, reason?}`，校验 16 字节目标、stream_id、拒绝需 reason；新增 Go 与 Vitest 测试和 `relay-open-01` / `relay-opened-01` golden vectors；NAS 侧路由/认证由下一条实现。
- [x] hub/NAS relay 路由与认证复用现有 Go `core/quic`/`core/wss`：专用 `necto/1-relay` ALPN，外层认证成员与 `RELAY` 能力位，`RELAY_DATA` 转发不透明内外层，内层 X25519 端到端握手；补 `core/quic/relay_test.go` 与 Go listener + TS client 的 `relay_go_interop.test.ts`（真实 Go NAS 上的 `Ping/Pong`）。
- [x] 桌面设备页/自动发现显示 LAN 候选并可做身份固定的握手探测（不交换内容/密钥）。
- [x] 探测失败后的 WSS/relay 回退路径与诊断日志：hub 先 QUIC（direct/mDNS）再 WSS；手机 openTransport 逐跳记录 console 诊断并保留 WSS 最后回退，peer 路由记录 `onAttemptFailed`；桌面 relay 失败逐设备 log 并在 hub 恢复后由 outbox/deliveries 重试。
- [ ] 模拟器/真机验收：桌面发现手机并直连，防火墙挡住 LAN 后走 relay；手机重启/灭屏/服务被杀后能恢复；至少一条文字与一条文件实测。
- [x] 文档：mobile.md、platform.md、testing.md 的能力现状和验收步骤更新（见本次 M5 文档同步）。

### 验收

```sh
go test ./cmd/quicbridge ./core/quic ./core/wss -count=1
go test ./core/service -count=1
pnpm test:core-ts
pnpm --filter @necto/core-ts exec vitest run test/relay_client.test.ts test/relay_go_interop.test.ts test/addressing.test.ts test/direct_device_session.test.ts
pnpm --dir apps/mobile typecheck
cd apps/mobile/android && ./gradlew assembleDebug
```

---

## M6 — Core-TS 跟随与全链路验收

- [x] ClipAck 发送/接收在 core-ts 落地并与 Go 互通（含 clipack-01 golden vector）。
- [x] lazy / 富格式（已实现的范围）在 core-ts 解码/最低限度兼容（Text/HTML/RTF/PNG inline；lazy hub FileAccept 后上传）；不支持时明确 skipped 而不是静默丢。
- [x] 更新 README、docs/core.md、docs/transfer.md、docs/security.md、docs/storage.md、docs/mobile.md、docs/testing.md 的过时“未实现”描述（2026-12-19 清理了 M4/M5 的富格式、文件列表、大 blob、relay、Linux 后端与生命周期状态）。
- [x] 全量回归（2026-12-19）：`go test ./... -count=1`、`pnpm test:core-ts`、`pnpm test:admin`、桌面 vitest/typecheck；移动端 `assembleDebug` 均已通过。
- [x] 仅剩真机/人工验收项已在本文列出：macOS/Linux/Android 富格式与实际桌面会话、Windows HDROP 真机、Android 前台服务/息屏/杀进程、T36/T37 真机 LAN/relay 等；步骤见 docs/testing.md T35–T37 与手工清单（当前环境无手机/Windows/Linux 桌面会话，仅做编译与自动化验证）。

## 每阶段完成定义

1. 代码与迁移已实现，旧库可升级，未破坏旧对端兼容。
2. 单元/集成/前端测试通过，新增关键失败路径测试。
3. 文档与 README 的现状描述同步，不把“已实现”写成“已手工验收”。
4. 提交到当前分支，`git status` 干净，提交信息说明范围与验证结果。
