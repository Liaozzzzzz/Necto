# necto/1 协议与传输

> 适用版本：`0.1.0-dev.1`。本文以 Go 核心、`packages/core-ts` 与 `tests/vectors` 的共同实现为准；只记录代码当前支持或明确保留的协议面。安全属性见 [security.md](./security.md)，内容/文件流程见 [clipboard.md](./clipboard.md) 与 [transfer.md](./transfer.md)。

## 1. 版本与标识

协议 major 版本为 1；以下版本字段目前都固定为 1，不做多版本协商：

- 帧版本、SEALED 版本、信封版本、Manifest 版本；
- 配对二维码参数 `v=1`；
- 握手 Hello 的版本范围必须包含 1，服务器 `chosen_version` 固定为 1。

软件版本（`core/version`，当前 `0.1.0-dev.1`）与协议版本无关。

标识：

| 标识                        | 长度    | 定义                                                                                              |
| --------------------------- | ------- | ------------------------------------------------------------------------------------------------- |
| `device_id`                 | 16 字节 | `BLAKE3("necto/1/device" ‖ ed25519_pub)[0:16]`                                                    |
| 设备视觉指纹                | 8 字节  | `BLAKE3(ed25519_pub)[0:8]`，仅展示/发现提示                                                       |
| `group_id`                  | 16 字节 | 随机生成；本地组与共享组都适用                                                                    |
| `origin_id` / `transfer_id` | 16 字节 | 随机生成                                                                                          |
| `msg_id`                    | 16 字节 | UUIDv7，每个信封/组内 copy 独立                                                                   |
| `content_id`                | 32 字节 | `BLAKE3("necto/1/content" ‖ kind ‖ 0x00 ‖ payload)`；剪贴板内容原样参与哈希，不 trim/不归一化行尾 |
| `cid`                       | 32 字节 | `BLAKE3("necto/1/cid" ‖ LE32(plain_len) ‖ encoded_chunk)`                                         |
| `chunk_id`                  | 32 字节 | `BLAKE3(ciphertext)`，CAS 地址                                                                    |
| `blob_id`                   | 32 字节 | `BLAKE3(plaintext)`，完整文件明文哈希                                                             |
| `manifest_id`               | 32 字节 | `BLAKE3(canonical_manifest_cbor)`                                                                 |

注意：`FileOffer.content_id` 当前放的是整个文件明文的 BlobID，不是剪贴板的 `ContentID`；不要混用两套内容标识。

## 2. 密钥层级

- **设备身份**：Ed25519 签名密钥 + 独立的 X25519 密钥交换密钥；X25519 不从 Ed25519 seed 派生。
- **组密钥 `group_key[epoch]`**：随机 32 字节，每个组独立。共享组轮换产生新随机密钥；本地组固定 epoch 1。
- **信封密钥**：`k_env = HKDF-Expand-SHA256(group_key, "necto/1/env", 32)`，配 24 字节随机 nonce 使用 XChaCha20-Poly1305。
- **块密钥**：`k_chunk = HKDF-Expand-SHA256(group_key, "necto/1/chunk" ‖ cid, 32)`，块加密使用全零 nonce。
- **配对包装密钥**：`k_wrap = HKDF-SHA256(salt=空, IKM=X25519(C_static, T_static), info="necto/1/wrap" ‖ group_id ‖ epoch_BE32 ‖ recipient.device_id, 32)`。PairWrap 使用双方静态 X25519，没有前向保密。
- **KeyGrant 包装**：每份授权使用新的临时 X25519 密钥对；同一 `k_wrap` 形式以 `grant_to` 为 recipient，AAD 为 `group_id ‖ epoch_BE32 ‖ grant_to ‖ KEM`。服务器没有收件人私钥，不能解开 `key_material`。
- **会话密钥**：`PRK = HKDF-Extract-SHA256(salt=transcript, IKM=exporter 或临时 X25519 共享密钥)`；`k_c2s` 与 `k_s2c` 分别用 `"necto/1/session/c2s"`/`s2c` 加双方 nonce 派生。会话密钥每连接生成，关闭时清零。

`core/crypto` 还定义 `DeriveManifestKey` 与 `DeriveMetaKey`，但目前没有调用方；Manifest 直接作为信封消息体的一部分被加密，没有独立的内容密钥。

## 3. 规范 CBOR

数据模型使用 `core/codec` 的规范 CBOR 子集：

- 只允许无符号整数键（1..255），严格升序，整数最短编码，UTF-8 文本，定长数组/字节串/映射；
- 拒绝浮点、tag、bignum、不定长、重复键、尾随字节；
- 嵌套深度上限 32；
- 未知字段保留，具体类型解码器可以忽略自己不用或未来才认识的键。

Go 与 TS 共用 `tests/vectors` 中的字节级向量。任何字段或派生公式改动都必须同时改 Go、TS 与向量。

## 4. 帧与 SEALED 层

帧头固定 13 字节：

```text
magic "NCTO" (4) | version u8=1 | type BE16 | flags BE16 | payload_len BE32
```

- 单帧 payload 最大 1 MiB；
- 解码器必须恰好消费一个完整帧，多出/缺少字节都报错；
- 只允许 `ACK_REQ=0x0002` 标志；`MORE=0x0001` 与其他位拒绝。当前发送路径没有设置 `ACK_REQ` 的生产者，实际 flags 为 0。

帧类型：`HANDSHAKE(1)`、`SEALED(2)`、`BLOB_CHUNK(3)`、`RELAY_OPEN(4)`、`RELAY_OPENED(5)`、`PING(6)`、`PONG(7)`、`CLOSE(8)`、`ERROR(9，保留未用)`、`RELAY_DATA(10)`。未知帧类型在读取循环中会被跳过。

SEALED 帧的 payload 为：

```text
nonce(24) || XChaCha20-Poly1305(ciphertext || tag)
```

AEAD 的 AAD 是完整 13 字节帧头（含最终密文长度）再加一个方向字节：客户端→服务器 `0x00`，服务器→客户端 `0x01`。方向绑定防止把一方向密文反射到另一方向。

`Message` 包装（CBOR `{1:kind, 2:payload}`）当前 kind：

- `1 Envelope`：内容层信封；
- `2 Control`：控制消息；
- `3 KeyGrant`：直接密封的密钥授权。

`BLOB_CHUNK` 也经过会话层加密，但解密后是 `ChunkFrame`，不是 `Message`。未知非零 kind 会被保留并由调用方忽略。

## 5. 信封

完整 CBOR 字段：

| 字段 | 含义                                                             |
| ---- | ---------------------------------------------------------------- |
| 1    | 版本 = 1                                                         |
| 2    | `group_id`                                                       |
| 3    | `epoch`                                                          |
| 4    | `sender`（设备 ID）                                              |
| 5    | `msg_id`                                                         |
| 6    | `sent_at_ms`                                                     |
| 7    | `ttl_ms`                                                         |
| 8    | `recipients`（设备 ID 数组；空数组表示组内所有其他 active 成员） |
| 9    | `body_type`（`protocol.MessageType`）                            |
| 10   | nonce（24 字节）                                                 |
| 11   | body（密文 + 16 字节 tag）                                       |
| 12   | 可选 `thread_id`，16 字节，仅队列分组提示                        |
| 13   | 可选 `backlog`，布尔                                             |

- `AAD_bytes = canonical_cbor({1..9})`。
- `body` 解密后是 `{1:sig, 2:msg}`；`msg` 是 body 类型的规范 CBOR。
- 签名输入为 `"necto/1/env" ‖ AAD_bytes ‖ nonce ‖ canonical_cbor(msg)`，不签名字段 11 的密文，也不签 `sig` 本身。
- AEAD 覆盖密文且认证字段 1..9。
- 字段 12/13 是**不认证的明文提示**：中继可以增删或改动；它们不能用于授权、完整性判断或改变应用语义以外的安全决定。`thread_id` 只用于队列合并；`backlog` 只用于提醒接收端执行重连补同步策略。
- `body_type` 与 Control 类型必须属于协议已知集合，未知业务类型会被拒绝；不能依赖“未知类型被忽略”来发送新业务。

## 6. 消息类型

`core/protocol` 的 `MessageType` 完整集合如下。`Known()` 决定协议是否接受；已退休类型保留常量用于诊断。

| 编号        | 名称                                              | 当前用途 / 备注                                                                            |
| ----------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 0001–0004   | Hello / HelloAck / Auth / AuthOk                  | 仅 `MessageType` 常量保留；握手实际用独立的 `HandshakeMsg.kind=1..4` 和 `TypeHandshake` 帧 |
| 0005–0008   | PairHello / PairAccept / PairConfirm / PairReject | 共享组与局域网配对                                                                         |
| 0009        | Bye                                               | 控制面关闭                                                                                 |
| 000A / 000B | PairRequest / PairOffer                           | 局域网发现后请求公开一次性邀请；不替代 SAS 配对                                            |
| 0010        | ClipPut                                           | 剪贴板内容信封                                                                             |
| 0011        | ClipAck                                           | 接收端逐项应用结果，回给发起设备                                                           |
| 0012 / 0013 | ClipFetch / ClipFetchResult                       | 未实现业务调用方                                                                           |
| 0014        | ChunkFetch                                        | 拉取文件块（控制消息）                                                                     |
| 001A / 001B | EnvelopeAck / EnvelopeReject                      | 服务器队列接收/拒绝                                                                        |
| 0020 / 0021 | FileOffer / FileAccept                            | 文件投递                                                                                   |
| 0022        | FileChunk                                         | 保留名；实际块走 `BLOB_CHUNK`/`ChunkFrame`                                                 |
| 0023 / 0024 | FileDone / FileCancel                             | 文件完成 / 取消                                                                            |
| 0030        | DevList                                           | 成员/在线列表                                                                              |
| 0031 / 0032 | Ping / Pong                                       | 直连/控制面保活                                                                            |
| 0033        | Presence                                          | 未实现业务调用方                                                                           |
| 0034        | DeliveredAck                                      | 队列收件人已取件，不表示已应用                                                             |
| 0040        | Error                                             | 控制面错误                                                                                 |
| 0050        | KeyGrant                                          | 常量保留；实际 KeyGrant 是 `SEALED kind=3`，不是 Control                                   |
| 0051 / 0052 | KeyRotate / Revoke                                | 轮换/撤销；本地组退出也使用经组密钥加密的 Revoke 信封                                      |
| 0053        | KeyAck                                            | 收到并安装 KeyGrant 后的确认                                                               |
| 0054 / 0055 | MemberAdmit / MemberProfile                       | 服务器成员准入 / 成员自报资料                                                              |
| 0060 / 0061 | ClipPin / ClipDelete                              | 多组协议退休，`Known()` 拒绝                                                               |
| 0062        | ItemState                                         | item 级 pin/unpin/delete（read 预留）                                                      |
| 0070 / 0071 | ManifestExch / SyncConflict                       | 未实现业务调用方                                                                           |
| 0080 / 0081 | NotifyPut / NotifyReply                           | 通知镜像                                                                                   |
| 0090        | FolderDelete                                      | 文件夹删除墓碑                                                                             |
| 00A0        | PeerPolicy                                        | 每设备内容权限掩码                                                                         |

信封体内承载的业务包括 `ClipPut/ClipAck`、`FileOffer/FileAccept/FileDone/FileCancel`、`ItemState`、`NotifyPut/NotifyReply`、`FolderDelete`、`PeerPolicy` 等；`Pair*`、`DevList`、`KeyRotate`、`KeyAck`、`MemberAdmit/MemberProfile`、`EnvelopeAck/Reject`、`ChunkFetch`、`Ping/Pong`、`DeliveredAck` 等作为控制消息交换。`Revoke` 在共享组撤销时是控制消息，在本地组退出时是旧组密钥加密的信封（§10）。具体处理以各服务的 dispatch 为准，本文不把未接线的消息当作可用能力。

## 7. 连接握手

所有连接先发送明文 `TypeHandshake` 帧，内容为 `{1:kind, 2:body}`（`kind=1..4` 分别 Hello/HelloAck/Auth/AuthOk，5 为 HandshakeError）。握手消息不是 Envelope。

`transcript = BLAKE3("necto/1/hs" ‖ method ‖ "C" ‖ Hello ‖ "S" ‖ HelloAck ‖ "B" ‖ bindingData)`。两种绑定：

- **QUIC 绑定（method=1）**：Hello/HelloAck 的 `eph_pub` 必须为空；`bindingData` 是 TLS 1.3 exporter `"necto/1/bind"` 的 32 字节输出，并作为会话 IKM。
- **WSS 绑定（method=2）**：双方必须带 32 字节 `eph_pub`；`bindingData` 固定为 32 个零，实际 IKM 是临时 X25519 共享密钥。

身份验证：

- Hello 可带设备公钥 `id_pub`。已知成员可由服务器从成员表查询公钥；首次接入/未配对会话需要 `id_pub`。
- Auth 与 AuthOk 各自用 Ed25519 对 transcript 签名。客户端验证服务器身份（pin 已知成员公钥或首次配对的预期身份）；服务器验证客户端公钥与 `device_id` 的绑定。
- `HelloAck` 的 `session_id` 与 `key_epoch` 当前不包含在签名 transcript 中；`session_id` 未被后续状态使用，`key_epoch` 不能当作端到端认证的密钥版本。
- `needs_pairing=true` 时，只允许 PairHello/PairAccept/PairConfirm/PairReject/PairRequest/PairOffer/DevList 控制消息；不能发送业务信封或 KeyGrant。

QUIC 使用自签 TLS 1.3 证书，客户端不验证 TLS 证书，而由应用层握手验证身份并绑定 exporter。WSS 使用 `Sec-WebSocket-Protocol: necto.v1`（兼容旧 `necto/1`）；一条二进制 WebSocket 消息对应一个完整帧。

## 8. 网络路径与服务端队列

- 共享组客户端连接服务器时，优先尝试 `hub.quic_url`（默认连接尝试 2 秒），失败后回退到 `hub.url` 的 WSS `/ws/v1`。
- 服务器对 QUIC 使用普通 ALPN `necto/1`，对客户端间中继使用 ALPN `necto/1-relay`。普通 QUIC 与 WSS 最终复用同一套成员/会话/队列/配对逻辑。
- 房间/中继：请求设备与监听设备先分别与服务器完成外层握手，再以 `RELAY_OPEN/RELAY_OPENED` 配对；`RELAY_DATA` 携带完整的内层帧，内层再跑一次 BindingWSS 形式的设备到设备握手与临时 X25519。当前一条 relay 连接只承载一条电路，没有多路复用。
- 服务器队列持久保存信封，默认 TTL 7 天；`EnvelopeAck` 只确认已入队，`DeliveredAck` 只确认收件人已取件，**不表示内容已应用**。应用级结果由 `ClipAck` 单独返回。
- 服务器按信封 `(sender, msg_id)` 幂等；重复入队会返回原记录。接收者在订阅批次中取件，确认后继续下一批。
- 发送端有本地 outbox；连接/重连后会重发尚未结清的行。局域网直投可以结清 deliveries，随后无需再上传服务器。
- 会话重连会重新握手并生成新 nonce 与会话密钥，不使用应用层会话票据；同一 `device_id` 在服务器上可以同时有多条已认证连接。

## 9. 配对

### 9.1 二维码与一次性邀请

`necto://pair` 必需参数：

- `v=1`
- `knot`：无 padding 小写 base32 的 16 字节 group_id（参数名是历史保留字）
- `inv`：base32 的邀请方 device_id
- `t`：无 padding base64url 的 32 字节 join token
- `exp`：Unix 毫秒到期时间

可选参数：

- `h`：host:port，`w`：Web/WSS 端口（缺省 8080），`q`：QUIC 端口，`fp`：8 字节邀请方指纹；
- `hub`（`ws://`/`wss://`）、`hq`（`quic://host:port`）、`hd`（base32 hub device_id）、`hp`（base64url hub Ed25519 公钥）。

无任何 hub 字段或使用旧保留 URL `ws://local-group.invalid:9/ws/v1` 的邀请视为本地组邀请；有 hub 身份的 LAN 邀请可在离线时先配对，之后由邀请方排队 `MemberAdmit` 把新设备加入共享组。邀请只保存 `BLAKE3(token)`；token 错误不消耗邀请，合法 `PairHello` 在发送 `PairAccept` 前原子消耗邀请；TTL 默认且最大为 5 分钟，到期后不可用。重新生成邀请会废止旧邀请和旧待确认状态。

### 9.2 配对消息与 SAS

流程（T=邀请方，C=候选设备）：

1. C 发 `PairHello{token, device_id, id_pub, x_pub, nonce[,name,platform]}`；T 校验 token、绑定与公钥。
2. T 回 `PairAccept{id_pub, x_pub, nonce, confirm_T, wrap_C[,name,platform]}`；`confirm_T` 是对 transcript 的 Ed25519 签名，`wrap_C` 用静态 X25519 包装组密钥及相关 epoch。
3. 用户比对 6 位 SAS。
4. C 发 `PairConfirm{confirm_C, ack=true}`。

`transcript = BLAKE3("necto/1/pair" ‖ group_id ‖ C/T 设备 ID 与 Ed/X 公钥 ‖ nonceC ‖ nonceS ‖ token_hash)`；`SAS = BE32(BLAKE3("necto/1/sas" ‖ transcript)[0:4]) % 1_000_000`，为 6 位十进制数。名称/平台是展示提示，不进入 transcript。协议提供 SAS 计算，但“要求用户比对后再确认”依赖调用方传的 SAS 回调/UI；CLI 的编程接口允许不提供回调，不能把协议本身当作强制人工校验。

### 9.3 共享组、bootstrap 与成员准入

- 空设备网络可在服务器侧用 `necto pair bootstrap` 生成首台设备的邀请：临时创建一个 `Hub bootstrap` 身份与随机组密钥，配对结束后删除临时成员与密钥；服务器本身不成为普通群成员。
- 普通邀请由已连接的共享组成员生成，二维码包含当前共享组 epoch 密钥。候选先以 `needs_pairing` 接入服务器，PairHello/PairConfirm 由服务器中继给在线可信成员，PairAccept 中继回候选。
- 配对完成后的设备由邀请方持久排队 `MemberAdmit`，服务器离线时也在局域网先工作，服务器恢复后补发。`MemberAdmit` 校验 `device_id` 由 `id_pub` 派生、公钥长度等，并可重新启用同密钥/同组的已撤销成员；服务器不验证邀请 token/SAS，只要求发送者是已认证 active 成员。
- 本地组固定两台设备，确认第二台后永久关闭加入。邀请阶段是 `pending`，不进入 active 组，超时后删除组与密钥。局域网点击附近设备产生的 `PairRequest` 只新建本地组，不会自动加入已有共享组。

## 10. KeyGrant、轮换与撤销

- **KeyGrant** 直接作为 `SEALED kind=3` 发给接收人，不套 Envelope；服务器只存/转密文，不掌握组密钥。授权可含多个 epoch 的 `key_material`。
- **KeyAck** 在接收人解开并安装密钥后发送；服务器凭 `recipient`、`epoch`、`grant_id` 记录接受，并持久回送 KeyAck 收据。`grant_id = BLAKE3("necto/1/keygrant-id" ‖ canonical_grant)[0:16]`。授权方按 grant_id/epoch 跟踪并重试。
- **轮换**：共享组当前实现要求设备已连接且 DevList 已同步；生成新的随机 epoch 密钥、先安装、再向除自己外的成员逐份生成/发送 KeyGrant，并发布 KeyRotate；撤销时再发 Revoke。服务器校验 group 与 next-epoch（必须为当前 +1）后推进 epoch、驱逐被撤销设备。
- 任意已认证 active 成员都可以发起轮换、撤销或成员准入；当前没有“只有管理员/邀请人才可执行”的协议角色。客户端 UI 的确认是产品层保护，不是服务器授权模型。
- 本地组不轮换，只使用 epoch 1；退出本地组时用旧组密钥加密发送 `Revoke` 信封，对端收到后删除该组。网络/服务器撤销只影响该共享组，不影响本机监听和其他本地组。

## 11. 能力与兼容策略

能力位：

`Text(0)`, `HTML(1)`, `ImagePNG(2)`, `FileDrop(3)`, `Relay(4)`, `Manifest(5)`, `LazyFile(6)`, `Notify(7)`, `Pin(8)`, `Sync(9)`, `CompressZstd(10)`, `ContentPolicy(11)`, `Experimental(63)`。

- 能力位只做广告，当前握手不做交集/降级协商；明确产生限制的只有 relay 需要 `CapRelay`、文件夹收件人筛选需要 `CapSync` 等少数路径。`CompressZstd` 虽定义，Manifest/接收端明确拒绝 `compress != none`，压缩未实现。
- 服务器默认声明 Text/HTML/ImagePNG/FileDrop/Manifest/Relay/Notify/Sync/ContentPolicy；LAN 对端另外声明 LazyFile。
- 兼容规则：未知 CBOR 键保留；未知帧类型和未知 SEALED kind 忽略；未知业务 `Envelope.body_type`/Control 类型被拒绝。Hello/HelloAck 的 `id_pub` 等新字段仅在需要时编码，旧字段为空仍编码 `null`。
- Go 与 TS 的派生、帧、信封、握手、KeyGrant、PairWrap、向量的实现一致；TS 只实现当前移动端/浏览器发送所需的协议子集，没有 Go 侧全部消息常量/业务分发（例如缺少 FileChunk、Presence、ManifestExch、SyncConflict、FolderDelete）。新增 Go 侧协议能力时不能假定 TS 自动支持。

## 12. 保留/未实现协议面

- `ClipFetch/ClipFetchResult`、`FileChunk`、`Presence`、`ManifestExch`、`SyncConflict`：没有当前业务调用方。
- `ClipPin/ClipDelete`：已由 ItemState 取代，`Known()` 拒绝。
- `KeyGrant` 的 MessageType 常量不用于 Control；实际只走 SealedKind=3。
- `TypeError`、`FlagAckReq`、`FlagMore` 只有定义/校验，没有当前生产者；实际 frames flags=0。
- `AuthOk.session_id` 生成但未签名、未用于会话/重连；`session_id` 不是可依赖的会话恢复凭据。
- `DeriveManifestKey`/`DeriveMetaKey` 未接线；压缩标志未实现。
- Envelope 的 `thread_id`/`backlog` 不是认证字段，不能承担安全决策。

## 13. 实现索引

- 常量、平台/内容类别：`core/protocol/`
- 编码、ID：`core/codec/`、`core/ids/`
- 密码学、身份：`core/crypto/`、`core/identity/`
- 帧、SEALED、Message/Control：`core/frame/`、`core/session/`
- 信封：`core/envelope/`
- 握手：`core/handshake/`
- 配对、二维码、PairWrap：`core/pairing/`
- 密钥分发/轮换：`core/keygrant/`、`core/rotation/`、`core/service/rotate.go`
- 传输：`core/quic/`、`core/wss/`、`core/discovery/`
- TS 实现与向量：`packages/core-ts/`、`tests/vectors/`
