# 剩余增强功能实现计划

> 本文是 2026-12 之后剩余增强项的执行清单。按依赖与风险排序；每一项在实现、测试和文档补齐后才勾选完成。
> 状态约定：`[x]` 已完成并提交，`[ ]` 待办。

## 进度总览

| 阶段 | 内容 | 状态 | 验收信号 |
|---|---|---|---|
| M1 | KeyAck 发送方跟踪/重试 | 已完成 | 每个收件人的 KeyGrant 有持久状态；断开、重启和丢回执后可重试；收到真实 KeyAck 后停止 |
| M2 | ClipAck 与 `deliveries` 投递账本 | 已完成（核心） | 事件按设备记录 queued/sent/acked/skipped/failed；收件人持久化后回 ClipAck；发送方可筛选收件人并重试 |
| M3 | `upload_policy=lazy` 与发送端上传进度 | 已完成（核心） | lazy 不发块直到对方接受；发送端逐块 `bytes_done` 可见且重启可恢复；桌面 UI / CLI 显示 |
| M4 | 富格式剪贴板 | 待办 | HTML / 图片 / RTF / 文件列表在协议、采集、应用、历史和 UI 上闭环，不能支持时明确跳过 |
| M5 | 手机 QUIC server / LAN 直连 / relay | 待办 | 手机监听并广播；桌面可解析、直连、回退 relay；真机/模拟器验收 |
| M6 | Core-TS 跟随与全链路验收 | 待办 | Android / admin web 行为和 Go 一致；全量测试、构建和文档更新 |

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
- [x] `deliveries` 查询 API：`EventDeliveries` 按事件列出收件人状态，`HistorySentTo`/`ListEventsSentTo` 按 recipient 筛选历史，`RetryDelivery` 定向重发；桌面/移动 UI 展示留待后续。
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

现状：协议 `kind` 常量已有，但采集/应用/历史/传输主要仍是纯文本；各平台后端能力不同。

### 实现清单

- [ ] 先盘点并固定范围：`html`、`image`、`rtf`、`files` 四类的 payload/元数据布局、大小上限、敏感规则与降级顺序（如 html→text）。
- [ ] `core/clipboard` 与 `core/sync`：多格式 ClipPut 构造/校验/解密，历史 content 类型，纯文本旧对端降级；必要时新增 `ClipAck(skipped)`。
- [ ] 采集端：macOS NSPasteboard（HTML/RTF/图片/文件 URL）、Windows CF_HTML/RTF/DIB/HDROP、Linux 现有后端能支持的范围；HTML 用 CF_HTML 归一化。
- [ ] 应用端：各平台写入对应格式；不支持或超过上限时跳过并带明确 reason，绝不把二进制写成文本。
- [ ] 本地历史/预览：保存 kind、content_id、大小、弱预览；图片/文件等大 payload 不塞 JSON/日志；富文本在 UI 按安全方式展示。
- [ ] 桌面 UI 的历史/发送/粘贴入口按 kind 显示；测试覆盖。
- [ ] 跨端互操作测试：Go golden vector、core-ts 编解码、真实 hub 往返（至少 HTML/图片/文件列表各一条）；敏感内容仍优先跳过。
- [ ] 文档：clipboard.md 更新能力矩阵、上限、降级与平台差异；README 移除“富格式未实现”。

### 验收

```sh
go test ./core/clipboard ./core/sync ./core/service -count=1
pnpm test:core-ts
pnpm --filter @necto/desktop-frontend test
```

---

## M5 — 手机 QUIC server / LAN 直连 / relay

现状：`cmd/quicbridge` 已有 C ABI 的 QUIC 原语；`core-ts` 已有 `QuicClient`/`DeviceSession`；Android `NsdManager` 只会发现 NAS，手机不监听/不广播自己的 QUIC server。

### 实现清单

- [ ] `quicbridge` 增加 listen/accept 的 server 原语与导出函数，写 Go loopback 流/exporter/关闭测试；保持四 ABI 16 KB 页对齐构建。
- [ ] Kotlin/JNI 适配 listen/accept/连接回调/错误语义；前台服务生命周期内监听，退后台/被系统杀时正确关闭和释放端口。
- [ ] `core-ts` 实现 `HandshakeServer`（与 Go 握手 transcript 互操作）和 `QuicServer`/DeviceSession 服务端角色，处理 `Hello/HelloAck/Auth/AuthOk`、SEALED、envelope 入站与 KeyGrant。
- [ ] Android `NsdManager` register `_necto._udp` 与 browse：广播自己的临时 UDP 端口、设备 id、fingerprint；桌面 mDNS 能发现并优先级拨号。
- [ ] 三态寻址收敛：`lan → direct → relay`，2 s 超时、记住上次成功 origin；手机不转发他人流量；relay 走 NAS 的 `RELAY_OPEN(ED)` 约定。
- [ ] hub/NAS relay 路由与认证复用现有 Go `core/quic`；补 Go↔TS 互操作 integration 测试。
- [ ] 桌面设备页/自动发现显示 LAN 直连候选；失败回退 WSS/relay；诊断日志不含正文。
- [ ] 模拟器/真机验收：桌面发现手机并直连，防火墙挡住 LAN 后走 relay；手机重启/灭屏/服务被杀后能恢复；至少一条文字与一条文件实测。
- [ ] 文档：mobile.md、platform.md、testing.md 的能力现状和验收步骤更新。

### 验收

```sh
go test ./cmd/quicbridge ./core/quic ./core/wss -count=1
pnpm test:core-ts
cd apps/mobile/android && ./gradlew assembleDebug
```

---

## M6 — Core-TS 跟随与全链路验收

- [ ] ClipAck 发送/接收在 core-ts 落地并与 Go 互通。
- [ ] lazy / 富格式（已实现的范围）在 core-ts 解码/最低限度兼容；不支持时明确 skipped 而不是静默丢。
- [ ] 更新 README、docs/core.md、docs/transfer.md、docs/security.md、docs/storage.md、docs/mobile.md、docs/testing.md 的过时“未实现”描述。
- [ ] 全量回归：`go test ./... -count=1`、`pnpm test:core-ts`、`pnpm test:admin`、桌面 vitest/typecheck；移动端 `assembleDebug`。
- [ ] 仅剩真机/人工验收项时，在本文勾选并明确写出未自动化覆盖的环境与步骤。

## 每阶段完成定义

1. 代码与迁移已实现，旧库可升级，未破坏旧对端兼容。
2. 单元/集成/前端测试通过，新增关键失败路径测试。
3. 文档与 README 的现状描述同步，不把“已实现”写成“已手工验收”。
4. 提交到当前分支，`git status` 干净，提交信息说明范围与验证结果。
