# 共享 Go 核心 · 已实现的基础层

> 状态：2026-12-18。这里是 `core/` 共享 Go 核心的**现状**，不是设计文档；规范仍以 protocol / security / transfer / storage 为准。

## 1. 已实现并测试

| 包 | 内容 |
|---|---|
| `core/codec` | necto/1 规范 CBOR 子集：整数键 `1..255`、严格升序、最短整数、禁浮点/标签/不定长；解码拒绝非规范输入；类型化字段读取（`GetUint*` 等）；深层嵌套与超量集合上限；fuzz 解码。 |
| `core/ids` | `DeviceID`、`ContentID`、`CID`（transfer.md §4.1 的带 `necto/1/cid` 前缀定义）、`ChunkID`、`BlobID`、`ManifestID`、UUIDv7（MsgId / event_id）与随机 KnotId / TransferId。 |
| `core/crypto` | BLAKE3、HKDF-Expand 子密钥（env / manifest / meta / chunk）、会话密钥（Extract+Expand）、KeyGrant wrap key、XChaCha20-Poly1305（含随机 nonce 辅助）、Ed25519、X25519、密钥指纹、SAS、Wipe。 |
| `core/frame` | 13 字节帧头编解码、类型与标志校验（`MORE` 必须 0、仅允许 `ACK_REQ`）、≤1 MiB 上限、未知类型可忽略；SEALED 帧的 `nonce‖ct‖tag` 布局与方向标签 AAD；SEALED Message 包装（Envelope/Control/KeyGrant）与 Control `{1:type,2:msg}` 编解码。 |
| `core/handshake` | `Hello` / `HelloAck` / `Auth` / `AuthOk` / `HandshakeError` 的规范 CBOR 与校验；`HandshakeMsg` 包装；transcript hash；QUIC/WSS 绑定校验；`Client` / `Server` 四消息状态机（已知 peer 的 `PeerLookup`、Auth/AuthOk 验签、WSS 临时 X25519、会话密钥与 `Result`）。v0.12 首次接入：Hello/HelloAck 可选 `id_pub`，`ErrUnknownPeer` + `AllowPairing` / `AllowUnpaired` / `ExpectedServerID` 支持未配对的 `needs_pairing` 握手。 |
| `core/envelope` | Envelope 头 {1..9} 的 AAD 编码、完整 Envelope 编解码；`Seal` / `SealCBOR` / `Open`：`k_env` AEAD + `BodyWrapper` 签名、验签与 sender 身份校验。 |
| `core/clipboard` | `ClipPut`、`ClipAck`、`ClipFetch` / `ClipFetchResult`、`PayloadRef` 的规范 CBOR、字段校验；CF_HTML 按偏移量剥离/重算；按规则的敏感判定（私钥块、token 前缀、password 字段、高熵）；内存 `LoopGuard`（self origin、msg_id/(origin,seq) 去重、recently-applied 指纹 TTL）。 |
| `core/identity` | 设备身份 `Generate` / `FromSecrets`：Ed25519 + 独立的 X25519 密钥对、DeviceId 派生、`Validate`、公钥视图、签名、X25519 shared secret、指纹、Wipe。 |
| `core/keystore` | 设备 `keys.db`（SQLite，v1）：`KeyProvider` 提供 32 字节 KEK；身份与 knot keys 均用 XChaCha20-Poly1305 加随机 nonce + 独立 AAD 加密；`LoadOrCreateIdentity` 首次生成且从不静默覆盖，`LoadIdentity` 校验 device_id 一致性，`StoreKnotKeys` / `LoadKnotKeys` / `DeleteKnotKeysBelow` 支持轮换密钥保留与清理。`KeyfileProvider` 是 Linux/NAS 的显式 0600 keyfile 边界。 |
| `core/pairing` | PairHello / PairAccept / PairConfirm 消息体与 `frame.Control` 包装；配对 transcript（`necto/1/pair`，包含双方 Ed25519 与 X25519 公钥）；6 位 SAS；`Confirm` / `VerifyConfirm`；256 位 join token 生成与哈希；`PairWrap`（`wrap_C`）：静态 X25519 包装/解包 key_material、AAD、epoch 集合与 `key_epochs` 一致性校验。QR 配对状态机：`NewInvitation`（一次性 token 哈希、默认/最长 5 分钟 TTL、当前 epoch 校验）、`Server`（token 常量时间比较、握手 peer 公钥绑定、PairAccept / PairConfirm 状态）、`Client`（验证邀请中的 T device_id、`confirm_T`、`wrap_C`、解封密钥）。 |
| `core/chunk` | 流式 FastCDC（min/avg/max 64/256/512 KiB、归一化 mask、确定性 Gear 表）、`AAD`、固定 nonce 的收敛块加密 `Seal` 与 `Open`（校验 cid/plain_len/密文长度）。 |
| `core/manifest` | Manifest 与五字段 `ChunkRef` 的规范 CBOR、名称安全校验（路径分隔符、NUL、Windows 保留名）、offset/长度/总大小一致性校验、`manifest_id`。 |
| `core/transfer` | `FileOffer`、`FileAccept`、`FileDone`、`FileCancel`、`ChunkFetch` / `ChunkWant`、`ChunkFrame` 的规范 CBOR 与字段校验（文件名安全、内联 manifest 摘要/大小/压缩一致性、offset/size 一致、have ≤ 256、并发 ≤ 16）。文件 drop 的本地管线：`PrepareDrop` / `PrepareFile` 流式分块、收敛加密后写入 ChunkStore（超过 512 块先只发摘要），`ManifestOffer` 回应 `need_manifest`，`FramesFor` 按 `FileAccept.Have` 只取缺口；`Receiver` 校验 manifest 与每个块的 ChunkID/cid/AEAD，`Finalize` 重组、校验总长/BLAKE3、产出 `FileDone`，并以 `name (n).ext` 永不覆盖已有文件；`CancelReasonFor` 把校验失败映射为 `checksum_mismatch`。 |
| `core/cas` | 设备/NAS 共用的加密块内容寻址存储：`chunks/<2 hex>/<2 hex>/<64 hex>` 分片、按 `ChunkID = BLAKE3(ciphertext)` 校验、0600 临时文件 + fsync + 原子 rename、重复写幂等、读取时复验地址、删除幂等。由 `transfer.ChunkStore` 直接使用。 |
| `core/keygrant` | KeyGrant 规范 CBOR；`key_material` 数组；AAD；用临时 X25519 + 收件人 X25519 公钥封装密钥的 `Seal` 与 `Open`；epoch 集合和 `key_epochs` 一致性校验；`Grant.ID()` / `Ack()` / `KeyAck` 编解码；`NewKnotKey` 与 `SealForRecipients` 轮换辅助。 |
| `core/rotation` | P1 `KeyRotate` / `Revoke` Control 字段、reason 枚举与规范 CBOR（epoch 必须为 previous+1）；`PlanRotation` 生成新 epoch key、按剩余成员生成 KeyGrant、撤销目标校验；`EpochState` 受理 KeyGrant/安装发起者计划、维护 `current` / `min_accepted_epoch`（epoch < current-1 拒绝）、同 epoch key 冲突拒绝。 |
| `core/notify` | P1 通知镜像的 `NotifyPut` / `NotifyReply` 规范 CBOR 与 UTF-8/长度校验；由 Envelope 加密承载（`docs/protocol.md` §7.12）。 |
| `core/session` | 按客户端/服务端角色持有 c2s/s2c 与方向标签；`Seal` / `Open` 把 `frame.Message` 封成一个 SEALED 帧；`SealControl` / `OpenControl`；`CheckPairingPolicy` 在 `needs_pairing` 会话只放行 Pair*/DevList Control；Close 清空密钥。 |
| `core/sync` | 剪贴板发送/接收管道：`PreviewText`、`NewTextClipPut`（inline 文本 ClipPut，content_id 基于原文）、`SealClipPut`（校验 header body_type 与 sender==origin）与 `OpenClipPut`（解信封、解 ClipPut、校验 origin==envelope.sender）；`DurableGuard` 把内存 `LoopGuard` 与 localstore 持久化表组合起来。 |
| `core/localstore` | 迁移 v0002：`applied_fingerprints` / `seen_messages` 的 upsert、未过期查询与按时间清理（已由 `sync.DurableGuard` 使用）。迁移 v0003：`peers` 本地成员表与 `UpsertPeer` / `GetPeer` / `ListPeers` / `RevokePeer`（公钥/knot 冲突与已撤销成员不可被静默复活）。迁移 v0004：`InsertText` 改用 necto/1 BLAKE3 `content_id`，同事务把旧 SHA-256 内容地址迁移并清掉依赖旧地址的指纹；`InsertRemoteText` 存储远端文本事件（校验 ContentId、`(origin,seq)` / event_id 幂等、不推进本地 seq）。迁移 v0005：`outbox` 持久化队列与 `EnqueueOutbox` / `PendingOutbox` / `GetOutbox` / `AckOutbox` / `DeferOutbox`（attempts、next_try_ms、last_error）。迁移 v0006：`transfers` 保存方向/状态、FileOffer/manifest、blob/path；`SaveTransfer` / `GetTransfer` / `ListTransfers` / `PruneTransfers` 支持重启续传。`BindDeviceID` 把本地 `device_id` 绑定为派生 DeviceId，已有不同值时拒绝覆盖。 |
| `core/store` | hub.db（v2）的管理员账号/会话与只读面板查询之外，新增成员 API（`CreateMember` / `GetMember` / `ListMembers` / `LookupActiveMemberKey` / `TouchMember` / `UpdateMemberProfile` / `ValidateDisplayName` / `RevokeMember` / `DeleteMember`）与 NAS 存储转发 API（`EnqueueEnvelope` 广播/显式收件人解析、`(sender,msg_id)` 幂等、TTL 过期、`ListQueuedEnvelopes` 按 `sent_at_ms,envelope_id` 取件、`AckDelivered` 批量确认、`ExpireEnvelopes` 把未送达收件人置过期（state=4，保留历史））。迁移 v0002 增加 `key_grants` 队列：`EnqueueKeyGrant` 按派生 grant_id 幂等、`ListPendingKeyGrants`、`AckKeyGrant`、`ExpireKeyGrants`；只存密封 KeyGrant CBOR。信封完整 CBOR 原样落库，NAS 不验签/不解密。 |
| `core/hub` | NAS 运行时引导：`Open` 通过 `keystore.LoadOrCreateIdentity` 取得持久身份，首次启动生成随机 knot_id 并初始化 `epoch.current` / `epoch.min_accepted`；已有成员时采纳并校验成员所属 knot；`PeerLookup` 把活跃成员映射为 Ed25519 公钥，未知 → `handshake.ErrUnknownPeer`，已撤销 → `hub.ErrPeerRevoked`；`Identity` / `KnotID` / `Epoch` 供后续握手与传输使用；`AdvanceEpoch(previous,next)` 在单步/幂等规则下持久化并更新当前 epoch。NAS 不获取/保存 `knot_key`。 |
| `core/wss` | `necto/1` WebSocket 服务端 handler 与设备侧 `Dial` 客户端：只接受 `Sec-WebSocket-Protocol: necto.v1`（兼容旧 `necto/1`）与“一条二进制 WS 消息 = 一个完整帧”（≤ 1 MiB），同源/精确 `allowed_origins` 校验；四消息握手（BindingWSS、ephemeral X25519、5 s 超时、HandshakeError 映射，含 ErrRevoked / ErrNotPaired / ErrBadSig / ERR_BAD_HS；客户端支持 PeerLookup / AllowUnpaired / ExpectedServerID）；SEALED 策略与信封校验、持久入队、`EnvelopeAck`、在线收件人即时推送、断线/重连取件、`DeliveredAck` 批量确认后继续推下一批、PING/PONG、客户端 `SendEnvelope` / `SendControl` / `SendDeliveredAck` / `ReadMessage` / 关闭清理。PairHello/PairConfirm→在线可信成员、PairAccept→未配对会话的中继；`MemberAdmit` 核定 DeviceId 后写成员表并广播 DevList；`MemberProfile` 只更新握手身份自己的名称/平台/能力位。在线表按已认证连接计数（WSS/QUIC 共享），连接上下线与资料更新都会合并广播 DevList（默认 5 s 内最多一次），`OnlineDeviceIDs()` 供管理 API 使用同一事实源。连接时先推 DevList（含 id_pub/x_pub 可选字段）→未 ack 的 KeyGrant→信封；`SEALED kind=KeyGrant` 校验 knot/活动收件人后写入 `key_grants` 队列并在线推送，`KeyAck` 标记 acked。接收 `KeyRotate`/`Revoke`：校验单步 epoch 后 `AdvanceEpoch`、更新成员表/驱逐被撤销设备的在线连接并广播 DevList；`BLOB_CHUNK` 经会话层解密后写入 `Chunks` CAS；`ChunkFetch` 按请求从 CAS 读密文并以 BLOB_CHUNK 帧回给请求者（只搬字节，不解内容）。 |
| `core/quic` | QUIC 绑定（quic-go，ALPN `necto/1`，自签 TLS 1.3、应用层 Ed25519 认证 + `necto/1/bind` TLS exporter）。服务端复用 `wss.Server` 的会话/队列/配对/KeyGrant 逻辑（`WSS↔QUIC` 的在线状态共享）；客户端 API 与 WSS 对齐，`Dial` 先 QUIC，失败回退 WSS。当前每条 QUIC 连接只用 1 条双向流承载全部帧（4 字节长度前缀），BLOB_CHUNK 也在控制流；多块流并行是后续优化。 |
| `core/discovery` | `_necto._udp` mDNS（zeroconf）：NAS 广播 TXT `id/v/fp`，桌面按 hub DeviceId 解析并可把 `quic://addr` 补进旧 binding。发现元数据只作提示，QUIC 握手仍会 pin 期望的 NAS 身份。 |
| `core/service` | 设备侧同步引擎：`New` 校验并绑定派生 device_id，`KeyRing` 取 knot_key；`Run(ctx)` 通过 `dialHub` 优先 QUIC（2 s 尝试）失败回退 WSS、退避重连、连接后 flush outbox，并在连接后从 `transfers` 恢复文件状态；连接的 `Options.DeviceName` / `Platform` / `Capabilities` 以 `MemberProfile` 自报给 NAS，`SetDeviceName` 支持改名后即时重报。`PublishText` / `PublishCaptured` 写本地事件和完整信封 outbox，并给本地已知 active peers 写 `deliveries` 投递账本；EnvelopeAck 清 outbox 并把 delivery 标 sent，EnvelopeReject 标失败；收端按 peer 公钥与 epoch key 验 Envelope/ClipPut、DurableGuard 去重、`InsertRemoteText` 持久化、可注入 `ApplyText` 落剪贴板与 `OnEvent`，并回 `DeliveredAck`，再按应用结果（applied/skipped/failed）用 `SealClipAck` 发仅发回 origin 的 ClipAck 信封；发送端消费 ClipAck 更新每收件人终态，未终态行按退避重发原信封（30 s 起、指数增长、7 天窗口），`RetryDelivery` 可手工重置一个收件人，`EventDeliveries` / `HistorySentTo` 提供状态与按收件人筛选接口。`handleDevList` 用 hub 的成员快照 upsert 新 peer、撤销已不在列表的旧 peer并维护内存在线状态。配对：`CreateInvitation` 生成一次性 QR URI（含可选 QUIC 端口 `q`），`PendingPairingSAS` 供 SAS 比对，`handlePairHello` / `handlePairConfirm` 经 hub 中继处理并 `MemberAdmit`；`Join` 是候选侧流程（AllowUnpaired **WSS 握手**、PairHello→Accept→Confirm、`ConfirmSAS` 回调、写 keys.db / HubBinding / inviter peer；后续同步升级到 QUIC）。不可用信封统一丢弃并确认以避免毒消息卡队列；sensitive clip 暂不落库/不应用，但会回 ClipAck(skipped)；收到 KeyGrant 后 `keygrant.Open`、写 keys.db + 更新内存 KeyRing、推进当前 epoch 并回 KeyAck；`Rotate` 用 `rotation.PlanRotation` 生成 epoch+1 的 KeyGrant/KeyRotate/Revoke，安装新 key、发给所有剩余成员、公告 hub，并在 Revoke 时撤销本地 peer。文件：`SendFile` 用 `transfer.PrepareFile`/CAS 做 eager 上传（BLOB_CHUNK），持久 `transfers` 行，发 FileOffer；收端按 sender/epoch 验 Envelope，FileAccept→ChunkFetch 缺失块，ChunkFrame 校验后 Finalize，回 FileDone 或 FileCancel；空文件/已缓存块在 accept 后立即 finalize。 |
| `core/protocol` | 消息类型号、错误码、能力位、平台号、剪贴板 kind、256 KiB inline 阈值等常量。 |
| `tests/vectors` | 内容 ID、SAS、握手 transcript/会话密钥、首次接入握手（`id_pub`）、SEALED 帧、ClipPut、Envelope、pairing transcript、配对 QR URI、64 KiB chunk、KeyRotate/Revoke 的 JSON/文本/二进制 golden vectors 及回放测试。 |

设计要点：

- 规范 CBOR 的编码入口只有 `codec.Encode`（另有 `MustEncode` 供静态测试数据使用），解码入口是 `codec.Decode`；解码结果只使用 `uint64 / int64 / bool / nil / string / []byte / []any / map[uint8]any`。
- 所有握手 transcript 哈希、签名输入都必须使用**实际收到的规范 body 字节**（`handshake.Message.BodyBytes()`），不要重新编码后替换。
- `frame.SealPayload` / `OpenPayload` 实现的是会话层（SEALED）加密；握手帧、PING/PONG 等明文帧不经它加密。
- Envelope 签名覆盖 `necto/1/env ‖ AAD_bytes ‖ nonce ‖ canonical_cbor(msg)`（protocol.md §5.1 v0.5 修正后的公式），不含 `sig` 自身，也不含密文。
- `clipboard.Normalize` 不 trim / 不改换行；只有 HTML 的 CF_HTML 容器会被剥成 fragment。`LoopGuard` 是内存快路径；`sync.DurableGuard` 额外查询/写入 `localstore` 的 `seen_messages` / `applied_fingerprints` 表。
- `chunk.Seal` 是唯一允许全零 24 字节 nonce 的地方（密钥由明文 cid 派生）；chunk AAD 为 `transfer_id ‖ index(LE8) ‖ offset(LE8) ‖ chunk_len(LE4)`。FastCDC 固定参数见 transfer.md §2.1。
- Manifest 的 `ChunkRef` 采用五字段（offset / len / chunk_id / plain_len / cid），与 transfer.md §4.1 一致；protocol.md §7.4 已对齐到 v0.6。
- `ChunkRef.Len` 是压缩后、AEAD 前的明文长度（P0 `compress=0` 时等于 `PlainLen`），而 `ChunkFrame.ChunkLen` 是含 16 字节 tag 的密文长度；`transfer` 的收发两端都显式检查 `chunk_len == len + 16`。`FileOffer.chunks` 只在 ≤512 块时内联，清单超过 512 KiB 直接拒绝而不能伪装成可发送 offer；收到无清单 offer 时接收方的 `FileAccept.need_manifest=true`，发送方用 `ManifestOffer` 发送清单。
- 文件 drop 的“状态”目前由调用方持有：发送方的 `PreparedDrop` + `cas.Store`，接收方的 `Receiver` + 同一 `cas.Store`。重建 `Receiver` 后再次 `HandleOffer` 会从 `ChunkStore` 计算 `Have`，所以断线续传可用；尚无 `localstore.transfers` 行、入站 .part 文件或 NAS 队列的持久化/GC 接线。
- `frame.Message` 的最大 payload 为保守上限（帧 1 MiB − nonce 24 − tag 16 − 16 字节 CBOR 包装开销），消息一旦通过校验就能被 `SealPayload` 装入单帧。
- `Hello.id_pub` / `HelloAck.id_pub` 是 v0.12 新增的**可选键**：不需要时省略（不是编码成 null），因此已知成员的旧 Hello/HelloAck 向量字节不变；未配对首次接入必带。S 一旦在成员表查到已信任公钥，Hello 里自带的 `id_pub` 必须与它相等。
- `pairing` 的 QR 状态机只接受握手已认证的 peer 公钥（`ServerConfig.PeerEd25519Public`）；邀请一旦被合法 PairHello 消费就作废（即使后续 confirm 失败）。`Pair*` 走 `SEALED kind=2` 的 Control，`session.CheckPairingPolicy` 是调用方必须执行的收发策略检查。
- `keystore` 的 KEK 不在 keys.db 中：由 `KeyProvider` 从 OS keystore / 显式 keyfile 提供。明文私钥与 knot keys 只在内存中短暂存在；KEK 不匹配、密文/AAD 篡改都返回错误，不回退明文。`KeyfileProvider` 拒绝 group/other 可读的 keyfile，首次创建先写 0600 临时文件并 fsync，再用独占硬链接发布（不覆盖已有 keyfile）。
- `pairing.URI` / `ParseURI` 定稿 `necto://pair` 的 QR 编码：ID 用无 padding 小写 base32，token 用无 padding base64url，`w` 省略按 8080，`fp` 8 字节 hex；必需字段缺失、已知字段重复、编码非规范都拒绝，未知字段忽略。`Invitation.URI` 会校验 raw token 的哈希且拒绝已消费的邀请。
- `localstore.BindDeviceID` 必须在 `EnsureDeviceID` 的随机本地回退之前调用；已经存在随机 `device_id` 的旧库不会被悄悄改成派生身份，需显式迁移/重建。`UpsertPeer` 只能改显示字段与扩展能力，`RevokePeer` 是唯一的撤销入口。

## 2. P0 后仍未实现（下一步）

- `core/clipboard` 的 P1/P2 消息体（ClipPin / ClipDelete 等）、富剪贴板（HTML/图片/RTF/文件列表）与 CF_HTML 旧 charset 转码；应用层 `ClipAck` 已由 Go service（以及 `core-ts` 的 `DeviceSession`）收发，`deliveries` 每事件/每收件人账本已建；桌面/移动 UI 尚未展示逐收件人状态或按收件人筛选，admin web 的 `MemberSession` 仍不消费 ClipAck（它只发送）。
- OS keystore 适配器（macOS Keychain、Windows DPAPI、Android Keystore）；桌面/守护进程当前仍使用 `KeyfileProvider`。旧库未配对、无 pending outbox 的随机 `device_id` 会在首次启动时安全迁移为派生 ID（并改写本机事件 origin）；已配对库仍拒绝改 ID。
- 移动端 `apps/mobile` 的 React Native 0.77 应用已接入业务（Keystore 身份、配对、QUIC/WSS 同步、文本/文件发送、分享/磁贴/前台服务/通知镜像）；仍缺相机扫码、NsdManager 直连/relay、Headless JS、手机接收文件与真机验收。`cmd/quicbridge` 的 Go `c-shared` 桥、Kotlin/JNI 适配、`core-ts` 的 `QuicClient` / `DeviceSession` 已接；`core-ts` 同时仍是 admin 浏览器发送端。
- 发送方 KeyAck 跟踪/重试已接线：`Service.Rotate` 先把每份 KeyGrant seal body 写入 `key_grants_out`，再发送；连接建立和周期 ticker 重发 pending 行（30 天后置 expired）。hub 在收件人 KeyAck 验证通过后写 `key_ack_receipts` 并把同一 KeyAck body 持久回执给发起方，发起方只按 grant_id+epoch 更新本机账本；离线发起方重连补发回执，重发已 ack 的 KeyGrant 会重新武装回执。`Service.KeyGrantDeliveries` / `KeyGrantDeliverySummary` 提供只读状态。离线成员连上时即使尚缺 hub 当前 epoch key 也会继续读取队列里的 KeyGrant，安装后切换 epoch。手动 `necto key rotate` / `necto revoke` 与桌面设备页的轮换/移除入口（`RotateKey` / `RevokeDevice`）已实现，Revoke 会清理被移除成员的队列。旧 epoch key 的 30 天自动清理已接线：`core/service.pruneExpiredEpochKeys` 在连接、收到 KeyGrant 与本地 Rotate 后按 `stored_at_ms` 调用 `keystore.DeleteKnotKeysExpired`，只删除 `< current-1` 且超过保留期的密钥，并同步从内存 KeyRing 移除。自动轮换已接线：`Service.tryScheduledRotation` 在 DevList/每小时检查，按 `security.rotate_interval_days` 与当前 epoch key 的 `stored_at_ms` 判断；只在 Windows/macOS/Linux Go 成员中选 device_id 最小者当 leader（Android/web 不参与），以 `ReasonScheduled` 调 `Rotate`。
- 文件传输剩余：每个文件的收件人筛选/`sent_to` 账本、eager 上传失败后的撤回与重试、NAS 的完整引用计数/配额强校验；当前按 `file_ttl_hours` 对 CAS 做最后访问时间清扫。已接线：`file.upload_policy`（eager/lazy）经桌面与 CLI `Options.UploadPolicy` 传入；eager 在 FileOffer 前上传，lazy 在收件人 FileAccept 后按需上传；接收端周期 ChunkFetch 拉缺口。发送端每上传一块写 `transfers.bytes_done` 并触发 `OnTransferChanged`，`transfers.accepted_at_ms`/`upload_policy` 支持 lazy 在重连或进程重启后从已持久的前缀继续上传；桌面发送历史显示进度，`necto send --wait` 打印字节变化。接收端逐块进度、双向 `CancelTransfer`（发送 `FileCancel`）与 `send --to` 已接线。
- `core/ipc` 与 `necto status/doctor/clip/history` 等设备命令、桌面通知/托盘气泡、移动/富格式平台集成。

## 3. 验证

```sh
go test ./...
go vet ./core/... ./tests/vectors
go test ./core/codec -run '^$' -fuzz=FuzzDecodeNoPanic -fuzztime=5s
go test ./core/frame -run '^$' -fuzz=FuzzDecodeFrameNoPanic -fuzztime=5s
go test ./core/pairing -run '^$' -fuzz=FuzzPairingWireDecodersNoPanic -fuzztime=3s
go test ./core/rotation -run '^$' -fuzz=FuzzRotationDecodersNoPanic -fuzztime=3s
```
