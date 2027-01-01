# 安全模型与密钥管理

> 适用版本：`0.1.0-dev.1`。本文说明信任边界、密码学使用、权限与已知限制。协议字段见 [protocol.md](./protocol.md)，存储与清理见 [storage.md](./storage.md)，敏感内容行为见 [clipboard.md](./clipboard.md)。

## 1. 目标与信任边界

Necto 的安全目标：在不可信网络和可选的不受信服务器上，只有持有组密钥的成员能读取剪贴板/文件内容；服务器不能伪造成员身份或读取内容层密文。

边界如下：

- **客户端设备**：持有设备私钥、组密钥、本地历史和配置，是内容明文的主要持有者。
- **服务器**：终止传输层握手，持有自己的设备身份与传输会话密钥，负责成员表、信封队列、KeyGrant 密文、CAS、管理台与审计。正常运行时不持有共享组密钥，不能解开 Envelope body、文件块或 KeyGrant 的 key_material。
- **局域网对端**：只能通过已认证的设备握手和成员/邀请授权通信；mDNS 仅提供地址提示。
- **浏览器成员**：通过 SAS 配对加入共享组，是普通成员（不是只读观察者）。
- **管理员账号**：独立的服务器仪表盘凭据，不是群组密钥持有者；登录后可以查看管理数据/修改队列设置，发送内容必须另行成为浏览器成员。

服务器并非对**传输层控制消息**保密：它终止 QUIC/WSS 会话，能看到并解密 SEALED 外层、控制消息、握手、配对消息、`MemberAdmit/KeyAck` 等，也能看到信封头字段（组、epoch、发送者、收件人、时间、类型、长度）、文件块大小/时序和 CAS 密文地址。它不能解密内容层 Envelope body、文件块密文或 KeyGrant 的 `key_material`。

## 2. 威胁模型

| 对手                | 能做到什么                                         | 当前防护 / 限制                                                                                                       |
| ------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| 被动网络攻击者      | 抓取明文/密文、流量分析                            | 传输层 TLS（QUIC TLS 1.3 或 WSS/TLS），连接层 AEAD；内容层另有组密钥加密                                              |
| 主动中间人          | 篡改/重放/替换端点                                 | 设备公钥固定、握手签名、TLS exporter/WSS 临时 X25519 绑定、SAS 校验；配对使用软件层公钥，不依赖 QUIC 自签证书         |
| 恶意/好奇的服务器   | 看元数据与控制消息、删改/重放/延迟队列、拒绝服务   | 内容层端到端加密；服务器不能读 Envelope/文件/KeyGrant 明文；但配对 token/SAS 对服务器不是秘密，服务器可拒绝/丢弃流量  |
| 被攻破的组成员      | 读写该组内容、发送合法成员消息、用自身密钥解密缓存 | 分组隔离和密钥轮换；成员一旦持有组密钥即可读该组当前/保留的密文，撤销不能收回过去内容                                 |
| 被撤销的设备        | 保留已取得的旧密钥和旧密文                         | 服务器移出新成员并停止转发新 epoch；设备上旧数据/旧密钥不会远程清除                                                   |
| 本地攻击者/恶意软件 | 读取或篡改本地文件、进程内存                       | 依赖 OS 账户/磁盘权限；本地历史是明文，桌面 KEK 是文件，移动身份在 Keystore 但组状态在 AsyncStorage；不做运行时反篡改 |
| 被攻陷的浏览器配置  | 读取 IndexedDB/sessionStorage、页面上下文          | 管理员 token 在 sessionStorage；浏览器成员私钥与 wrap_C 在 IndexedDB；需依赖浏览器同源隔离和受信设备                  |

## 3. 密码学与身份

- 原语：BLAKE3（哈希/ID）、Ed25519（身份与签名）、X25519（密钥交换/KeyGrant/PairWrap）、HKDF-SHA256（子密钥与会话密钥）、XChaCha20-Poly1305（信封、会话帧、块封装）、Argon2id（服务器管理员口令）。
- 每台设备生成独立的 Ed25519 与 X25519 私钥；X25519 不是从 Ed25519 seed 派生。`device_id` 绑定 Ed25519 公钥，握手签名和配对 transcript 同时绑定两类公钥。
- 组密钥是随机 32 字节；子密钥通过带域分离的 KDF 派生。块加密使用按 CID 派生的密钥与全零 nonce；信封/会话使用随机 nonce。
- 规范 CBOR 解码拒绝非规范输入、重复键、尾随字节和超深嵌套；这是协议互操作与解析安全的一部分。
- Go 与 `core-ts` 共享 golden vectors；协议/派生改动必须同步两边和向量。向量覆盖规范 CBOR、握手、信封、ClipPut/ClipAck、KeyGrant、PairWrap、配对、通知、敏感规则等。

## 4. 连接与配对安全

- 连接握手不信任自签证书本身：QUIC 将 TLS exporter 绑定进 transcript；WSS 用临时 X25519。身份签名对 transcript 签名，客户端必须固定/验证期望的服务器或成员公钥。
- `needs_pairing` 会话只允许 Pair*/DevList，防止未配对连接直接发送业务。
- 配对二维码包含一次性 join token（默认/最大 5 分钟有效，只存 token 哈希）、邀请方设备 ID 与可选服务器身份；token 校验与设备公钥绑定。成功 `PairHello` 会消耗邀请，且 `PairConfirm` 缺失也不能重用。
- 6 位 SAS 防止用户在没有带外验证时接受错误设备，但协议本身不强制用户比对：调用方必须提供并执行 SAS 确认回调/UI。CLI 接口可以传空确认回调；不要把它当作已强制人工验证。
- PairWrap 使用长期 X25519 静态密钥，**没有前向保密**。如果某台设备私钥泄露，已捕获的 PairWrap 可能被解开。共享组后续轮换只影响新 epoch。
- `AuthOk.session_id`/`key_epoch` 不在签名 transcript 内；不应把 session_id 当作可验证会话标识，也不应把传输层回显的 key_epoch 当作端到端认证的密钥版本。
- 协商只支持 necto/1；能力位主要作为广告，不是完整的密码套件/功能降级协商。

## 5. 服务器授权与成员生命周期

- 服务器校验：设备已配对/未撤销、组与成员关系、收件人属于该组且 active、信封 `(sender,msg_id)` 幂等、队列配额/TTL、epoch 单步规则等。
- **没有管理员/邀请人专属的成员管理角色**：任意已认证 active 成员都可以发起 `MemberAdmit`、`Revoke`、`KeyRotate`。服务器验证发送者已认证、目标组/收件人/下一 epoch 合法；不验证 `MemberAdmit` 背后的 SAS/邀请是否由该成员实际执行。产品的确认弹窗是防护的一部分，不是服务器授权边界。
- 共享组轮换：成员先生成新随机 epoch 密钥、向其他成员发 KeyGrant、发布 KeyRotate；服务器验证后推进 epoch。撤销时发 Revoke，服务器清空被移除设备队列、断开其连接，并要求新 epoch。密钥授予/回执支持持久重试。
- 撤销/移除**不能撤回**被移除设备已经收到的密文或它保存的旧组密钥；没有消息级 ratchet/前向保密。服务器只保证之后不再为该设备排队/转发新内容，其他设备使用新 epoch。
- 本地组没有服务器成员表；退出用旧组密钥加密的 Revoke 信封通知对端。对端不在线时可能留下本地组记录，后续握手/配对流程负责收敛。
- 服务器管理员账号：Argon2id（默认 m=64 MiB、t=3、p=2）哈希，无默认账号，密码至少 10 字符；Bearer token 只存 SHA-256，滑动 30 分钟、绝对 12 小时；登录失败退避；改密/禁用吊销会话。管理员登录可写三个队列设置，不能直接发送内容。

## 6. 内容权限

- 设备级默认掩码、每台设备的发送/接收类别掩码及方向总开关在客户端执行；权限信息通过加密的 `PeerPolicy` 交换。类别为文本/链接/HTML/富文本/图片/文件/颜色。
- 服务器看不到内容类别/掩码（在内容层加密），因此不执行细粒度内容授权。恶意或修改过的成员可以忽略自己的本地权限设置，向组内发送内容；组密钥持有者仍是信任边界。
- 被拒绝的接收方会在发送端账本中留下 rejected 原因；权限拒绝、补同步策略、接收端主动拒收等不会伪装成网络失败。

## 7. 敏感内容

- 系统敏感标记优先：Windows 的 `ExcludeClipboardContentFromMonitorProcessing`、macOS 的 concealed 类型、Android 的 `IS_SENSITIVE`。命中后桌面/移动采集器不读取正文、不发送；Linux 后端没有等价系统标记检查。
- 桌面发送端还执行固定顺序的启发式：私钥块、token 前缀（含 `sk-[A-Za-z0-9_-]{16,}`）、Bearer Token、password 字段、16–128 字符且高熵字符串。只对 Text/HTML/RTF 运行，图片/文件/文件列表不运行；Go 与 TS 共用 `sensitive-01.json` 向量。
- `clipboard.blocked_apps` 只由桌面 watcher 执行；移动端不实现。
- 命中后发送端默认**仅保存在本机**，线上只传 `ClipPut.sensitive` 布尔值，规则名/规则内容不上线；用户确认后可按平台规则一次性发送（桌面不重新检测，移动会重新检测并 OR 旧标记，当前存在差异）。
- 接收端若收到 `sensitive=true`：内联 Text/HTML/RTF/PNG 只入库、`ApplyState=2`、`SensitiveRule="peer"`、不自动写剪贴板，回 `ClipAck(stored)`；敏感 blob/文件列表因缺内联载荷被跳过。**接收端没有独立本地规则重检**，未标记内容可能自动应用。这是明确的当前缺口。
- 接收端敏感内容只能手动放回剪贴板，不能直接“确认发送”（入站条目在桌面和移动端都被排除在该操作之外）；规则 ID 只在本机保存。不要把敏感标记当成可靠的 DLP，它依赖发送端实现与对端信任。

## 8. 本地数据、密钥与日志

- 本地 `necto.db` 的剪贴板正文和 FTS 是明文；目录/文件权限为 0700/0600，依赖操作系统账户隔离。备份/调试拷贝会包含明文历史。
- 桌面/服务器 `keys.db` 中的身份私钥与组密钥由 KEK 使用 XChaCha20-Poly1305 封装；KEK 由 `master.key`（KeyfileProvider）提供，默认不是 OS keystore。`master.key` 和 `keys.db` 必须分开保护/一起备份。
- Android 身份 JSON 用 Android Keystore 中的 AES-GCM 密钥封装；组状态/组密钥序列化在 AsyncStorage 中，历史在原生 SQLite/JSON 中。浏览器成员的身份私钥与 `wrap_C` 持久化在 IndexedDB，解密后的组密钥只在内存。
- 服务器 `hub.db` 保存信封头、密文、收件人、成员公钥、KeyGrant 密文与回执、管理员账号/会话和审计；不保存共享组密钥。CAS 只保存加密块。
- 统一文件 v2 的 32 字节 `file_key` 与组密钥同级保护：桌面写入 KEK 封装的 `keys.db`，Android 由 Keystore 保护的本地密钥存储；明文 `transfers.manifest`、history、日志不保存它。`FileOffer` field 21 位于 group key/epoch 加密的 body 内，接收端只在验证信封的 group/sender/epoch/权限后接受。
- Android quicbridge 的独立 `necto-transfers.db` 保存文件名/大小、manifest、route、进度等明文传输元数据（与桌面 `necto.db` 的 transfers 行同级），以及以 chunk id 寻址的 ciphertext spool；这些元数据不新增秘密，但备份/调试拷贝会暴露文件名与传输历史。`file_key` 不写入该库，仍只在 Android Keystore 封装的 SecureStore 中保存。
- **v2 CAS 残余保密面（已接受）**：服务器 `ChunkFetch` 不按组/transfer 做 ACL，任何持有该 item `file_key` 的设备（含 item 存活期内已撤销/退出成员）都能计算该文件全部 chunk id 并从 CAS 取回密文，直到服务器块 TTL（默认 24h，按 mtime）。v1 下 epoch 轮换后的新 group copy 会换 chunk 密文，v2 把旧成员的可取回窗口延伸到该 item 残余块的服务器 CAS 存活期；它处于“无前向保密、撤销不收回历史内容”的既有基线之内，但属于扩大，不能宣称撤销后旧成员立刻无法读取新 CAS 块。未来收紧路径是服务器登记 `(transfer, group, chunk_id)` 并在 `ChunkFetch` 校验 active 成员，不需要新增协议消息或字段。
- 审计日记记录操作者、动作、目标、结果和有限详情，测试覆盖密码/token 不写入审计；日志调试不应把令牌、私钥或内容正文写入日志/错误消息。

## 9. 明确的安全限制

1. **无前向保密/消息 ratchet**：组密钥轮换只隔离新 epoch；旧密文在旧密钥保留期内仍可解，已交付内容不会远程抹除。
2. **配对静态-静态 X25519**：PairWrap 无前向保密；SAS 人工校验由调用方决定，协议不强制。
3. **成员管理无角色**：任意 active 成员可准入/撤销/轮换；服务器不验证 SAS 是否真的由邀请人执行。
4. **配对 token 对服务器可见**：服务器终止 SEALED，能看到 pair 控制流并重算 SAS；端到端目标是防止服务器读内容，不是对服务器隐藏配对过程。
5. **不认证提示**：Envelope 的 `thread_id`/`backlog` 可被中继改动；不能用于权限或完整性判断。
6. **接收端无敏感复检**：未标明 sensitive 的对端内容可能自动应用；只能信任发送端标记。
7. **浏览器成员权限与设备相同**：`/send` 配对后可以发送、接收并解密该组内容；IndexedDB 中的浏览器身份密钥不等同于 OS 保护的设备密钥。
8. **本地静态数据**：桌面历史明文、移动组状态非 Keystore 封装；物理磁盘/拥有者账户被攻破时无法保证内容机密性。
9. **DoS/元数据**：服务器能看到/限制队列与流量量级；客户端没有完整的反滥用/匿名网络能力，配额强校验也尚未实现。

## 10. 修改安全相关代码时的检查单

- 修改协议字段/密钥派生：同步 Go、TS、`tests/vectors`；确认 AAD/签名输入覆盖正确、域分离未变。
- 修改配对/成员管理：明确谁可以发起、服务器验证什么、是否需要 SAS/邀请；避免把 UI 确认当成服务器授权。
- 修改敏感规则：同时更新 Go/TS、向量和测试；明确发送端/接收端行为与平台差异，不要把“本机标记”误当接收端复检。
- 修改撤销/轮换：考虑离线成员、旧密钥保留、已缓存密文、队列清理和重放；不要宣称可撤回已交付内容。
- 修改流式/分块/配对包装：确认 nonce 唯一性、AAD 绑定、静态/临时密钥用途和失败路径没有降级到明文。

## 11. 实现索引

- 身份/密钥/密码学：`core/identity/`、`core/crypto/`、`core/keystore/`、`core/keygrant/`、`core/rotation/`
- 握手/配对/传输：`core/handshake/`、`core/pairing/`、`core/quic/`、`core/wss/`
- 授权/成员/队列：`core/store/`、`core/hub/`、`core/service/rotate.go`、`core/service/pair.go`
- 敏感规则：`core/clipboard/sensitive.go`、`packages/core-ts/src/sensitive.ts`、`apps/desktop/sensitive.go`
- 管理员认证：`core/auth/`、`core/httpapi/`、`core/store/admin.go`
- 浏览器成员：`apps/admin/src/lib/member.ts`、`packages/core-ts/src/member_session.ts`

> 未实现的敏感检测自定义规则或接收端复检不在本文的“当前能力”范围。
