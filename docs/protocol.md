# 线协议规范 — necto/1

> 状态：**可实现**（P0 字段已定，标注 `P1`/`P2` 的条目仅为占位）。
> 配套：[design.md](../design.md) §10、[decisions.md](./decisions.md)、[security.md](./security.md)。
> 本文的字段表是**唯一权威**；与 design.md 冲突时以本文为准（design.md 保留概念视图）。

---

## 1. 约定

### 1.1 记法

| 记法 | 含义 |
|---|---|
| `u8/u16/u32/u64` | 无符号整数，**大端**（网络序） |
| `i64` | 有符号整数，大端 |
| `bstr` | 定长字节串，无长度前缀（长度由字段值给出） |
| `bytes` | 变长字节串 |
| `opt<T>` | 可空；CBOR 的 `null` 表示无 |
| `DeviceId` | `bstr(16)` = `BLAKE3("necto/1/device" ‖ ed25519_pub(32))[0..16]` |
| `KnotId` | `bstr(16)`，knot 创建时随机生成，永不变 |
| `ContentId` | `bstr(32)` 内容地址，见 §7.1 |
| `ChunkId` | `bstr(32)` = `BLAKE3(ciphertext_chunk)` |
| `BlobId` | `bstr(32)` = 完整明文的 `BLAKE3`（`FileDone` 校验用） |
| `MsgId` | `bstr(16)` UUIDv7（前 48 位是毫秒时间戳） |

### 1.2 序列化（ADR-0005）

所有 CBOR 结构是一个**整数键 map**，按 ADR-0005 的规范编码：

- 键是 `u8`（`0x01` 起，`0x00` 保留）；
- 键严格升序；整数最短形式；**禁止浮点**；
- 时间一律 `i64` Unix 毫秒（UTC）；"过去多久"这类用 `u64` 毫秒；
- **未知键跳过**；已定义键类型不符 → 整帧拒绝（`ERR_BAD_FRAME`）；
- 未定义的枚举值 → 按 `Unknown` 处理，不得崩溃。

实现：Go 的 `github.com/fxamacker/cbor/v2` + `necto-core/codec` 自己的规范编码器（写自己的 encoder，只有 3 个入口）。

### 1.3 字符串

`path` 用 UTF-8 字节串，**不做 NFC 归一化**（跨平台文件名保真优先，见 [transfer.md](./transfer.md) §5.2）；`name` 为单段文件名（不含分隔符，含扩展名）。

---

## 2. 传输绑定

- **QUIC 绑定（桌面 / NAS / CLI / 移动端）**：QUIC（`quic-go`，Go），**ALPN = `necto/1`**，TLS 1.3。移动端经 `quicbridge`（c-shared + JNI 封 `quic-go`，ADR-0020）使用**同一套**绑定——`binding_method=0x01` + TLS exporter，与桌面没有区别。
- **不信任 TLS 证书**：QUIC 的证书是每次启动生成的自签证书。真正的对端认证在应用层握手（§4）里用长期 Ed25519 密钥完成，并用 TLS exporter 做**通道绑定**（防止中间人把两条 TLS 连接接起来）。（**WSS 绑定不同**：TLS 走系统 CA 校验，没有 exporter，见 §2.5。）
- QUIC 连接上每条连接 1 条控制流（QUIC 双向流 0），块数据走另行打开的流（§2.3）。**WSS 绑定没有流，见 §2.5。**

### 2.1 地址来源（ADR-0001）

`Endpoint` 由三部分组成，`origin` 字段标识：

```
Endpoint { origin: lan | direct | relay, addrs: [SocketAddr], device_hint: DeviceId | null }
```

| origin | 怎么得到 | 谁监听 |
|---|---|---|
| `lan` | mDNS TXT：`id=<DeviceId hex>`、`v=1`、`fp=<指纹前 8 字节 hex>`、`addr4=` | 桌面/NAS 的 `nectod`，或移动端的 QUIC server（`quicbridge`，前台服务期间），临时端口 |
| `direct` | NAS rendezvous 返回的设备候选地址（用户 overlay：Tailscale / Headscale / WireGuard） | 设备自身 |
| `relay` | NAS 的 `RELAY` 端点（同一 QUIC 端口） | NAS |

- 客户端按 `lan → direct → relay` 顺序尝试，每个 2 s 超时，失败进下一个；成功后记住该设备的"上次成功 origin"。
- **移动端（ADR-0020）走同一顺序**：mDNS 用 Android `NsdManager`（register + browse `_necto._udp`）——需要 `CHANGE_WIFI_MULTICAST_STATE`，部分机型还要 `WifiManager.MulticastLock`；`direct` / `relay` 的地址来自 NAS。移动端也 advertise 自己的 UDP 端口，桌面可以直连到它。
- 设备可同时上报多个地址；**不要**把没验证过的地址当作身份依据（身份看握手签名）。
- mDNS 广播不暴露公钥指纹以外的内容；TXT 里的 `fp` 仅用于快速筛掉无关设备。

### 2.2 中继（relay）语义

中继是**盲转发**：客户端连到 NAS，发 `RELAY_OPEN { target: DeviceId, stream_id }`，NAS 把两个客户端的中继流对接。

- 中继使用专用 QUIC ALPN `necto/1-relay`。每条中继连接先按正常四消息握手认证到 NAS（`binding_method=0x01` + 该连接的 TLS exporter），必须是在线 active 成员并置位 `RELAY`；这条连接不进入普通在线表，也不推送队列。
- **注册**：目标设备发 `RELAY_OPEN { target_device = 自己, stream_id = 0 }`，NAS 回 `RELAY_OPENED { stream_id=0, ok=true }`，该连接成为 listener。一个 listener 只接一个 circuit；接受后需要重新注册。
- **发起**：发起方用随机非零 `stream_id` 发 `RELAY_OPEN { target_device = 目标, stream_id }`。NAS 把同样 stream_id 的 `RELAY_OPEN` 发给一个 listener（此时 `target_device` 是发起方）；listener 回 `RELAY_OPENED`，NAS 再把它转给发起方。任一侧缺失/拒绝时结果是 `RELAY_OPENED{ok=false, reason}`（旧对端忽略未知帧）。
- **数据**：握手成功后，双方在各自已认证的 QUIC 连接上发送 `RELAY_DATA`（`0x000A`），payload 是**一条完整的 necto 帧**（13 字节头 + payload 原样）。NAS 只按 circuit 对拷这些不透明外层帧。
- **端到端认证**：`RELAY_DATA` 内再跑一遍 necto 四消息握手。由于两设备没有共享的 TLS exporter，这一层复用 `binding_method=0x02` 的 ephemeral X25519 transcript（填 32 字节零 binding_data）；`Hello/Auth` 用双方长期身份签名并固定 `expectedServerId/peerLookup`。之后的内层 `SEALED` 帧只由两端会话密钥保护，NAS 无法解密；它仍可见外层连接身份和流量元数据。
- 普通 NAS 会话的 `RELAY_*` 帧在 WSS 上无效（§2.5）；中继连接专用 ALPN 只走 QUIC。NAS 不主动拨入设备，手机也只做 relay 客户端/listener 的**被叫侧**，不转发第三方流量。
- 直连（`lan`/`direct`）时两端直接会话握手，NAS 不在链路里——这是隐私上更优的路径，也是 NAS 离线仍能在 LAN 内工作的前提。

### 2.3 流与并发（ADR-0012）

| 流 | 标识 | 内容 | 备注 |
|---|---|---|---|
| 控制流 | QUIC 双向流 0 | 所有 `SEALED` 帧、握手帧 | 永远开着 |
| 块流 | QUIC 双向流 `i≥1` | `BLOB_CHUNK` 帧 | 按需开，用完关 |
| 事件流 | 复用控制流 | 无 | 不单独开 |

**调度**：同一连接上，控制帧的发送优先级高于块帧；块流并发 ≤16，单连接在途块 ≤64（ADR-0012）。实现上写一个加权公平队列（控制流权重 8，块流权重 1）。

### 2.4 连接生命周期

```
disconnected ──dial()──▶ connecting ──handshake──────────────────▶ ready
     ▲                        │ timeout / refused                   │
     │                        ▼                                     │ idle 60s
     └──────────────────── failed ◀──── error / close ─────────────┘
                                                             ▲
                              reconnect(退避 1→2→4→8→…→60s, ±20% 抖动)
```

- 空闲 60 s 无任何帧（含心跳）→ 关闭；有心跳（默认 20 s）→ 保持。
- 断线期间队列不丢（本地 spool + NAS 队列双重保证）。
- 重连握手成功后**不重传已确认的消息**。
- 连接上限：单设备对单节点 1 条；NAS 侧每设备 4 条（多进程/relay 用），超出拒绝并 `ERR_TOO_MANY_CONNS`。

### 2.5 WSS 绑定：移动端回退 / admin web 发送（ADR-0019、ADR-0021）

移动端的主传输是 **QUIC**（§2 / ADR-0020）。UDP 被封或只能走反代时，移动端回退到 NAS 的 Web 端口上的 **WebSocket over TLS**；**admin web 的发送（ADR-0021）也用它**——浏览器只有 WebSocket，所以 WSS 对 admin web 是**主通道**。两者都通过 WebSocket 连它（拿不到 TLS exporter，所以用 eph X25519）：

| 项 | 值 |
|---|---|
| 端点 | `wss://<nas-host>:<web-port>/ws/v1`（与 NAS 管理页同一监听端口，`web.bind`） |
| 子协议 | `Sec-WebSocket-Protocol: necto.v1`（浏览器可发送的 token；Go hub 过渡期也接受旧 `necto/1`） |
| 载帧方式 | **一条二进制 WebSocket 消息 = 一个完整的 necto 帧**（§3.1 的 13 字节头 + payload，逐字节相同）；**不用**文本消息 |
| 顺序 | WebSocket 保证消息有序；握手帧 / `SEALED` / `BLOB_CHUNK` / `PING` 都在同一条连接上串行 |
| 分片 | 不把一帧拆成多条 WS 消息；单条消息 ≤ 1 MiB（同帧上限） |
| 并发 | 没有 QUIC 流的概念：块帧直接作为 WS 消息发送，可流水线（发送但未确认 ≤ 64）；归属仍看 `transfer_id` |
| 谁可发起 | 移动端（回退时）或 admin web（解锁成 web 成员后，ADR-0021）作为客户端连 NAS；**NAS 不主动拨入**；WSS 上没有 `RELAY_OPEN(ED)`（NAS 就是服务端） |
| 发现 | WSS 只用 NAS 地址（来自配对二维码的 `h=` / `w=` 或配置）；`lan` / `direct` 寻址是 QUIC 的（§2.1） |

- **握手**：同一套 4 条 `HANDSHAKE` 帧（§4），但绑定方式是 `0x02`（WSS），**必须带 `eph_pub`**（§4.2），会话密钥 ikm 来自 X25519（§4.3）。
- **哪些消息**：`SEALED`（Envelope / Control / KeyGrant）、`BLOB_CHUNK`、`PING/PONG`、`CLOSE`、`ERROR` 都是普通帧，原样放进 WS 二进制消息。
- **心跳**：用 `PING`/`PONG` 帧（§3.2 / §7.8）；不依赖 RN 无法控制的 WS ping 帧。20 s 间隔，60 s 无 pong 判死。
- **重连**：同 §2.4；`core-ts` 重新握手。
- **NAS 侧**：该 WebSocket 端点由 Go 的 Web 服务提供（`net/http` + Go WebSocket 库，如 `github.com/coder/websocket`），与 `nectod` 同一进程、同一 TLS 监听。`web.bind` 默认只监听 127.0.0.1 → 移动端用要显式对外或经反向代理（反代需转 `/ws/v1` 的 Upgrade）。
- **安全降级（必须知道）**：WSS 绑定没有 TLS exporter——transcript 用 `binding_method=0x02` 区分，`binding_data` 为 32 字节全零；**会话密钥的保密性来自 ephemeral X25519 的 DH**（不是 TLS exporter）。主动中间人仍可拼接两条 TLS 连接充当 relay，但**内容层 Envelope 仍是 E2E**（它解不开）。威胁模型见 [security.md](./security.md) §8。
- **不能做的事（限于 WSS 这条连接）**：不做 relay（没有 `RELAY_OPEN`）、不接受服务端主动拨入、不用 mDNS（mDNS/直连走 QUIC 那条路）、不承载 QUIC 专属的 0-RTT / 连接迁移。
- **什么时候用它**：移动端在 UDP 被封锁、只能用反向代理转发 HTTP 的场合；**admin web 始终用它**（浏览器没有 QUIC）。NAT 直通 / LAN 直连一律走 QUIC。

> 实现现状：Go 侧 QUIC（`core/quic`）与 `/ws/v1`（`core/wss`）共用同一 session/队列/配对逻辑；桌面 `core/service` 已可 QUIC 优先、WSS 回退，支持 QR/SAS 配对、文本与文件 drop、`ChunkFetch`、KeyGrant/KeyAck（含发送方持久跟踪与重试）与手动轮换/撤销；Go 同步引擎已收发 ClipAck 并维护每设备 deliveries 账本。`core-ts` 已接 admin 浏览器 SAS 配对、ClipPut 签名发送、文件分块上传与 `ChunkFetch` 请求路径，`DeviceSession` 也已在文本应用后发 ClipAck；admin web 的 `MemberSession` 仍不消费 ClipAck，每设备投递明细的 UI 尚未接线。NAS 中继路由与认证（`necto/1-relay` / `RELAY_OPEN(ED)` / `RELAY_DATA`）已在 Go（`core/wss`、`core/quic`）与 `core-ts` 落地，含 Go listener + TS client 的互操作测试；手机和桌面都以 2 s 为单候选超时按 `lan → direct → relay` 选择，WSS 是 hub 的最终回退。

---

## 3. 帧

### 3.1 帧头（13 字节，固定）

```
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
├───────────────────┬───────────────┬───────────────────────────────┤
│ magic "NCTO" (4)  │ version (1)   │ frame_type (2, 大端)          │
├───────────────────┼───────────────┴───────────────────────────────┤
│ flags (2)         │ payload_len (4, 大端)                          │
├───────────────────┴───────────────────────────────────────────────┤
│ payload (payload_len 字节)                                        │
└───────────────────────────────────────────────────────────────────┘
```

| 字段 | 值 | 说明 |
|---|---|---|
| `magic` | `4E 43 54 4F` | `NCTO` |
| `version` | `1` | 主版本；不等即 `ERR_BAD_VERSION` 并关连接 |
| `frame_type` | `u16` | 见 §3.2 |
| `flags` | `u16` | bit0 `MORE`（分片续帧）暂时保留必须 0；bit1 `ACK_REQ`；其余必须 0，否则拒帧 |
| `payload_len` | `u32` | **含** AEAD 的 nonce 和 tag；≤ 1 MiB（`1 048 576`） |

**为什么把语义类型藏进密文**：`frame_type` 只分得清"握手 / 信封 / 块 / 心跳 / 错误"，中继看流量只知道这是在传一个信封，分不清是剪贴板还是文件清单。design.md §10.1 说的"明文字段仅 type"指的就是这个粗粒度 `frame_type`；`ClipPut` / `FileOffer` 这些在信封里（§5）。

### 3.2 frame_type 总表

| 值 | 名称 | payload | 加密 | 说明 |
|---|---|---|---|---|
| `0x0001` | `HANDSHAKE` | §4.2 三种握手消息（CBOR） | 否 | 仅连接建立阶段 |
| `0x0002` | `SEALED` | `nonce(24) ‖ ct ‖ tag(16)` | 会话层 | 密文里是 `Message`（§5.2） |
| `0x0003` | `BLOB_CHUNK` | `nonce(24) ‖ ct ‖ tag(16)` | 会话层 | 密文里是 `ChunkFrame`（§5.3） |
| `0x0004` | `RELAY_OPEN` | CBOR `{1:target_device, 2:stream_id}` | 会话层（与 NAS） | 仅 relay 用 |
| `0x0005` | `RELAY_OPENED` | CBOR `{1:stream_id, 2:ok, 3:reason?}` | 会话层 | 仅 relay 用 |
| `0x0006` | `PING` | `nonce(8)`（明文） | 否 | 用于测 RTT / 保活，不携带语义 |
| `0x0007` | `PONG` | 同 PING 的 8 字节 | 否 | 回显 |
| `0x0008` | `CLOSE` | CBOR `{1:code u16, 2:reason tstr}` | 否（仅关闭阶段） | 优雅关闭 |
| `0x0009` | `ERROR` | 同 §10 | 否 | 握手期错误（会话期错误在 SEALED 里） |
| `0x000A` | `RELAY_DATA` | 一条完整的 necto 帧（原样，不再套 CBOR） | 否（外层 QUIC 已保护；内层帧自带端到端 SEALED） | 仅 `necto/1-relay` 中继连接使用 |

> 普通连接实现 `HANDSHAKE` / `SEALED` / `BLOB_CHUNK` / `PING` / `PONG` / `CLOSE` / `ERROR`；中继连接额外使用 `RELAY_OPEN` / `RELAY_OPENED` / `RELAY_DATA`。

### 3.3 加密帧的字节布局

```
payload = nonce (24 B) ‖ ciphertext (len - 24 - 16 B) ‖ tag (16 B)
```

- AEAD = **XChaCha20-Poly1305**（Go `golang.org/x/crypto/chacha20poly1305.NewXChaCha20Poly1305`），24 字节 nonce（ADR-0007）。
- **AAD = 帧头 13 字节 ‖ 方向标签（1 字节：`0x00` c→s，`0x01` s→c）**。方向标签防止把客户端发的帧原样弹回去（反射攻击）。
- 会话密钥按方向分离（`k_c2s` / `k_s2c`，§4.4），nonce 用 24 字节随机（XChaCha 的 192 位随机 nonce 碰撞概率可忽略），**不需要计数器**。
- 同一连接内发送方不得复用 nonce；随机生成即可满足。
- 解密失败一律 `ERR_DECRYPT` + 关闭连接，**不**尝试重同步。

### 3.4 分片

P0 **不分片**：超过 1 MiB 的对象必须走 blob 通道（§5.3）。`MORE` 位保留，未来若要做增量清单分片再加。

---

## 4. 握手

角色：`C` = 客户端设备（含 NAS 客户端），`S` = 服务端（NAS，或直连时的对端设备）。

### 4.1 时序

```
C                                        S
│ ── HANDSHAKE(Hello) ─────────────────▶ │   ① 明文
│ ◀──────────── HANDSHAKE(HelloAck) ──── │   ② 明文
│ ── HANDSHAKE(Auth) ──────────────────▶ │   ③ 明文，含签名
│ ◀──────────── HANDSHAKE(AuthOk) ────── │   ④ 明文，含签名
│ ══════════ SEALED (会话密钥) ══════════ │   ⑤ 之后全部加密
```

握手帧的 payload 是 CBOR：

```
HandshakeMsg = {
  1: kind (u8)         // 1=Hello 2=HelloAck 3=Auth 4=AuthOk 5=Error
  2: body (bytes)      // 下面各自的 CBOR（再编码一层，防止混淆）
}
```

### 4.2 各消息

**Hello**（C→S，kind=1）

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `device_id` | DeviceId | C 的设备 ID |
| 2 | `min_version` | u8 | 支持的最小主版本（当前 1） |
| 3 | `max_version` | u8 | 支持的最大主版本（当前 1） |
| 4 | `capabilities` | u64 位图 | 见 §9 |
| 5 | `nonce` | bstr(32) | C 的随机数 |
| 6 | `payload_for_s` | bytes ‖ null | 可选：给 S 的一次性数据（如 `RELAY_OPEN` 之前不需要，留空） |
| 7 | `eph_pub` | bstr(32) ‖ null | 临时 X25519 公钥；**WSS 绑定必须非 null**；QUIC 绑定必须为 null（用 TLS exporter） |
| 8 | `id_pub` | bstr(32) | C 的 Ed25519 公钥。**首次接入/未配对必须带**：S 尚未在成员表中，只有凭它才能验证 Auth；已知成员可省略（或带上，但必须与成员表一致）。不需要时省略此键。 |

**HelloAck**（S→C，kind=2）

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `device_id` | DeviceId | S 的设备 ID（NAS 有自己的身份密钥） |
| 2 | `chosen_version` | u8 | 取交集后，否则关连接 |
| 3 | `capabilities` | u64 | S 的能力位图 |
| 4 | `nonce` | bstr(32) | S 的随机数 |
| 5 | `server_time_ms` | i64 | 仅给 UI 看，**不参与任何判定** |
| 6 | `needs_pairing` | bool | true = 这个 C 还没被信任（见 §4.6） |
| 7 | `knot_id` | KnotId ‖ null | S 所属 knot（`needs_pairing=true` 时可空） |
| 8 | `eph_pub` | bstr(32) ‖ null | 同 Hello #7（S 侧）；WSS 绑定必须非 null，QUIC 必须为 null |
| 9 | `id_pub` | bstr(32) | S 的 Ed25519 公钥；`needs_pairing=true`（或 C 尚不认识 S）时必须带，C 用它验证 AuthOk 并核对 `device_id = DeviceId(id_pub)`。已知 Server 可省略。 |

**Auth**（C→S，kind=3）

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `sig` | bstr(64) | `Ed25519(identity_key, transcript_hash)` |
| 2 | `sig_scheme` | u8 | 0 = Ed25519 纯模式（当前唯一） |

**AuthOk**（S→C，kind=4）

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `sig` | bstr(64) | S 的签名，覆盖同一个 `transcript_hash` |
| 2 | `session_id` | bstr(16) | 会话 ID（日志用，也用于 `KeyAck` 引用） |
| 3 | `key_epoch` | u32 | 当前 knot 密钥 epoch（若已配对） |

**HandshakeError**（kind=5）：`{1: code u16, 2: reason tstr, 3: retry_after_ms u64?}`。

**首次接入的握手（v0.12）**：未配对 C 的 Hello 带 `id_pub`（32 B）；S 在自己的成员表里查不到它、但已打开配对邀请时，验证
`DeviceId(Hello.id_pub) == Hello.device_id`，用这个尚未受信用的公钥验证 Auth，回 `HelloAck.needs_pairing=true` 并带 S 自己的
`id_pub`。C 只在自己明确允许未配对（`AllowUnpaired`）且收到 `needs_pairing=true` 时接受未知 S，并用 PairAccept 里的
`id_pub` 验签把它钉到邀请中的 T。**尚未完成配对前**，这条会话只允许 PairHello / PairAccept / PairConfirm / DevList
四类 Control 消息；Envelope、KeyGrant 和其它 Control 一律 `ERR_NOT_PAIRED`。成员表命中的 C 仍优先用已信任的公钥；若 Hello 带了
`id_pub`，必须与查到的公钥一致（S 不能拿 Hello 里自选的公钥覆盖已有信任）。

### 4.3 transcript 与密钥派生

```
binding_method = 0x01 (QUIC，TLS exporter) | 0x02 (WSS，无 exporter)

transcript_hash = BLAKE3(
    "necto/1/hs"
  ‖ binding_method (u8)
  ‖ "C" ‖ Hello_canonical
  ‖ "S" ‖ HelloAck_canonical
  ‖ "B" ‖ binding_data
)
```

- `binding_data`：
  - **QUIC（0x01）**：`tls_exporter_32` = `TLS-Exporter("necto/1/bind", context="", 32)`。Go 1.23+ 用 `tls.ConnectionState.ExportKeyingMaterial("necto/1/bind", nil, 32)`（`quic-go` 的 `Conn.ConnectionState()` 给出）；**这是防 MITM 的核心**。`eph_pub` 必须为 null。
  - **WSS（0x02）**：32 字节全零（RN 的 WebSocket 拿不到 exporter）。`Hello.eph_pub` / `HelloAck.eph_pub` **必须**非 null。
- `Hello_canonical` 是 Hello 的规范 CBOR 字节（原样收到的那些字节，重编码会破坏确定性——实现上：解析时保留原始字节切片）。
- 签名内容就是 `transcript_hash` 这 32 字节（Ed25519 内部会再哈希一次，这里不需要额外域分离，前缀已经做了）。

会话密钥（成功后即可派生，AuthOk 之后开始加密）：

```
ikm          = tls_exporter_32                      // QUIC
             = X25519(c_eph_priv, s_eph_pub)        // WSS：双方算同一个
prk          = HKDF-Extract(salt = transcript_hash, ikm = ikm)
k_c2s        = HKDF-Expand(prk, "necto/1/session/c2s" ‖ nonce_c ‖ nonce_s, 32)
k_s2c        = HKDF-Expand(prk, "necto/1/session/s2c" ‖ nonce_c ‖ nonce_s, 32)
```

- **WSS 的 ikm 为什么用 X25519**：没有 exporter 就没有任何"只有这条 TLS 连接双方知道"的秘密；如果 ikm 是公开可推的，被动窃听者也能推出会话密钥。临时 X25519 给出来自 DH 的会话秘密（也有前向保密），`eph_pub` 已进 transcript，签名覆盖它。（QUIC 走 0x01，**不需要** eph X25519：ikm = exporter；移动端的 quicbridge 也要把 exporter 从同一条 QUIC 连接传回 `core-ts`。）
- 校验：QUIC 下 `eph_pub` 出现 → 拒；WSS 下缺 `eph_pub` → 拒（`ERR_BAD_HS`）。
- 若 `needs_pairing = true`：握手照常完成（设备已经在本地有身份密钥），但**只允许** `Pair*` 与 `DevList` 两类 `SEALED` 消息，其它一律 `ERR_NOT_PAIRED`。
- 握手后，任何一个已握手成员若要代表 knot 发内容，必须持有当前 epoch 的 `knot_key`。

### 4.4 谁的密钥用在哪

| 密钥 | 谁有 | 保护什么 |
|---|---|---|
| `identity_key` (Ed25519) | 单设备私有 | 握手签名、发布清单的签名 |
| TLS exporter | 这一条 QUIC 连接的两端 | 通道绑定（仅 QUIC） |
| ephemeral X25519（`eph_pub`） | 这一条 WSS 连接的两端 | 会话密钥的 ikm（仅 WSS） |
| `k_c2s` / `k_s2c` | 这一条连接的两端 | 会话层帧 |
| `knot_key[epoch]` | knot 内所有成员（NAS 除外） | 内容层信封、块 |

### 4.5 拒绝路径

| 情况 | S 行为 | C 行为 |
|---|---|---|
| `device_id` 在撤销列表（CRL） | `HandshakeError(ERR_REVOKED)`，关连接 | 显示"此设备已被移除" |
| 版本不相交 | `ERR_BAD_VERSION` | UI 提示升级 |
| 签名验证失败 | `ERR_BAD_SIG`，关连接，**计数**（防暴力：同一 IP 60 s 内 10 次失败 → 冷却 60 s） | 不自动重试 |
| `needs_pairing` 且 C 发非 Pair 消息 | `ERR_NOT_PAIRED` | 显示"请先在已信任设备上邀请此设备" |
| 空 Hello 超过 5 s | 关连接 | — |

### 4.6 未配对设备的配对握手

未配对设备连接的是 **NAS**（或已信任设备）。配对有三条消息 + 一个带外前提：

```
前提：已信任设备 T 上生成邀请二维码（或 SAS 会话）
  QR: necto://pair?v=1&knot=<KnotId b32>&inv=<T 的 DeviceId b32>&t=<join_token b64url>&exp=<unix_ms>&h=<host:port>&w=<web_port>&q=<udp_port>
      （`h` 是 inviter/NAS 的 host:port；`w` 是 NAS 的 Web/WSS 端口，缺省 8080；`q` 可选，是 NAS QUIC UDP 端口）

C ── PairHello ──▶ T     {1: join_token, 2: C.device_id, 3: C.id_pub(32), 4: C.x_pub(32), 5: C.nonce(32)}
T ── PairAccept ─▶ C     {1: T.id_pub, 2: T.x_pub(32), 3: T.nonce(32), 4: confirm = Ed25519(T, transcript), 5: wrap_C (见下)}
C ── PairConfirm ▶ T     {1: confirm_C = Ed25519(C, transcript), 2: ack=true}
T 把 C 写入本地成员表（device_id、id_pub、x_pub、加入时间），并在下一次 KeyGrant 里带上
```

- `join_token`：256 位随机，**一次性**，`exp` 默认 5 分钟；T 内存里保存它的 BLAKE3。
- **QR URI 编码（v0.14）**：`knot` / `inv` 是 RFC 4648 base32（无 padding，生成时小写）；`t` 是 32 字节 token 的
  base64url（无 padding）；`v=1`；`exp` 是十进制 Unix 毫秒且必须为正。可选的 `h` 必须是 host:port（IPv6 用 `[addr]:port`），
  `w` 是 1..65535 的 TCP 端口（省略表示 8080），`fp` 是 8 字节公钥指纹的十六进制。解析时未知参数忽略；`v`、`knot`、`inv`、
  `t`、`exp`、`h`、`w`、`fp` 任一出现多次、必需项缺失、base32/base64 非规范或长度不对都拒绝（`ERR_BAD_HS` 级别的本地输入错误）。
  生成方必须先核对 raw token 的 BLAKE3 等于邀请里保存的哈希；被使用过的邀请不得再生成可用 QR。
- QR 是可信带外通道（人眼看过），所以 QR 路径**不需要** SAS。
- **SAS 路径**（没有摄像头）：`necto pair` 在 T 上打印 6 位数字；C 输入同一串码或双方比对。数字 = `BLAKE3("necto/1/sas" ‖ transcript)[0..3] mod 1_000_000`（取 4 字节大端 % 1e6，补零到 6 位）。双方都点"确认一致"才继续。**SAS 必须双方确认**，不能只一端。
- **Wrap**：T 用 `X25519` 与 C 做一次静态-静态 DH + HKDF，把 `knot_key[current_epoch]` 封给 C：

```
shared  = X25519(T.id_x_priv, C.id_x_pub)   // 双方算同一个（静态-静态 DH）
k_wrap  = HKDF(shared, info="necto/1/wrap" ‖ knot_id ‖ epoch(u32 BE) ‖ C.device_id, 32)
key_material = CBOR([ {1: epoch u32, 2: key bstr(32)} … ])   // 与 §7.9 相同
ct      = XChaCha20-Poly1305(k_wrap, nonce=random24, key_material, aad)
aad     = knot_id ‖ epoch(u32 BE) ‖ C.device_id ‖ T.device_id   // 52 B
wrap_C  = canonical_cbor({1: epoch u32, 2: nonce bstr(24), 3: ct bytes,
                          4: key_epochs array<u32>, 5: issued_at_ms i64})
```

- `PairAccept` field 5 `wrap_C` 是上面 map 的规范 CBOR 字节；`key_epochs` 必须与 key_material 里的 epoch 集合一致。这样静态 X25519 公钥被修正后的 transcript 签名覆盖，`wrap_C` 又不能被换到别的 C/T/epoch。
- 配对成功后 T 立刻广播 `KeyGrant`（§7.9）给其余成员，带上 C 的 `device_id`。
- **新设备不能自行加入**：任何 `Pair*` 都要求 T 先在本地创建一次性邀请（点二维码 / 运行 `necto pair`）；默认 TTL 5 分钟，最大 5 分钟，使用后立即作废。邀请只保存 `BLAKE3(join_token)`；没有有效邀请时 PairHello 会被拒绝。
- **消息载体**：PairHello / PairAccept / PairConfirm 走 `SEALED kind=2` 的 Control（type 分别为 `0x0005` / `0x0006` / `0x0007`）。T 必须把 PairHello 绑定到握手已认证的 C 身份（`C.id_pub` 等于握手的 peer 公钥）；绑定失败或 epoch/knot 不一致都中止配对，不写成员表。
- **没有有效握手会话就不能配对**：未配对握手（上一条 `needs_pairing` 路径）只建立会话密钥；它不授予 `knot_key`。`knot_key` 只由 `wrap_C` 解封后再落入内存。

- **经 NAS WSS 中继的实现（P0 补充）**：未配对会话发来的 `PairHello` / `PairConfirm` 由 NAS 转发给所有在线可信成员，可信成员发来的 `PairAccept` 转发给所有未配对会话；客户端按邀请里的 `inv` device_id 过滤（只有对应 inviter 的 PairAccept 能通过）。inviter 验证 `PairConfirm` 后向 NAS 发 `MemberAdmit`（字段见 §7.11），NAS 核对 `device_id == DeviceId(id_pub)` 后写入成员表；失败时回 `Error`。中继期间 NAS 能看到 `join_token`、配对双方的公钥与 `wrap_C` 密文；因此该路径把 NAS 在**配对这一刻**视为可信介绍人，不能像直连/QUIC 配对那样防被入侵的 NAS 抢先消费 token。安全要求高的部署应在可信设备间直连（QUIC）配对，或把 NAS 视为信任边界。

---

## 5. 信封（内容层）

### 5.1 Envelope 结构

`sender` 发给一个或多个成员的内容单位。NAS 只存这个结构，不解密它。

| # | 字段 | 类型 | 明文/密文 | 说明 |
|---|---|---|---|---|
| 1 | `v` | u8 | 明文 | 信封版本 = 1 |
| 2 | `knot_id` | KnotId | 明文 | 防止跨 knot 重放 |
| 3 | `epoch` | u32 | 明文 | 用哪一代 `knot_key` |
| 4 | `sender` | DeviceId | 明文 | 来源 |
| 5 | `msg_id` | MsgId | 明文 | 幂等键，UUIDv7 |
| 6 | `sent_at_ms` | i64 | 明文 | 仅用于排错与 UI 的"大约时间" |
| 7 | `ttl_ms` | u64 | 明文 | 0 = 永不过期；见 §8 |
| 8 | `recipients` | array<DeviceId> | 明文 | 空 = knot 全员（不含 sender） |
| 9 | `body_type` | u16 | 明文 | 消息类型（§6），让 NAS 能做基本路由/拒收 |
| 10 | `nonce` | bstr(24) | 明文 | 随机 |
| 11 | `body` | bytes | 密文 | `XChaCha20-Poly1305(k_env[epoch], nonce, body_plain, aad)` |
| 12 | `thread_id` | bstr(16) ‖ 省略 | 明文 | 可选逻辑分组提示：同一文件传输的 FileOffer / FileAccept / FileDone / FileCancel 共用 `transfer_id`；其他消息省略。**不参与 AAD / 签名**，只供管理台把同一文件合并为一行，不能用于安全判定；旧端忽略未知键。 |

`body_plain = CBOR( BodyWrapper )`：一个两键 map —— `{1: sig, 2: msg}`。
`msg` 是 §7 里各消息类型的字段表（键从 1 开始）；`sig` 在**外层**：

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `sig` | bstr(64) | `Ed25519(sender.id_key, "necto/1/env" ‖ AAD_bytes ‖ nonce ‖ msg_cbor)` |
| 2 | `msg` | CBOR map | 该消息类型的字段表（§7）；键从 1 开始，与外层无关 |

- `AAD_bytes = canonical_cbor({1..9})`（即带 `body_type` 的明文头，**不含** nonce/body/可选的 `thread_id`）。
  因而 `thread_id` 是明确不认证的 UI 分组提示，不能作为鉴权或完整性依据。
- `msg_cbor = canonical_cbor(msg)`：只编码 `msg` 这一个 map，不含 `sig`。签名覆盖明文消息（而不是包含签名的 `body_plain` 或它的密文，那会形成自引用）；密文完整性由 AEAD 与 `AAD_bytes` 保证。
- 收件人先解密，再验签（或先验签—需要解密后的 sig，只能先解密）。验签失败丢掉并记审计。
- 为什么还要签名：`k_env` 是组内共享的，没有签名则任何成员都可以伪造 sender。
- `k_env[epoch] = HKDF-Expand(knot_key[epoch], "necto/1/env", 32)`。

**NAS 能看到的全部**：`knot_id, epoch, sender, msg_id, sent_at, ttl, recipients, body_type, len(body), 可选的 thread_id`。
**NAS 看不到**：内容、文件名、大小（文件大小在 body 里；块的长度可见，见本文 §11 的元数据预算）。

### 5.2 SEALED 帧里的 Message

`SEALED` 帧的解密结果是：

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `kind` | u8 | 1 = `Envelope`（内容层信封，原样转发）<br>2 = `Control`（会话本地控制，不转发）<br>3 = `KeyGrant`（密钥分发，可转发、可暂存，**不套内容层信封**） |
| 2 | `payload` | bytes | `Envelope` 的规范 CBOR、`Control` 的 CBOR，或 `KeyGrant` body（§7.9） |

- 经 NAS 转发时，NAS 解开 `SEALED` 拿到 `Envelope` 的 CBOR，**原样**（逐字节）存下或转发；不得重编码。
- `Control` 消息不进内容层、不落库，仅用于会话内协调（`Ping`、`Pong`、`KeyAck`、`DeliveredAck`、`Bye`、`Error`、`EnvelopeAck`、`EnvelopeReject`、`ChunkFetch`）；格式见 §7.11。
- `KeyGrant`（kind=3）不套 `knot_key` 信封（收件人可能还没有当前 epoch 的密钥，见 §7.9）：NAS 按 `grant_to` 暂存/投递，不解 payload。

### 5.3 BLOB_CHUNK 帧

块流上的一帧 = 一个已加密的块（密文来自内容层密钥，见 [transfer.md](./transfer.md) §3）。`BLOB_CHUNK` 的会话层 payload 解密后是 `ChunkFrame`：

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `transfer_id` | bstr(16) | 传输会话 ID |
| 2 | `index` | u32 | 块序号（0 起） |
| 3 | `offset` | u64 | 明文偏移（用于校验/续传） |
| 4 | `chunk_len` | u32 | 密文块长度（含 tag，不含 nonce 的固定段） |
| 5 | `chunk` | bytes | `XChaCha20-Poly1305(k_chunk[chunk_idx], nonce=0, plain_chunk)` 密文 ‖ tag |

- **AAD** = `transfer_id ‖ index ‖ offset`（8 字节小端）‖ `chunk_len`（4 字节小端）。
- 块的密钥/格式见 [transfer.md](./transfer.md) §3（收敛加密、`chunk_id` 由密文算）。

---

## 6. 消息类型总表

消息类型号（u16）：在信封明文头里叫 `body_type`；在 `Control` 里叫 `type`（§7.11）；握手/配对帧用同一套号。**只有信封里的消息需要 `BodyWrapper.sig`**。

| 值 | 名称 | 方向 | P | 说明 |
|---|---|---|---|---|
| `0x0001` | `Hello` | C→S | P0 | 见 §4（握手帧，不在信封里） |
| `0x0002` | `HelloAck` | S→C | P0 | 同上 |
| `0x0003` | `Auth` | C→S | P0 | 同上 |
| `0x0004` | `AuthOk` | S→C | P0 | 同上 |
| `0x0005` | `PairHello` | C→T | P0 | 配对 |
| `0x0006` | `PairAccept` | T→C | P0 | 配对 |
| `0x0007` | `PairConfirm` | C→T | P0 | 配对 |
| `0x0009` | `Bye` | 双向 | P0 | 干净关闭（Control） |
| `0x0010` | `ClipPut` | 任意 | P0 | 新剪贴板事件 |
| `0x0011` | `ClipAck` | 任意 | P0 | 已应用（含 `(sender, seq)`） |
| `0x0012` | `ClipFetch` | 任意 | P0 | 按 `content_id` 拉 blob |
| `0x0013` | `ClipFetchResult` | 任意 | P0 | 返回 inline 或 blob 引用 |
| `0x0014` | `ChunkFetch` | B→NAS | P0 | 拉已入 CAS 的块（`eager` 投递，A 不在线也能取） |
| `0x001A` | `EnvelopeAck` | S→C | P0 | NAS 已**持久**入库（队列级确认） |
| `0x001B` | `EnvelopeReject` | S→C | P0 | NAS 拒收（过期/无此收件人/超限） |
| `0x0020` | `FileOffer` | 任意 | P0 | 投递意图：名、大小、清单摘要 |
| `0x0021` | `FileAccept` | 任意 | P0 | 接受，返回所需块列表 |
| `0x0022` | `FileChunk` | — | P0 | **保留名**（design.md §10.2 的号）。块的实际载体是 `BLOB_CHUNK` 帧里的 `ChunkFrame`（§5.3），不使用 `body_type` |
| `0x0023` | `FileDone` | 任意 | P0 | 完成，含全文件哈希 |
| `0x0024` | `FileCancel` | 任意 | P0 | 取消传输 |
| `0x0030` | `DevList` | S→C | P0 | 在线设备与状态 |
| `0x0031` | `Ping` | 双向 | P0 | 心跳 + RTT |
| `0x0032` | `Pong` | 双向 | P0 | 回显 |
| `0x0033` | `Presence` | S→C | P1 | 单设备的上下线增量 |
| `0x0034` | `DeliveredAck` | C→S | P0 | 设备确认已收到并持久化（批量；见 §7.11） |
| `0x0040` | `Error` | 双向 | P0 | 见 §10 |
| `0x0050` | `KeyGrant` | 任意 | P0 | 分发 `knot_key[epoch]` |
| `0x0051` | `KeyRotate` | 任意 | P1 | 发起轮换公告 |
| `0x0052` | `Revoke` | 任意 | P1 | 撤销某设备 + 发放新 epoch |
| `0x0053` | `KeyAck` | 任意 | P0 | 收到 `KeyGrant` 的确认 |
| `0x0054` | `MemberAdmit` | T→NAS | P0 | 配对确认后，由可信成员请求 NAS 把新设备写入成员表；仅 NAS 本地处理 |
| `0x0055` | `MemberProfile` | 成员→NAS | P0 | 成员自报显示名称 / 平台 / 能力位；NAS 只更新发送者自己的成员行并广播 DevList |
| `0x0060` | `ClipPin` | 任意 | P2 | 置顶（snippet） |
| `0x0061` | `ClipDelete` | 任意 | P2 | 删除某事件 |
| `0x0070` | `ManifestExchange` | 任意 | P2 | 同步模式清单 |
| `0x0071` | `SyncConflict` | 任意 | P2 | 冲突通告 |
| `0x0080` | `NotifyPut` | 手机→其他成员 | P1 | 一条 Android 通知的镜像（信封 body；见 §7.12） |
| `0x0081` | `NotifyReply` | 任意→通知来源 | P1 | 对 `NotifyPut` 的直接回复（信封 body） |

> `ChunkFetch`（`0x0014`）的字段见 [transfer.md](./transfer.md) §9.1：B 解密清单后把
> `{chunk_id, index, offset, chunk_len}` 列表发给 NAS，NAS 只按 `chunk_id` 从 CAS 读密文、
> 原样用 `BLOB_CHUNK` 帧回，不解密、不验证（验证是 B 的事）。

> "方向"一栏：`S` = NAS 的 rendezvous/store 角色；`T` = 已信任设备。直连时两端可以同时是 C 和 S，消息类型不变。`ClipPut` 等"任意"表示：可以由任一成员发出，经 NAS 转发或直连送达。

---

## 7. P0 消息字段

以下每个消息的字段表是 `body_plain.msg`（§5.1 的外层 wrapper 里 `msg` 那个 map，`sig` 不在其中）。下面列的键从 1 开始。

### 7.1 ClipPut — `0x10`

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `event_id` | MsgId | 事件 ID（UUIDv7），本消息的幂等键 |
| 2 | `origin` | DeviceId | 来源设备（防回环，与信封 sender 必须相同） |
| 3 | `seq` | u64 | **每设备单调递增**，仅用于同一 origin 内的排序（== 来源端的事件序号） |
| 4 | `created_at_ms` | i64 | 来源端捕获时间，**仅展示** |
| 5 | `content_id` | ContentId | 见下 |
| 6 | `kind` | u8 | 0=text/plain 1=text/html 2=rtf 3=image/png 4=file-list 5=binary |
| 7 | `payload` | `PayloadRef` | 见下 |
| 8 | `sensitive` | bool | 本地判定命中（`Content` 里的明文标记） |
| 9 | `degraded_from` | u8 ‖ null | 若发生降级，填原始 kind |
| 10 | `preview` | tstr ‖ null | ≤ 200 字符摘要，**未加密时不得外泄**（在 body 内，所以安全） |
| 11 | `mime` | tstr ‖ null | 提示用，如 `text/html;charset=utf-8` |
| 12 | `blob` | `PayloadRef` | 当 `payload` 是 blob 时的清单引用：`kind=4` 为文件列表，其他 kind 为单条目的大内容清单（[clipboard.md](./clipboard.md) §2.1） |
| 13 | `pinned` | bool | 默认 false |
| 14 | `ttl_ms` | u64 | 0 = 用 knot 默认（7 天） |
| 15 | `ts` | i64 | 来源端捕获时间（兼容 design.md §7.1 的 `ts`；与 #4 同值） |
| 16 | `schema` | u8 | 内容模型版本 = 1 |

`PayloadRef`（一个 4 键 map）：

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `inline` | bytes ‖ null | `inline` 与 `blob` 二选一 |
| 2 | `blob_id` | bstr(32) ‖ null | `BlobId` 或 `content_id` 的 blob |
| 3 | `len` | u64 | 明文长度 |
| 4 | `mime` | tstr ‖ null | 可选 |

**`content_id` 的定义**（跨设备稳定）：

```
ContentId = BLAKE3(
    "necto/1/content"
  ‖ kind
  ‖ 0x00
  ‖ canonical_payload_bytes
)[0..32]
```

- 文本类：`canonical_payload_bytes` = UTF-8 字节，**原样**（不 trim、不换行归一化——否则跨端粘贴会悄悄改内容）。
- HTML：保留原始字节（含 `CF_HTML` 的 header 在发送端剥掉后的正文）。
- 图片：PNG 字节（已统一转码，§7.2 of design）。
- 文件列表：`blob` 引用的清单的 `BLAKE3`。
- **内联阈值 256 KiB**：`payload.inline.len ≤ 262144` 用 inline，否则必须用 blob（先 `BlobPut`/FileOffer 落块，再 ClipPut 引用）。`ClipPut` 里的 inline 超过 1 MiB 帧上限直接拒收。

- **文件列表 `kind=4` 的载荷**：`payload` 是 blob 引用（`blob_id = BLAKE3(canonical FileList)`、`len = len(FileList)`），`blob` 是同一个 canonical `FileList` 的 inline `PayloadRef`；`content_id = blob_id`（不使用普通 kind 前缀哈希）。`FileList = {1: version=1, 2: entries:[{1:name,2:size,3:mime|null,4:blob_id(32),5:transfer_id(16),6:manifest(bytes)}]}`，其中 `manifest` 是 transfer.md §4.1 的 canonical 清单，文件密文块在 NAS CAS，接收方按 `ChunkFetch` 拉取。清单总长 ≤256 KiB。
- **>256 KiB 的 HTML/RTF/PNG/文本**：`payload` 用 blob 引用：`blob_id = BLAKE3(plaintext)`、`len = plaintext len`；`blob` 是一个只含一个 `FileEntry` 的 inline `FileList`（该条目描述内容的加密块）。`content_id` 仍按普通 `ContentId(kind, plaintext)` 计算。接收方下载并对整段内容重算 `blob_id` 与 `content_id` 后才应用；超过服务端 `MaxBlobBytes` 配额时回 `ClipAck(skipped)`。

**防回环**（design §7.3 落地）：收到 `ClipPut` 时：

1. `origin == self` → 丢弃（**先看 origin，在看内容之前**）。
2. `(kind, content_id)` 在"最近应用指纹表"（TTL 60 s，内存）里 → 丢弃且不回 ack（避免 ack 风暴）。
3. 写入本端 clipboard 前，把内容指纹登记进"应用抑制表"；系统事件回来时匹配吞掉（[clipboard.md](./clipboard.md) §5）。

### 7.2 ClipAck — `0x11`

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `event_id` | MsgId | 被确认的事件 |
| 2 | `origin` | DeviceId | 该事件的 origin |
| 3 | `seq` | u64 | 该事件的 seq（design.md §10.2 的 `(origin, seq)`） |
| 4 | `result` | u8 | 0=applied 1=skipped 2=failed |
| 5 | `reason` | tstr ‖ null | 例如 `"unsupported kind"` |
| 6 | `applied_at_ms` | i64 | 对端时间（仅展示） |

- `ClipAck` 走信封（也会进 NAS 队列），但**不触发** NAS 对原事件的重发。
- 发送方收到 ack 后：把 `sent_to` 状态记为已送达；若 `result=1 skipped`，不重试。

### 7.3 ClipFetch — `0x12` / ClipFetchResult — `0x13`

`ClipFetch { 1: content_id, 2: blob_id (可选), 3: want_inline (bool) }`
`ClipFetchResult { 1: content_id, 2: found(bool), 3: payload: PayloadRef, 4: kind }`

`ClipFetchResult.found=false` 时字段 3 为 null；`found=true` 时 payload 必填，若有 inline 则 `content_id` 必须等于 `ContentId(kind, inline)`。

- 用于"历史上只有引用、没有正文"的场景（本端删了内容但保留引用；或者 `sensitive` 默认不随 `ClipPut` 传正文，只传引用）。
- **P0 可选**：P0 的 `ClipPut` 总是带正文或可拉取的 blob，`ClipFetch` 主要给 P2 跨端历史用。

### 7.4 FileOffer — `0x20`

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `transfer_id` | bstr(16) | 传输 ID（随机，一次性的） |
| 2 | `name` | tstr | 文件名（单段） |
| 3 | `size` | u64 | 明文大小 |
| 4 | `mime` | tstr ‖ null | |
| 5 | `manifest_digest` | bstr(32) | 清单哈希（若 `manifest` 内联则等于它的 BLAKE3） |
| 6 | `chunk_count` | u32 | 块数 |
| 7 | `chunks` | array<`ChunkRef`> ‖ null | 若块数 ≤ 512 直接内联，否则 null（先要清单） |
| 8 | `manifest` | bytes ‖ null | 完整清单 CBOR（小文件一次给完） |
| 9 | `compress` | u8 | 0=none 1=zstd（打包时**按块**压缩，见 [transfer.md](./transfer.md) §3.1） |
| 10 | `mode` | u8 | 0=drop（P0 仅此） 1=sync 2=backup（P2） |
| 11 | `keep_seed` | bool | 发送方是否留种子（drop 场景默认 true：NAS 留存直到被取走） |
| 12 | `ttl_ms` | u64 | 0 = 文件默认（直到被取走/手动删） |

`ChunkRef = { 1: offset (u64), 2: len (u32), 3: chunk_id (bstr32), 4: plain_len (u32), 5: cid (bstr32) }`，字段含义以 [transfer.md](./transfer.md) §4.1 为准（`cid` 是必有字段，解密要用它派生 `chunk_key`）。

- `manifest_digest = BLAKE3(canonical_cbor(manifest))`，`manifest` 是 transfer.md §4.1 的整数键 CBOR map。
- `FileOffer` 的 body ≤ 1 MiB 减去信封开销；块数多则必须用 null + 单独清单（`FileChunk` 块流里的 metadata frame，或者 `FileOffer` 里只给 digest，接收方 `FileAccept` 里回 `need_manifest=true`）。

### 7.5 FileAccept — `0x21`

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `transfer_id` | bstr(16) | |
| 2 | `accept` | bool | false 时带 `reason` |
| 3 | `need_manifest` | bool | 需要发送方先发完整清单 |
| 4 | `have` | array<`chunk_id`> | **已有块**（断点续传）：这些不用再发 |
| 5 | `reason` | tstr ‖ null | 拒收原因：`"storage full"`、`"unsupported"` |
| 6 | `concurrency` | u8 | 接受方希望的块流并发（≤16） |

- 接收方收到 `FileOffer` 后**先看 `have`**（本地按 `chunk_id` 查），对已有 chunk 不再请求。
- `FileAccept` 本身也走信封（可靠），`FileChunk` 走块流（QUIC 流自身可靠，流内有序）。

### 7.6 FileDone — `0x23` / FileCancel — `0x24`

`FileDone { 1: transfer_id, 2: blob_id, 3: size, 4: chunk_count, 5: ok(bool), 6: reason? }`
- `blob_id` = 完整明文 `BLAKE3`。接收方必须自己重算并比对；不一致 → 不回 ack，回 `FileCancel(checksum_mismatch)`。
- 发送方收到 `FileDone.ok=true` 才算交付完成；`drop` 模式下此时更新 `sent_to` 状态并释放自己的种子（`keep_seed=false` 时）。

`FileCancel { 1: transfer_id, 2: reason u8 }`：reason 枚举 `0 unknown 1 checksum_mismatch 2 storage_full 3 timeout 4 rejected 5 cancelled`。

这些文件消息装在信封里时，明文信封头的 `thread_id` 都填同一个 `transfer_id`（与 body 内的字段一致）；这样 NAS 不解密 body 也能把同一次文件传输的多条消息归到管理台队列的同一行。

### 7.7 DevList — `0x30`

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `devices` | array<`DeviceInfo`> | 所有成员（含离线）或仅在线，取决于 `include_offline` |
| 2 | `include_offline` | bool | true 时带离线成员的状态 |
| 3 | `snapshot_ms` | i64 | 生成时间 |

`DeviceInfo = { 1: device_id, 2: name (tstr), 3: online (bool), 4: last_seen_ms (i64), 5: capabilities (u64), 6: platform (u8: 0 win 1 mac 2 linux 3 android 4 nas 5 web), 7: app_version (tstr), 8: key_epoch (u32), 9: id_pub (bstr32, optional), 10: x_pub (bstr32, optional) }`

- 实现补充（v0.15）：字段 9/10 是可选扩展；当前 Go hub 会带上它们，使设备无需直接连接每个成员就能维护本地 `peers` 表并验证其信封。旧 hub 省略时设备仍可处理列表，但不能为全新成员补公钥。`include_offline=true` 时本地不在列表里的活跃 peer 会被标记 revoked（例如 bootstrap 临时锚点）。

- **DevList 只在 SEALED 里走**（会话层），不经内容层信封。
- 成员列表来自 NAS 的成员表 + 在线表；不应把"曾配对但已移除"的设备列出来。
- `online` 以 NAS 当前已认证的 WSS/QUIC 连接为准（两种传输共享同一在线表），不由客户端自报，也不按 `last_seen_ms` 的 TTL 推断；`last_seen_ms` 在连接期间由 NAS 定期刷新，作为"最近在线"时间。管理 API `/api/devices` 与 `/api/status` 读取同一在线表。
- 当有设备上下线或成员更新 `MemberProfile`，NAS 主动推一份新的 DevList（P0 合并突发，每 5 s 最多一次）；延迟的快照读取最新在线表，因此不会漏掉中间的上下线。

### 7.8 Ping / Pong — `0x31` / `0x32`

`Ping { 1: nonce (bstr 8), 2: sent_at_ms (i64) }` → `Pong { 1: nonce, 2: sent_at_ms, 3: echo }`
- 心跳间隔 20 s；连续 3 次无 pong → 连接判死。
- P0 把 Ping/Pong 做成**Control**（SEALED 内 `kind=2`）——不进信封、不落库。

### 7.9 KeyGrant — `0x50`

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `epoch` | u32 | 这一批分发的 epoch |
| 2 | `knot_id` | KnotId | |
| 3 | `grant_to` | DeviceId | 收件人（每个 KeyGrant 只发给一个设备） |
| 4 | `kem` | `bstr(32)` | 发送方临时 X25519 公钥 |
| 5 | `nonce` | bstr(24) | |
| 6 | `ct` | bytes | `XChaCha20-Poly1305(k_wrap, nonce, key_material, aad)` |
| 7 | `key_epochs` | array<u32> | 这次携带的所有 epoch（通常 1 个，轮换时新 epoch） |
| 8 | `issued_at_ms` | i64 | |

- `key_material = CBOR([ {1: epoch u32, 2: key bstr(32)} … ])`：整数键 map 的数组，epoch 不重复，顺序保留。
- `k_wrap = HKDF(X25519(eph_priv, recipient.x_pub), info = "necto/1/wrap" ‖ knot_id ‖ epoch ‖ recipient.device_id, 32)`（`x_pub` = 收件人的 X25519 公钥）。
- AAD = `knot_id ‖ epoch(u32 BE) ‖ grant_to ‖ kem`（共 68 字节；`recipient.device_id` 就是 `grant_to`，v0.7 去掉重复项，与 security.md §2.1 一致）。
- **KeyGrant 不套内容层信封**：它必须能被新加入、还没有当前 epoch key 的设备解开。上面这张表就是 `SEALED(kind=3).payload`（§5.2）；NAS 按 `grant_to` 暂存并投递，不解 payload。消息类型号 `0x0050` 仍保留在 §6 的表里（作为该 payload 的 `grant_type` 标识）。
- 收到后回 `KeyAck { 1: epoch, 2: grant_id }`；`grant_id = BLAKE3("necto/1/keygrant-id" ‖ canonical KeyGrant body)[0..16]`（16 字节，派生值，不是新线字段）。
- 每个 epoch 的 key 在 sender 本地保存到所有收件人 ack 或 30 天后（防重复分发）。

### 7.10 Error — `0x40`

`{ 1: code (u16), 2: message (tstr), 3: retry_after_ms (u64 ‖ null), 4: ref (MsgId ‖ null) }`

错误码表（见 §10）。

### 7.11 Control 消息（`SEALED kind=2`，不上信封、不落库）

`Control` 的 payload 统一是 `{1: type (u16), 2: msg (CBOR map)}`，`type` 沿用 §6 的编号。

| type | 名称 | 字段（`msg`） |
|---|---|---|
| `0x0031` | `Ping` | `{1: nonce bstr8, 2: sent_at_ms i64}` |
| `0x0032` | `Pong` | `{1: nonce bstr8, 2: sent_at_ms i64}`（回显） |
| `0x0053` | `KeyAck` | `{1: epoch u32, 2: grant_id bstr(16)}`（派生值见 §7.9） |
| `0x0054` | `MemberAdmit` | `{1: device_id bstr(16), 2: id_pub bstr(32), 3: x_pub bstr(32), 4: name tstr, 5: platform u8, 6: capabilities u64, 7: joined_at_ms i64}`：可信成员在 `PairConfirm` 验证成功后发给 NAS；NAS 只接受已认证可信成员的这条消息，核对 `DeviceId(id_pub)==device_id` 后创建成员，不转发给设备。 |
| `0x0055` | `MemberProfile` | `{1: name tstr, 2: platform u8, 3: capabilities u64}`：已认证可信成员在连接建立后及本地改名后发送，声明自己的显示名称 / 平台 / 能力位。NAS 只更新握手身份对应的成员行（消息里没有设备 ID，不接受已撤销成员）；`name` 去除首尾空白后必须为 1–120 字符且不含控制字符，否则回 `Error`。更新后广播 DevList，不转发给其他设备。 |
| `0x0051` | `KeyRotate` | `{1: knot_id, 2: epoch u32, 3: previous_epoch u32, 4: issued_at_ms i64, 5: reason u8}` |
| `0x0052` | `Revoke` | `{1: knot_id, 2: device_id, 3: epoch u32, 4: previous_epoch u32, 5: issued_at_ms i64, 6: reason u8}` |
| — | `DeliveredAck` | `{1: recipient_device bstr16, 2: msg_ids array<MsgId>}`：设备确认**收到并已持久化**；NAS 把对应 `envelope_recipients.state` 置 1。批量 ≤ 64 |
| — | `EnvelopeAck` | `{1: msg_id MsgId, 2: queued_at_ms i64}`：NAS 告诉发送方"已持久入队" |
| `0x001B` | `EnvelopeReject` | `{1: msg_id MsgId, 2: code u16, 3: reason tstr}` |
| `0x0014` | `ChunkFetch` | 见 [transfer.md](./transfer.md) §9.1 |
| — | `Bye` | `{1: code u16, 2: reason tstr}` |
| `0x0040` | `Error` | 同 §7.10 |

- `DeliveredAck = 0x0034`、`EnvelopeAck = 0x001A`、`EnvelopeReject = 0x001B`、`Bye = 0x0009`；`type` 字段就是 §6 表里的编号。
- 这些 `Control` 消息不需要 `BodyWrapper` 的 `sig`（会话层已认证对端；`Control` 不转发、不可重放跨连接）。
- `KeyAck` 有两个 hop：收件人→hub 确认自己已收到并安装 KeyGrant；hub→原发起方（`key_grants.actor`）是同一 `{epoch, grant_id}` body 的发送方回执。hub 只根据自己已验证的收件人 KeyAck 生成/重放回执，不把普通设备发来的 Control 定向转给别的设备；回执按 actor 持久化（`key_ack_receipts`），离线时下次连接补发。发起方重试同一 KeyGrant body 时，hub 对已 ack 的 grant 重新武装该回执。线格式不变，旧收件人/只识别 KeyAck 的 hub 仍可互操作（没有回执只会让发送方跟踪 pending 到 TTL）。
- `MemberAdmit` 的 `name`/`platform` 只是配对介绍人的暂存值（当前为 `Paired device` / 0）；新成员首次以已认证成员身份连上 NAS 后会发送 `MemberProfile` 自报真实名称与平台，之后 NAS 管理页、DevList 与各桌面端都以自报值为准。改名同样走 `MemberProfile`。
- **轮换公告**：`KeyRotate` 与 `Revoke` 的 `epoch` 必须等于 `previous_epoch + 1`（溢出拒绝）；`reason`：0=unspecified、1=manual、2=scheduled、3=suspected_leak、4=device_removed；未知值按未知忽略，不参与安全判定。两条消息都**不携带 key / key_material**，新 epoch 的密钥仍只通过 §7.9 的 KeyGrant 分发。
  收到 `KeyRotate(knot, epoch, previous_epoch)` 的成员（或 NAS）不得把 `epoch` 当已授权：只有解封了该 epoch 的 KeyGrant 才可用它写内容。`KeyRotate` 用于让离线成员/NAS 提前知道接下来会有哪些 KeyGrant 与旧 epoch 何时退出。
- **撤销**：`Revoke` 另外把 `device_id` 标为被撤销；收到它的 NAS 把该成员从成员表/CRL 中移除，并删除其未投递信封，只向剩余成员投递新 epoch 的
  KeyGrant；收到它的成员把该设备从本地成员表移除，并在之后的握手/信封校验中拒绝它。发起方自己立即切到 `epoch`；其他成员收到并安装
  `KeyGrant` 后再切。**KeyRotate 不改变成员表**。P1 阶段尚无 owner/管理员角色：任一已认证成员都可发起（与 security.md §5.2 的信任模型一致）。
- 收到迟到的 `KeyGrant.epoch < current` 仍应保存（旧密钥保留 30 天）；但内容层对 `epoch < current-1` 的拒绝规则不变（§8）。`KeyAck` 发送后才能宣告该 epoch 在本端可用。

### 7.12 通知镜像 — `NotifyPut` `0x0080` / `NotifyReply` `0x0081`（P1）

通知内容与其他内容层消息一样放在**签名加密的 Envelope** 里（`body_type` 为下表的类型），
不是 Control：NAS 只看到密文与元数据。能力位 bit 7（`NOTIFY`）表示成员支持通知镜像。

| 消息 | 字段 |
|---|---|
| `NotifyPut` | `{1: notification_id bstr(16), 2: app_name tstr, 3: package tstr, 4: title tstr ‖ null, 5: text tstr ‖ null, 6: posted_at_ms i64, 7: replyable bool}` |
| `NotifyReply` | `{1: notification_id bstr(16), 2: text tstr, 3: sent_at_ms i64}` |

- `notification_id` 由来源设备生成（同一通知的更新保持同一 ID）；接收端按 `(envelope.sender, notification_id)` 去重/更新。`NotifyPut` 的 `envelope.sender`
  就是通知来源设备；`NotifyReply` 必须把该 `NotifyPut` 的来源设备放进 `recipients`（只回给来源，不广播）。
- `app_name` 必须为 1–200 字节的合法 UTF-8；`package` ≤ 256 字节；`title` ≤ 512 字节、`text` ≤ 4096 字节，
  二者至少一个非空；`posted_at_ms` / `sent_at_ms` ≥ 0。回复文本 1–2048 字节。
- `replyable=true` 仅表示来源设备的系统通知带有可直接回复的 `RemoteInput`；接收端不应把它当作安全授权。
  来源设备收到 `NotifyReply` 后，仅当 `notification_id` 仍对应当前可回复的通知时才把文本注入该通知的回复 action。
- 建议实现过滤：不镜像自己发出的通知、常驻（ongoing）通知与空的 group summary；用户授予
  `NotificationListenerService` 权限后才采集。通知正文不进 NAS 日志；桌面只在本机内存中保留用于展示/回复。
- `notify-01.json` golden vector 固定两条消息的规范 CBOR；Go `core/notify` 与 TS `core-ts/src/notify.ts` 回放。

---

## 8. 存储转发语义（NAS 视角）

### 8.1 队列模型

NAS 保存信封（不是消息 body 明文），每设备一个**收件箱**：

```
inbox(recipient, msg_id, envelope_id, state, received_at, expires_at)
states: queued → delivered → acked
```

- 新信封：对每个 `recipients` 里的设备（空 = 全体成员）各插一条 `queued`（幂等：`(recipient, msg_id)` 唯一）。
- 设备上线 → NAS 按 `(sent_at_ms, msg_id)` 顺序下发 `queued` 的信封（先发后收的顺序不是必需的，接收端能重排）。
- 设备确认：底层 `DeliveredAck` → 该设备条目转 `delivered`（已收到并持久化）；应用层 `ClipAck` → 转 `acked`。信封保留到所有收件人 acked 或 TTL。
- **`EnvelopeAck`**：NAS 收到一个被其接受的信封后立刻回给发送方，表示"已持久化"（fsync 后）。发送方收到后才可以删除本地 outbox。**这是 store-and-forward 的握手核心：发送方不依赖接收方在线。**
- **epoch 窗口**：接收端在持有某个 `current` epoch 的 `knot_key` 后，拒收 `envelope.epoch < current-1` 的内容（`ERR_UNKNOWN_EPOCH`），保留 `current-1` 与
  `current` 供后续解密；迟到的 KeyGrant 对旧 epoch 只增加可解密能力，不回退 `current`。NAS 不持有 `knot_key`，只按发送者/收件人成员状态过滤。

### 8.2 TTL 与过期

| 类型 | 默认 TTL | 谁执行 |
|---|---|---|
| 剪贴板事件（ClipPut） | 7 天（config `queue.clip_ttl_ms`） | NAS：过期后从队列删除；接收端本地历史另有保留策略 |
| 文件投递（FileOffer / 块） | 直到所有收件人取走，或用户删除；`keep_seed=false` 时 24 h | NAS：到期清理 |
| 密钥轮换（KeyGrant） | 30 天 | NAS |
| Presence / Ping | 不存 | — |

- `ttl_ms=0` 表示用接收方/中队列的默认（不设"永不过期"，除非类型本身是"直到取走"）。
- 过期检查：NAS 每 60 s 扫一遍（不追求精确）。设备拿到过期信封 → 丢弃并回 `EnvelopeReject(expired)`。

### 8.3 幂等与去重

- 去重键 `(sender, msg_id)`（NAS 层，全局）；收到重复 → 回 `EnvelopeAck` 但不重复入队。
- 接收端去重键 `(origin, seq)`（`ClipPut`）与 `msg_id`（全部）。
- 接收端维护一个"已处理 msg_id"表，TTL ≥ 队列 TTL + 24 h。
- 重连后**不重发已在 NAS 确认**的信封；NAS 会重发 `queued` 的。

### 8.4 顺序

- 没有全局顺序。消息真实顺序靠 `(origin, seq)`（同一来源内单调）与本地 `created_at_ms` 排序。
- 同一来源的 seq 由来源设备在其自身存储里加锁递增（单进程 + SQLite 事务，见 [storage.md](./storage.md) §3）。
- 出现同一 origin 的 seq 回退（例如恢复旧备份）→ 接收端以 `msg_id` 去重，不覆盖已有历史。

### 8.5 拒收

`EnvelopeReject { 1: msg_id, 2: code u16, 3: reason tstr }`：`expired`、`not_member`、`too_large`、`unsupported_type`、`quota_exceeded`。

---

## 9. 版本与能力协商

### 9.1 版本

- 主版本（帧头 `version`，=1）**必须一致**，否则关连接。
- 次版本不进线格式：用 `capabilities` 位图做前向兼容。

### 9.2 能力位图（u64，`capabilities` 字段）

| bit | 名称 | 含义 |
|---|---|---|
| 0 | `TEXT` | 文本剪贴板 |
| 1 | `HTML` | HTML 剪贴板 |
| 2 | `IMAGE_PNG` | 图片（PNG 中转） |
| 3 | `FILE_DROP` | 文件投递 |
| 4 | `RELAY` | 支持经 NAS 中继（NAS 置位；两端也需置位才能用 relay） |
| 5 | `MANIFEST` | 支持 FileOffer 内联清单 |
| 6 | `LAZY_FILE` | 支持惰性粘贴（P2，spike 通过才置位） |
| 7 | `NOTIFY` | 通知镜像（P1） |
| 8 | `PIN` | 置顶片段（P2） |
| 9 | `SYNC` | 文件夹双向同步（P2） |
| 10 | `COMPRESS_ZSTD` | 块流 zstd |
| 63 | `EXPERIMENTAL` | 保留 |

- **降级协商**：发送方在发 `ClipPut` 前看收件人能力交集；不支持的 kind 就降级（HTML→text，图片→不发），并在 `degraded_from` 标明（design §7.2 原则 1）。
- 不认识的高位 → 忽略。
- 位图在 `Hello`/`HelloAck` 交换；`DevList` 的 `DeviceInfo.capabilities` 是每个设备的。

### 9.3 前向兼容规则

1. 新增字段只能加**新键**，不能改已有键含义。
2. 删除字段 = 标记废弃（保留键号，永不复用）。
3. 新增消息类型 → 无能力位时旧端回 `Error(ERR_UNSUPPORTED_TYPE)`，发送方优雅放弃。
4. 未知枚举值按 `Unknown` 处理，不进 fatal 分支。

---

## 10. 错误码

### 10.1 会话/握手错误（frame ERROR / HandshakeError）

| code | 名称 | 含义 |
|---|---|---|
| `0x0001` | `ERR_BAD_FRAME` | 帧头非法 / 超长 / 类型不符 |
| `0x0002` | `ERR_BAD_VERSION` | 主版本不一致 |
| `0x0003` | `ERR_BAD_SIG` | 握手签名验证失败 |
| `0x0004` | `ERR_DECRYPT` | AEAD 解密失败 |
| `0x0005` | `ERR_NOT_PAIRED` | 需要先配对 |
| `0x0006` | `ERR_REVOKED` | 设备已被移除 |
| `0x0007` | `ERR_TOO_MANY_CONNS` | 连接数超限 |
| `0x0008` | `ERR_RATE_LIMIT` | 冷却中 |
| `0x0009` | `ERR_TIMEOUT` | 握手/心跳超时 |
| `0x000A` | `ERR_INTERNAL` | 服务端内部错误 |
| `0x000B` | `ERR_UNSUPPORTED_TYPE` | 未知消息类型 |
| `0x000C` | `ERR_BAD_HS` | 握手字段不合法（如 WSS 缺 `eph_pub`、QUIC 多带 `eph_pub`） |

### 10.2 业务错误（信封内 / Control Error）

| code | 名称 | 含义 |
|---|---|---|
| `0x0100` | `ERR_UNKNOWN_EPOCH` | 没有这个 epoch 的 `knot_key`（先等 `KeyGrant`） |
| `0x0101` | `ERR_NOT_MEMBER` | 收件人不是成员 / 不是自己 |
| `0x0102` | `ERR_QUOTA` | 存储配额超限 |
| `0x0103` | `ERR_EXPIRED` | TTL 已过 |
| `0x0104` | `ERR_DUPLICATE` | 已处理过（非致命） |
| `0x0105` | `ERR_INVALID_CONTENT` | 内容校验失败（content_id 不符） |
| `0x0106` | `ERR_UNSUPPORTED_KIND` | 不支持的剪贴板类型 |
| `0x0107` | `ERR_TOO_LARGE` | 内联超过阈值 |
| `0x0108` | `ERR_TRANSFER_ABORT` | 传输被取消 |

---

## 11. 攻击面与元数据

| 攻击 | 防护 |
|---|---|
| 中间人（两条 TLS 拼起来） | 握手签名 + TLS exporter 通道绑定（§4.3） |
| 重放信封 | `msg_id` 去重 + `sent_at` 合理性窗口（±5 min；超窗不拒收，只降级为不自动应用） |
| 反射（把 C 的帧发给 C） | 方向标签进 AAD（§3.3）+ 方向密钥分离 |
| 伪造 sender | body 内签名（§5.1）；`origin` 必须 == 信封 `sender` |
| 恶意成员读别人的内容 | 做不到——`knot_key` 组内共享，见 [security.md](./security.md) §8 |
| 跨 knot 重放 | `knot_id` 进信封 AAD |
| 顺序攻击 / 删除（NAS 作恶） | 检测得到（seq 缺口），无法根除；审计日志 + 对端 ack 可见性 |
| 元数据 | NAS 见 §5.1 末尾；块数/块长度可见（可做 padding 但 P0 不做） |

**明文头字段的隐私预算**（NAS 可见）：

- `sender` / `recipients`：必须。这是"谁给谁"的必然暴露。
- `msg_id`：随机（UUIDv7 泄露时间到毫秒；可接受，因为 `sent_at` 本来就明文）。P1 可改随机 16 字节。
- `body_type`：暴露"剪贴板还是文件清单"这个粒度；可接受（设计信条说尽量少留）。
- **不暴露**：内容、文件名、文件大小、文本长度、图片分辨率。
- 块长度：`BLOB_CHUNK` 的 `chunk_len` 明摆在 QUIC 层（加密后可变长）。P0 不做固定长度填充；记为已知泄漏。

---

## 12. 示例（编码走查）

一条 `ClipPut`（文本 `"hello"`）的完整字节视图：

```
帧头       4E 43 54 4F  01  0002  0000  000000a4
payload    [24B nonce][密文 0x8f B][16B tag]        ← 会话层，k_c2s
  └ 解密后 SEALED = {1: 1, 2: Envelope_cbor}
Envelope_cbor (规范 CBOR)：
  {1: 1, 2: knot_id(16), 3: 3, 4: sender(16), 5: msg_id(16),
   6: 1766000000000, 7: 604800000, 8: [], 9: 16(0x10),
   10: nonce(24), 11: body_ct(≈ 250 B)}
     └ body_ct 解密 → {1: sig(64), 2: event_id, 3: origin, 4: seq,
                       5: created_at_ms, 6: content_id, 7: kind=0,
                       8: payload={1: "hello"}, 9: sensitive=false,
                       10: preview="hello", 11: mime="text/plain", ...}
```

- 信封的 `body_type` = 16 = `ClipPut`。
- NAS 只碰 `Envelope`，把 `Envelope_cbor` 原样入队；对 `hello` 一无所知。

---

## 13. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.1 | 2026-12-18 | 初稿：从 design.md §10 的占位草案展开到字段级；新增握手/配对/信封/存储转发/KeyGrant/错误码；`frame_type` 与 `body_type` 分层 |
| v0.2 | 2026-12-18 | 新增 §2.5 **WSS 绑定**（移动端，ADR-0019）：`binding_method`=0x02、WS 二进制消息 = 一帧；§4.2 Hello/HelloAck 新增 `eph_pub`（WSS 必需）；§4.3 transcript 加 `binding_method`、WSS 的 ikm 用 ephemeral X25519；新增 `ERR_BAD_HS`(0x000C) |
| v0.3 | 2026-12-18 | ADR-0020：**移动端加回 QUIC**（同一绑定 0x01 + TLS exporter，经 `quicbridge`）；§2.1 mDNS 发现覆盖移动端（Android `NsdManager`）；§2.5 WSS 降级为**回退绑定**（UDP 被封时用） |
| v0.4 | 2026-12-18 | ADR-0021：**admin web 发送**——WSS `/ws/v1` 也用于浏览器（解锁成 web 成员后）；§7.7 `DeviceInfo.platform` 增 `5 = web`；§2.5 标题改为「WSS 绑定：移动端回退 / admin web 发送」 |
| v0.5 | 2026-12-18 | 修正 §5.1 签名输入自引用：签名覆盖 `AAD_bytes ‖ nonce ‖ canonical_cbor(msg)`；不再写包含 `sig` 的 `body_plain` 或密文 |
| v0.6 | 2026-12-18 | §7.4 `ChunkRef` 对齐 transfer.md §4.1：改为五字段（含 `cid`），明确 manifest 是整数键 CBOR map；`cid` 采用 `necto/1/cid` 域分离定义 |
| v0.7 | 2026-12-18 | §7.9 固定 KeyGrant：`key_material` 为 `{1:epoch, 2:key}` 数组；AAD 明确 `knot_id ‖ epoch(BE) ‖ grant_to ‖ kem`，去掉重复的 recipient.device_id |
| v0.8 | 2026-12-18 | §7.3 明确 `ClipFetchResult.found=false` 时 payload 为 null、found=true 时 inline content_id 校验 |
| v0.9 | 2026-12-18 | §4.6 配对 transcript 增补 `C.x_pub` / `T.x_pub`（见 security.md §4.3）：否则中间人可替换 X25519 公钥而 confirm 签名仍有效 |
| v0.10 | 2026-12-18 | §4.6 定义 `wrap_C` 字节布局：规范 CBOR `{1:epoch,2:nonce,3:ct,4:key_epochs,5:issued_at_ms}`；AAD=`knot_id‖epoch(BE)‖C.device_id‖T.device_id`；AEAD plaintext=key_material |
| v0.11 | 2026-12-18 | §7.9/§7.11 定义 `KeyAck.grant_id = BLAKE3("necto/1/keygrant-id" ‖ canonical KeyGrant)[0..16]`（16 字节派生值） |
| v0.12 | 2026-12-18 | 补齐首次接入握手：§4.2 Hello 增 `id_pub`（字段 8）、HelloAck 增 `id_pub`（字段 9），未配对成员可凭 Hello 公钥验证 Auth，`needs_pairing=true` 会话只允许 Pair*/DevList Control；§4.6 明确 Pair* 走 Control、邀请默认/最长 5 分钟、一次性 token 与握手 peer 绑定 |
| v0.13 | 2026-12-18 | §7.11 定义 P1 `KeyRotate` / `Revoke` Control 字段、reason 枚举与 epoch=previous+1；明确 KeyGrant 仍是唯一密钥载体、撤销的接收处理与旧 epoch 保留 |
| v0.14 | 2026-12-18 | §4.6 定稿配对 QR URI 的字段编码（base32/base64url 无 padding、默认 `w=8080`、`fp` 8 字节 hex）与严格解析/重复参数拒绝规则 |
| v0.15 | 2026-12-18 | 修正 §2.5 的 WebSocket 子协议 token：`necto/1` 含 `/`，不符合 RFC 6455 token 语法且被浏览器 WebSocket API 拒绝，改为 `necto.v1`；Go hub 同时接受旧 `necto/1` 作为迁移兼容 |
