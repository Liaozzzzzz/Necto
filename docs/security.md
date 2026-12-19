# 安全与密钥设计

> 配套：[design.md](../design.md) §9、[protocol.md](./protocol.md) §4/§5/§7.9、[decisions.md](./decisions.md) ADR-0007。
> 本文把"加密"从一个动作拆成**密钥层级 + 生命周期 + 平台存储**三件事。

---

## 1. 符号与密钥

| 名称 | 算法 | 长度 | 生命周期 | 存在哪 |
|---|---|---|---|---|
| `id_priv` / `id_pub` | Ed25519 | 32 / 32 | 设备终身 | `keys.db` 密文（KEK 在 OS keystore），见 §5.4 |
| `id_x_priv` / `id_x_pub` | X25519 | 32 / 32 | 设备终身 | `keys.db` 密文（独立密钥，非 Ed25519 派生） |
| `knot_key[epoch]` | 随机 | 32 | 一个 epoch | 本地加密的 `keys.db` |
| `k_env[epoch]` | HKDF-SHA256 | 32 | 引擎内内存 | 不落盘（每次派生） |
| `k_chunk[epoch]` | HKDF-SHA256 | 32 | 同上 | 同上 |
| `k_manifest[epoch]` | HKDF-SHA256 | 32 | 同上 | 同上 |
| TLS exporter | TLS 1.3 | 32 | 每连接 | 内存 |
| `k_c2s` / `k_s2c` | HKDF-SHA256 | 32 | 每连接 | 内存 |
| `k_wrap` | HKDF-SHA256 | 32 | 每次 KeyGrant | 内存 |

> **只改一个地方让所有子密钥变化**：`knot_key` 是唯一的根。删除设备就换 `knot_key`。

### 1.1 设备身份生成（首启）

```
seed      = crypto/rand(32)               // 一次
id_priv   = Ed25519(seed)                 // 32 字节种子 → 32 字节公钥 id_pub
x_seed    = crypto/rand(32)               // 独立随机，不混用同一密钥做两种算法
id_x_priv = X25519(x_seed)                // → id_x_pub
device_id = BLAKE3("necto/1/device" ‖ id_pub)[0..16]
```

- 两个私钥独立生成（不用 Ed25519 种子去派生 X25519——那是 XEdDSA，实现麻烦且容易在这里出安全 bug）。`keys.db` 里存两个条目。
- `device_id` **不是**用于"证明身份"的凭据（任何人可宣称任何 id）；身份证明靠握手签名。
- 启动时校验：本地 `id_pub` 的 `device_id` 是否 == 记录值，不一致 → 视为恢复的备份来了另一台机器，要求重新配对（不静默覆盖）。

### 1.2 子密钥派生

```
k_env[epoch]      = HKDF-Expand(knot_key[epoch], "necto/1/env",       32)
k_manifest[epoch] = HKDF-Expand(knot_key[epoch], "necto/1/manifest",  32)
k_meta            = HKDF-Expand(knot_key[epoch], "necto/1/meta",      32)
chunk_key(cid)    = HKDF-Expand(knot_key[epoch], "necto/1/chunk" ‖ cid, 32)   // cid = BLAKE3(明文块)
```

- 每次用到从 `knot_key` 现派生，缓存只在内存；用完 `clear(buf)` 清零（Go 1.21+ 内建 `clear`；不要转成 `string`——`string` 不可清零）。
- 字符串域分离（"necto/1/…"）不是装饰：**不写它**，你会在不知道的地方得到密钥复用。

---

## 2. 三层加密

```
┌───────────────────────────────────────────────────────────────┐
│ 应用内容（ClipPut body, manifest, chunk plaintext）             │
│        ▲ 加密：k_env / k_manifest / k_chunk  ← 来自 knot_key    │
│        │     只有 knot 成员有 knot_key，NAS 没有                │
├───────────────────────────────────────────────────────────────┤
│ 内容层 Envelope（明文头 + 密文 body）                            │  ← 可被 NAS 存储/转发
├───────────────────────────────────────────────────────────────┤
│ 会话层 SEALED（AEAD，k_c2s / k_s2c）                            │  ← 每连接
├───────────────────────────────────────────────────────────────┤
│ QUIC / TLS 1.3（证书自签，不信任；仅作链路保护 + exporter 绑定） │
└───────────────────────────────────────────────────────────────┘
```

**为什么有两层而不是一层**（ADR-0007）：

- 会话层解决"这条连接上的对端是不是我以为的那个设备、有没有被改"。
- 内容层解决"这东西在 NAS 磁盘上躺 7 天，NAS 也读不懂"。
- **TLS 不是安全边界**：证书是自签的、每次都变，只提供加密通道。对端认证 + 通道绑定在握手（[protocol.md](./protocol.md) §4.3）。

### 2.1 各层 AAD 汇总

| 层 | 密钥 | nonce | AAD |
|---|---|---|---|
| 会话帧 | `k_c2s` / `k_s2c` | 24 B 随机 | 帧头 13 B ‖ 方向 1 B |
| 信封 body | `k_env[epoch]` | 24 B 随机 | `canonical_cbor({1..9})` |
| 块 | `k_chunk[cid]` | **固定全 0** | `transfer_id ‖ index(LE8) ‖ offset(LE8) ‖ chunk_len(LE4)` |
| 清单 | `k_manifest[epoch]` | 24 B 随机 | `knot_id ‖ epoch ‖ "manifest"` |
| KeyGrant | `k_wrap` | 24 B 随机 | `knot_id ‖ epoch ‖ grant_to ‖ kem` |

> **块用固定 nonce 是安全的**，因为每个块明文对应**唯一的密钥**（密钥由明文哈希派生，见 [transfer.md](./transfer.md) §3）。用随机 nonce 反而会让同一块两次加密得到不同密文，去重就废了。这是一个必须写进代码注释的"看起来像错但没错"的地方。

---

## 3. 握手：谁证明什么

详见 [protocol.md](./protocol.md) §4。这里只列安全属性：

| 属性 | 由什么保证 |
|---|---|
| 对端确实是 `device_id` 对应的设备 | `Auth.sig` 用 `id_priv` 签 `transcript_hash` |
| 这条连接就是我签的那条（防两条 TLS 拼接） | **QUIC**：`transcript_hash` 含 `TLS-Exporter("necto/1/bind")`；**WSS**：没有 exporter，改用 ephemeral X25519（见下）——MITM 仍可作 relay，见 §8.2 |
| 双向认证（不是只有服务端被验） | C 和 S 都签同一 transcript；S 的 `AuthOk` 必须验 |
| 不泄露可被重放的凭据 | 整个握手是签名、无长期静态密钥直接传输；`nonce_c`/`nonce_s` 每连接随机 |
| 重放旧握手 | exporter / `eph_pub` 与 nonce 每连接随机 → transcript 不同 → 签名不可复用 |
| 时钟不影响安全 | `server_time_ms` 只用于 UI |

**首次接入（v0.12）**：成员表里还没有 C 时，S 的信任锚不是本地成员表，而是即将在 PairAccept 中出现的 `confirm_T`。为此
Hello 可以带 C 的 `id_pub`，S 用它验证 Auth 是否证明持有该密钥；HelloAck 在 `needs_pairing=true` 时回 S 的 `id_pub`，C 验证
AuthOk 后再要求 PairAccept 的 `id_pub` 等于邀请里的 T device_id 且 `confirm_T` 验签通过。PairHello 还必须匹配握手的
peer 公钥，邀请 token 一次性、最长 5 分钟，未完成配对前会话只放行 Pair*/DevList Control。因此“先完成一个只到 needs_pairing
的握手”本身不会授予成员身份或 `knot_key`。

**拒绝**：签名错 → 关连接、记 `bad_sig_count`；同一源 IP 60 s 内 ≥10 次 → 冷却 60 s（NAS 侧内存计数）。

**两种传输绑定的安全差异（v0.5）**：桌面 / NAS / CLI / **移动端**都走 QUIC（移动端经 `quicbridge`），握手 transcript 含 TLS exporter 做**通道绑定**；**只有 WSS 回退**（`wss://<nas>/ws/v1`，UDP 被封时）拿不到 exporter，所以 Hello / HelloAck 带 ephemeral X25519 做 DH 作为会话密钥 ikm（transcript 里 `binding_method=0x02`，`binding_data` 为 0）。在 WSS 回退路径上，主动网络中间人可把两条 TLS 连接拼起来当 relay：它能解会话层，**解不开内容层**（`knot_key` 不在链路上）；这是 §8.2 里已接受的"恶意 relay"级别风险。内容被篡改、伪造 sender 依然由内容层签名与 AEAD 保证。**移动端 QUIC 主路径与桌面同级**（有 exporter 绑定）。

**NAS relay 的双层绑定（M5）**：外层每条 `necto/1-relay` QUIC 连接仍用 exporter 绑定并认证到 NAS（确认调用者是谁、RELAY 能力位与活动成员）；由于两个设备之间没有共享 TLS exporter，relay 内层握手复用 `binding_method=0x02`（ephemeral X25519 + 双方长期 Ed25519 签名）来做端到端认证与密钥派生，`RELAY_DATA` 里随后才是内层 `SEALED` 帧。被入侵的 NAS 只能看到外层身份/流量元数据并盲转发内层密文，既不能拼接两条外层 TLS/QUIC 连接冒充内层对端，也解不开信封 body；它仍可拒绝服务、限速、按大小/时间做流量分析。

**为什么不用 Noise**：Noise 很香，但 QUIC 已经在跑自己的握手；我们要的是"在 QUIC 上再绑一层身份"，自组 4 条消息比把 Noise 塞进 QUIC 的 crypto stream 简单，且同样可验证。**代价**：自组协议没人审计过——它被限制在很窄的范围内（Ed25519 验签 + HKDF + exporter），评审时只看 §4.3 的 5 行。

---

## 4. 配对（信任引入）

### 4.1 三种入口

| 入口 | 适用 | 防 MITM 的凭据 | TTL |
|---|---|---|---|
| **二维码**（主路径） | 有相机（手机） | `join_token`（256 位，一次性） + QR 里的 `h=` 主机 | 5 min |
| **SAS 6 位** | 没相机（NAS 无屏 / 命令行） | 6 位数字，**双方确认** | 5 min |
| **NAS 本地管理台**（`necto pair` 在 NAS 上跑） | 首次接入 NAS | 同上 | 5 min |

**永远不允许 "新设备自己扫码就连上"**：配对总是由**已信任的一方**发起（生成二维码 / 打印 SAS）。见 design.md §9.4 最后一行。

**首次运行引导（P0 补充）**：空 hub 还没有任何可信设备可发起邀请。NAS 本机运行 `necto pair bootstrap` 会创建一个名为 `Hub bootstrap` 的临时成员、临时 knot_key 和一次性邀请；候选设备用标准 PairHello/Accept/Confirm 流程加入后，CLI 等 NAS 成员表出现新成员，随即删除临时成员，并从 **NAS 的 keys.db** 删除该临时 knot_key。正常配对后常驻 NAS 仍不持有 knot_key。若 bootstrap 中断，再次运行会清掉遗留的 `Hub bootstrap` 行与旧临时 key（仅在没有真实成员时）。这个命令只应在 NAS 本机、空 hub 上运行。

### 4.2 QR 内容（`necto://pair?...`）

```
necto://pair?v=1
  &knot=<KnotId 的 base32>
  &inv=<inviter DeviceId 的 base32>
  &t=<join_token 的 base64url>
  &exp=<unix 毫秒>
  &h=<host:port>            // 可选：inviter 不可直连时指向 NAS
  &w=<web_port>             // 可选：NAS 的 Web/WSS 端口（移动端用；缺省 8080）
  &q=<udp_port>             // 可选：NAS 的 QUIC UDP 端口（加入后优先走 QUIC）
  &fp=<inviter 公钥指纹前 8 字节 hex>   // 视觉校验，可选
```

- 解析必须**精确**：未知参数忽略，但 `v != 1`、必需参数缺失、已知参数重复、base32/base64url/hex 非规范或长度不对都直接拒绝。
  `knot`/`inv` 为无 padding 小写 base32；`t` 为无 padding base64url；`w` 省略时按 8080；`q` 省略时只走 WSS/发现；`exp` 必须为正的 Unix 毫秒；`fp` 为 8 字节 hex。
- `join_token` 只在创建它的设备内存里留 `BLAKE3(token)`；**不落盘**。用完即焚。
- 二维码内容**不要**打进日志（`Debug` 实现要脱敏）。`necto pair --json` 的输出里 token 默认打码（除非 `--show-token`）。

### 4.3 配对时序（QR 路径）

```
已信任设备 T                                      新设备 C
  │ 生成 token, 显示 QR（TTL 5 min）                    │
  │ ◀────────────────────── 扫描 QR ──────────────────│
  │                    建立 QUIC（→ T 的 lan 地址或 NAS 中继）
  │ ◀── PairHello{token, C.device_id, C.id_pub, nonce_c} ──│
  │  验证：token 哈希匹配 && 未过期 && 未用过
  │  记下 C 的 id_pub
  │ ── PairAccept{T.id_pub, nonce_s, confirm_T, wrap_C} ─▶│
  │                                                    │ 验证 confirm_T 签名
  │                                                    │ 解 wrap_C → knot_key[epoch]
  │ ◀── PairConfirm{confirm_C} ─────────────────────────│
  │ 验证并通过 → 成员表 += C；广播 KeyGrant 给其他成员      │
  │ 一次性 token 作废                                     │
```

- `transcript` = `"necto/1/pair" ‖ knot_id ‖ C.device_id ‖ C.id_pub ‖ C.x_pub ‖ T.device_id ‖ T.id_pub ‖ T.x_pub ‖ nonce_c ‖ nonce_s ‖ join_token_hash`
  - **v0.2 安全修正**：原公式只含 Ed25519 `id_pub`。若不含 X25519 公钥，中间人可把 `PairHello.x_pub` 换成自己的而 `confirm_C` 仍有效，T 随后会把 `wrap_C` 封给攻击者的 X25519 公钥。现在两端 X25519 公钥都进入 transcript，被 `confirm_T` / `confirm_C` 与 SAS 覆盖。
- `confirm_T` = `Ed25519(T.id_priv, transcript)`；`confirm_C` 同理，用 C 的密钥。
- **token 只证明"这个 QR 是我生成的"**：它防的是"别人伪造二维码让你连到他的机器"。`confirm_T` 防的是"中间人冒充 T 的回复"。
- **一次性与绑定**：token 只保存哈希、默认 5 分钟且使用即作废；PairHello 的 `device_id`/`id_pub` 必须等于握手已认证的 C，
  否则 T 不进入 PairAccept。即使 token 被别的连接拿到，也不能由另一设备完成配对。
- `wrap_C` 见 [protocol.md](./protocol.md) §4.6。

### 4.4 SAS 路径

```
T: 显示 6 位数字；等待对端
C: 输入 / 显示同样 6 位数字；用户比对两屏数字
双方：都点「一致」→ 各自发送用自己 id_priv 签的 transcript
```

- `sas = (读 4 字节大端的 BLAKE3("necto/1/sas" ‖ transcript)[0..4] 转 uint32) % 1_000_000`，左补零。
- 若数字不一致 → **中止，不重试自动**（防用户点"再试一次"变成暴力）。
- **必须双方都确认**：只现一端确认会被中间人利用（"我问你，你说是的"）。
- 6 位 = 20 bit ≈ 1/1,000,000；配合 5 min TTL + 3 次失败即锁 10 min，足够。

### 4.5 配对后

- T 把 C 写入成员表（`device_id, name, pubkey, joined_at`），并广播 `KeyGrant` 给其他成员（带上 C）。**其他成员无需在线**：KeyGrant 进 NAS 队列，等它们上线。
- 新成员的第一条 `Presence` 只有在它收到 `KeyGrant` 并回 `KeyAck` 之后才广播——这样"在线"就隐含"已能解密"。
- 成员数上限建议 **32**（KeyGrant 分发的扇出与 envelope recipients 表的成本）；超过由 NAS 拒绝并提示。

### 4.6 设备名

- 显示名为用户可改字符串，**不**参与任何安全判定。
- 同名设备：UI 上附加 `device_id[0..4]` hex 或指纹，避免"两台 iPhone"分不清。

---

## 5. 密钥轮换与撤销

### 5.1 何时轮换

| 触发 | 必须？ | 备注 |
|---|---|---|
| 移除设备（`necto revoke <device>` / UI "移除设备"） | **是** | 立刻轮换 |
| 用户主动 `necto rotate-key` | 可选 | |
| 每 90 天 | 建议（默认开启） | `knot.security.rotate_interval_days` |
| 怀疑泄露 | 建议 | 与移除设备相同流程（只是不删成员） |
| 设备重装（新身份） | 等价于移除旧设备 + 新增 | 旧设备需先被移除 |

### 5.2 移除设备流程（发起方 = 任一仍受信任的设备，通常是 NAS 或 PC）

```
1. 发起方 R：生成新 knot_key[epoch+1]（32 随机字节）
2. 按当前成员表（已去掉被移除设备）逐个生成 KeyGrant（§protocol 7.9）
3. 把 KeyGrant 写本地并投入 NAS 队列（每个收件人一份）
4. 发起方自己立即切换 epoch = epoch+1；随后发出的信封全用新 epoch
5. 收到 KeyAck 的成员也切到新 epoch（KeyGrant 里有 issued_at，立即用）
6. NAS 的成员表标记被移除设备为 revoked，CRL 同步：
   - 该设备后续握手被拒（ERR_REVOKED）
   - 队列里它的未投递信封被删除
7. 旧 epoch 的 key 保留在本达 30 天（为解密接收中的旧信封）后擦除
```

**必须诚实说明的限度**：

- **撤销不能追溯**：被移除设备仍持有旧 `knot_key[epoch]`，之前它已经收到或 NAS 还存着的**旧内容它仍能解密**。要"撤回已泄露的内容"，只能删 NAS 上的旧信封并等所有设备清掉；E2E 加密不能撤销已送达的明文。
- 它也可能**继续用旧 epoch 写**信封，但 NAS 会拒收（非成员），其他设备也会因 epoch 过旧而丢弃（本地维护 `min_accepted_epoch`，落后 ≥2 个 epoch 直接拒）。
- **它不是前向安全的**：拿到 `knot_key[epoch]` 的人能解开该 epoch 的全部历史。完全前向保密需要棘轮（ratchet），**明确不做**（v1 范围外，写进 §9 的"不承诺"）。

### 5.3 轮换数据的保留

- 旧 epoch 的 key：保留 **30 天** 用于解密队列里存量的旧信封；过期擦除。
- 旧 epoch 的块/清单密钥：**不重加密**。新写入的块用新 epoch（哪怕明文相同 → 新密文 → 不去重，ADR-0008 的代价）。
- 收到 `epoch < 当前` 的 KeyGrant（迟到的）→ 存下来（可能还有它的信封未到）。

### 5.4 落盘

`keys.db`（SQLite，见 [storage.md](./storage.md)）中的 `device_identity` / `knot_keys` 表**只存被包裹的形式**：

```
— 由 OS keystore 的"主密钥" KEK（每设备一个，不可导出）加密
sealed_knot_key = XChaCha20-Poly1305(KEK, nonce=random24, key, AAD="necto/1/keys/knot"‖knot_id‖epoch(BE))
sealed_identity = XChaCha20-Poly1305(KEK, nonce=random24, {seed, x_priv, device_id}, AAD="necto/1/keys/identity"‖device_id)
```

- **实现现状（v0.12）**：`core/keystore` 实现上面的 `keys.db` v1 与可插拔的 `KeyProvider`；`KeyfileProvider` 是 Linux/NAS 的
  显式 `--keyfile` 后端（0600 临时文件 + 独占硬链接发布、拒绝 group/other 可读、从不覆盖已有 keyfile）。macOS Keychain、Windows DPAPI、
  Android Keystore 的 `KeyProvider` 适配器尚未实现；调用方在这些平台必须提供等价的 OS keystore，绝不回退到明文。
  `nectod` 已接入该 keyfile 边界与 `core/hub` 首次引导（生成并持久化 NAS 身份、knot_id、epoch 元数据；不生成或保存 `knot_key`）。
- **Windows**：DPAPI（`CryptProtectData`，当前用户）+ 文件 `%LOCALAPPDATA%\necto\keys.db`。
- **macOS**：Keychain（`SecItemAdd`，`kSecAttrAccessibleAfterFirstUnlock` + 本机限定）。
- **Linux（NAS）**：首选 `systemd-creds` 或 `--keyfile` 文件（0600，root 所有）；**显式说明**"文件可被 root 读，这就是 NAS 管理员的可信边界"。
- **Android**：Android Keystore（AES-256-GCM，`setUserAuthenticationRequired(false)` + StrongBox 可选）。
- 任何 keystore 不可用时 → **不降级为明文落盘**；报错并让用户选：重设密钥（丢弃旧内容）或退出。

### 5.5 轮换/撤销核心实现现状（v0.13）

- `core/rotation` 定义 `KeyRotate` / `Revoke` Control 字段（epoch 必须为 previous+1，reason 枚举见 protocol §7.11）与 `PlanRotation`：
  生成 epoch+1 的新 knot_key、给剩余其他成员逐份 `KeyGrant`、返回公告和可选的 Revoke；`EpochState` 受理 KeyGrant、安装本端发起的新 epoch、
  维护 `current` / `min_accepted_epoch`（`epoch < current-1` 拒收），并在同一 epoch 出现不同 key 时拒绝替换。
- **已接线到设备侧**：`core/service.Rotate` 调 `rotation.PlanRotation` 生成 epoch+1 的每个剩余成员 KeyGrant/KeyRotate/Revoke，先持久化并安装新 key，再经 WSS 发送 grants 和公告；hub 将 KeyGrant 存入 `key_grants` 队列、收 `KeyAck` 后标记 acked，收到 KeyRotate/Revoke 时单步推进 `epoch.current`、撤销成员表记录、驱逐被撤销设备的在线连接并广播 DevList。设备收到 KeyGrant 后写 `keys.db` 并更新内存 KeyRing。
- **已补**：`necto key rotate` / `necto revoke` CLI 与桌面设备页的 `RotateKey` / `RevokeDevice` 已可用（桌面显示当前 epoch，并在操作前要求确认）；Revoke 会调用 `PurgeMemberQueues` 删除被移除成员的未投递信封收件人行与 KeyGrant 队列，并驱逐其在线连接。
- **已补**：旧 epoch key 的 30 天自动清理已接入 `core/service`（连接、收到 KeyGrant 与本地 Rotate 后按 `keys.db.stored_at_ms` 调用 `keystore.DeleteKnotKeysExpired`，只清理 `< current-1` 且超过 `retention.key_epoch_retention_days` 的 key，并同步清理内存 KeyRing）。
- **自动轮换调度（v0.14）**：`Service.tryScheduledRotation` 在 DevList 到达时和连接期间每小时检查。若当前 epoch key 的 `stored_at_ms` 已超过 `security.rotate_interval_days`，且本机是 Windows/macOS/Linux 的 Go 成员中 device_id 最小者，就以 `ReasonScheduled` 调 `Rotate`。Android/web 成员不参与选主；leader 离线时会在它上线后补做。
- **发送方 KeyAck 跟踪/重试**：`Service.Rotate` 先把每个收件人的 KeyGrant 写入 `key_grants_out`（含原 seal body），再发送并等待 KeyAck；hub 收到收件人的 KeyAck 后除标记 `key_grants` 队列外，还把同一 `{epoch, grant_id}` 作为 sender-facing 回执持久化（`key_ack_receipts`）并即时/重连补发给发起方。发起方凭 grant_id + epoch 只标记本机对应账本，30 天 TTL 内按退避重发同一 body；重试命中已 ack 的 grant 时 hub 重新武装回执，因此丢回执不需要重新生成密钥。离线成员错过轮换时也允许先连上再读取队列里的 KeyGrant，安装后切到新 epoch，再处理信封。

---

## 6. 本地数据与恢复

| 数据 | 落盘形式 | 设备被偷后能看到吗 |
|---|---|---|
| 剪贴板历史正文 | SQLite，默认**明文**（P0）；可选 `privacy.encrypt_local_db=true`（P2） | 能（拿到登录会话/磁盘） |
| `keys.db` | OS keystore 包裹 | 不能（除非会话未锁） |
| 日志 | 不含正文 / token（脱敏） | 只能看到事件数量 |
| 块缓存 | 明文（已解密，临时） | 能 |

**P0 的诚实说法**：本地历史默认不加密，否则 `necto clip` 与 FTS5 的查询会变复杂。安全边界是"设备登录会话"。文档要写清楚，不能宣传成"全盘加密"。

**备份/恢复**：

- `necto key export`（可选，P2）：导出一个**口令保护的**文件（Argon2id + XChaCha20-Poly1305），内含 `id_priv` 与 `knot_key` 各 epoch。**默认不给**。
- 恢复后 `device_id` 不变 → 其他设备不需要重新配对（前提：没被移除）。
- 多设备同时在线时 `seq` 冲突：恢复设备启动时 `seq = max(本地, NAS 记录) + 1`（从本地 outbox 的 max 推），避免覆盖。

---

## 7. 敏感内容

design.md §7.4 是原则，这里给**判定顺序**与**落地**：

### 7.1 顺序（不可调换）

1. **系统标记**（Win: `ExcludeClipboardContentFromMonitorProcessing` / macOS: `org.nspasteboard.ConcealedType` / Android: `EXTRA_IS_SENSITIVE`）→ **不同步、不入库、不显示、不写日志**。
2. 应用黑名单（用户配置的进程名，如 `keepass*.exe`、`1Password.exe`）→ 同上。
3. 启发式（仅在无系统标记时）→ 标 `sensitive=true`，**默认只留本地**，UI 上手动"发送到设备"才外发。
   - 私钥块：`-----BEGIN [A-Z ]*PRIVATE KEY-----`
   - 常见 token 前缀：`ghp_`、`AKIA`、`sk-`、`xoxb-`、`eyJhbGciOi`（JWT）
   - 形如 `password\s*[:=]\s*\S+`
   - 高熵：Shannon 熵 ≥ 4.5 bit/char 且长度 16–128 → 标 `sensitive`
4. 其余 → 正常同步。

- 启发式**只用来标记，不用来阻止**（避免误杀正常文本）；系统标记才具备"绝不外发"的强制力。
- 误报的出口：UI 上每条有 `sensitive` 徽标，可"仍然发送"（一次性授权）。
- `sensitive` 字段存在 `ClipPut` body 里，跨端传播——但**正文不随 ClipPut 外发**（只发 `content_id` + `preview` 为空），对端需要时 `ClipFetch`（P2）。
- **审计日志**：`sensitive` 事件只记 `(event_id, kind, origin, ts)`，不记正文与 preview。

---

## 8. 威胁模型

### 8.1 在范围内

| 威胁 | 应对 | 残余风险 |
|---|---|---|
| 局域网嗅探 | 全程 QUIC/TLS + 内容层 | 无 |
| 恶意/被入侵的 NAS（中继） | 内容层加密；NAS 只见明文头 | 元数据、流量分析（§11 protocol） |
| 恶意成员（组内） | 组内共享 `knot_key` → **成员天然能读一切**；这是设计前提 | 无技术隔离，靠"谁能进 knot"的信任 |
| 设备丢失 | 从其他设备移除 → 轮换 | 旧内容不追溯；本地明文历史可读（§6） |
| 中间人配对 | QR token / SAS 双方确认 / TLS exporter | 用户不比对 SAS |
| 中间人连接 | 握手签名 + exporter 绑定（QUIC，含移动端）；WSS 回退靠 eph X25519（无通道绑定，见 §8.2） | 主动 MITM 在 WSS 回退上可当 relay（内容层仍安全） |
| 重放/反射 | msg_id 去重、AAD 方向、nonce | NAS 选择性不投递（不可检测） |
| 新设备自行加入 | 必须已有成员发起 + TTL token | 发起设备被控 |
| 剪贴板泄露 | 系统标记 → 强制不外发；启发式 → 标记 | 启发式误报/漏报（明确说明） |

### 8.2 明确不在范围内（v1 不承诺）

- **前向保密**：拿到 `knot_key[epoch]` 能解该 epoch 的所有历史。不做 ratchet。
- **抗恶意 NAS 的完整性/可用性**：NAS 可以删消息、拖延迟；接收端能察觉 seq 缺口，但无法阻止。
- **防流量分析**：块大小、时间、谁给谁（明文头）可见；P0 不做 padding/混淆。
- **防设备被物理控制**：OS keystore 只能防"另一台机器读这个文件"，不防"在已登录会话里注入"。
- **多管理员/角色**：knot 内所有成员平权——v1 任何成员都可以发起移除，所有设备显示"XXX 移除了 YYY"的审计日志（没有 owner/member 之分）。
- **抗恶意成员的投毒**：成员可发任意内容（恶意 HTML/超大块），接收端做大小与类型校验。
- **WSS 回退没有通道绑定**：React Native 的 WebSocket 拿不到 TLS exporter（[protocol.md](./protocol.md) §2.5），所以主动 MITM 可拼接两条 TLS 连接充当 relay。与"恶意 relay"同级：它看得到元数据与会话层，但内容层 Envelope 仍是 E2E。**这只是回退路径**——移动端主传输 QUIC 与桌面一样有 exporter 绑定（ADR-0020）。

### 8.3 一条需要说清的边界

> **同一个 knot 是一个信任域。** 加入 knot 就意味着"看到这组里的所有剪贴板与文件"。没有"只共享给某台设备"的 ACL（design §7.1 的 `recipients` 可以按设备挑，但这不是安全边界——收件人之外的其他成员仍持有 `knot_key`）。
> 需要隔离 → 建第二个 knot（v1 一个 NAS = 一个 knot，多 knot 在 schema 里预留）。

### 8.4 Web 管理台：登录与成员解锁（ADR-0021 / ADR-0022 / ADR-0023）

- **读面板 = 账号 + 密码**（ADR-0023）：管理员账号存在 NAS，口令用 **Argon2id** 哈希（m=64 MiB、t=3、p=2、salt 16 B、hash 32 B），**没有默认账号**。`POST /api/auth/login` 成功返回 **JSON Bearer token**；前端放在 `sessionStorage`（或内存），之后请求带 `Authorization: Bearer <token>`。**服务端从不 `Set-Cookie`**，不使用任何 cookie 会话。
  - token：32 字节随机、base64url；服务端只存 `SHA-256(token)`；TTL 30 分钟滑动、绝对上限 12 小时；`/api/auth/logout` 吊销；改密码 / 禁用账号吊销该用户全部会话。
  - 登录失败统一 401 + 失败计数/退避（5 次 → 30s → 加倍 → 封顶 5 min），写审计，不记口令。
- **发送 = SAS 解锁成 web 成员**（ADR-0021）：已信任设备上 `necto pair --sas` 得 6 位码 → admin 页输入 → 浏览器成为 **`platform=web` 成员**并收到 `KeyGrant`（`knot_key[epoch]` 封在里面）。**登录凭据（账号密码 / Bearer token）不能发送**——它不在成员表、也没有 `knot_key`（构造不出合法签名与密文）。
- 解锁后浏览器是**持有 `knot_key` 的成员**：技术上能解拿到的 Envelope（与任何成员一样）。页面 UI 只提供发送、不展示历史内容——但安全上按成员对待：移除走 `device.remove` + 轮换。
- 浏览器侧要求：
  - **严格 CSP**：禁第三方脚本 / inline script；依赖白名单（`@noble/*`、`core-ts`、`web-shared`）。
  - `knot_key` **只在内存**；持久化的是 `KeyGrant` 密文（IndexedDB，页面加载时用浏览器 X25519 私钥解封，刷新 / 重启免配对，ADR-0022）；身份私钥也在 IndexedDB。可选口令门或「仅本次会话」。
  - token 在 `sessionStorage`：同源 XSS 可窃（严格 CSP 更关键）；但没有 cookie、不会自动携带 → CSRF 面更小；**非 loopback 必须 HTTPS**。口令 / token 不进日志与错误消息。
  - 管理员离开 / 换机器 → `necto devices remove <web device_id>`（web 成员）；改密码 / 禁用账号则吊销登录会话。
- 审计里新增：`web.unlock`、`web.clip_put`、`web.file_offer`；以及登录的 `admin.login.ok`、`admin.login.fail`、`admin.logout`、`admin.account.*`、`admin.passwd.change`（只记用户名 / 时间 / 结果，不记口令 / token）。

---

## 9. 审计日志

- 存在 NAS 的 `audit_log` 表（[storage.md](./storage.md) §4.1）；设备本地也有最近 1000 条的环形表。
- 记：`ts, actor(device_id), action, target(device_id | content_id | event_id), result`。
- 动作：`pair.request`, `pair.accept`, `device.remove`, `device.revoke`, `key.rotate`, `key.grant`, `clip.put`, `file.offer`, `file.accept`, `file.done`, `queue.drop`, `pair.fail`，web 发送的 `web.unlock`, `web.clip_put`, `web.file_offer`，以及管理台登录的 `admin.login.ok`, `admin.login.fail`, `admin.logout`, `admin.account.*`, `admin.passwd.change`。
- **不记正文**；`clip.put` 只记 `event_id`、`content_id`、`kind`、大小。
- 审计日志不可被普通成员删除（NAS 端只追加）；设备本地日志仅自己可见。
- `necto status` 显示最近 20 条审计；Web 管理页全量（带按设备/时间筛选）。

---

## 10. 密码学实现检查表

写代码 / review 时逐条勾：

- [ ] 所有 AEAD 使用 `chacha20poly1305.NewXChaCha20Poly1305`，24 字节 nonce；没有地方误用 12 字节的 `chacha20poly1305.New`。
- [ ] 每个密钥/每次加密的**签名消息**都有 `necto/1/...` 域分离前缀。
- [ ] 所有密文都带 AAD，且 AAD 覆盖：帧头、方向、knot_id、epoch、sender、recipients、body_type。
- [ ] 块加密固定 nonce 的用法只在 `core/transfer/chunk.go` 一处，并有注释说明为何安全（唯一密钥）。
- [ ] 敏感密钥（`knot_key`、`id_priv`、`k_env`…）用 `[]byte` 保存，用完 `clear()` 清零；不转 `string`、不放进会被 GC 长期持有的缓存。
- [ ] 不比较秘密的摘要：用 `crypto/subtle.ConstantTimeCompare` 比 token hash / SAS。
- [ ] 不用 `fmt`/`log` 打印含密钥的结构：实现 `LogValue()` / `String()` 脱敏，日志只走白名单字段。
- [ ] 解析任何不可信字节：长度上限（`io.LimitReader`）、整数溢出、`fxamacker/cbor` 的解码限额（`MaxNestedLevels` ≤ 8、`MaxArrayElements` ≤ 1e6）。
- [ ] 随机只用 `crypto/rand`（`math/rand` / `math/rand/v2` 在 core 里禁用）。
- [ ] 处理网络/文件输入不 `panic`、不忽略 `error`（core 禁用 `panic` 型代码；`golangci-lint` 开 `errcheck`、`govet`、`staticcheck`）。
- [ ] 时间比较用 `received_at` 与 `sent_at` 的窗口，但**不用时间做安全判定**（如"这个包 1 秒内到，所以可信"）。
- [ ] 密钥轮换后 `min_accepted_epoch` 生效：落后 ≥2 个 epoch 的内容直接拒（防旧密钥重放）。
- [ ] 不把 "用户手动确认" 之外的东西当作授权（如 `sensitive` 的一次性授权不写进长期配置）。

---

## 11. 未决 / 后续

| 项 | 现状 | 何时处理 |
|---|---|---|
| 本地历史加密（SQLite 加密；纯 Go 方案有限） | P0 明文 + 文档说明 | P2，看用户需求；届时评估 cgo 的 sqlite 加密或应用层字段加密 |
| 前向保密 ratchet | 不做 | 不在 v1 路线 |
| 多 knot / 每个文件独立密钥 | schema 预留 `knot_id` | P2+ |
| 消息 padding | 不做 | 拿到流量分析反馈再说 |
| 成员权限角色（owner/member） | v1 全平权 | 若出现"误移除"问题再说 |
| 密钥导出 / 恢复口令 | 设计了一版 | P2 |
| 硬件密钥（FIDO2/TPM）签名 | 无 | 不在 v1 路线 |
