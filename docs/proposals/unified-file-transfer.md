# 统一文件发送流程设计（PC + App）

> 状态：已实现。账本、引用回收、v2 file-key 加密、LAN-first/重试路由与两端持久恢复均已落地；实现索引见 [../transfer.md](../transfer.md) §9。
> 范围：一次性文件投递（`ModeDrop`，包括文件分享、历史重发、>256 KiB 文本自动转文件），不涉及文件夹同步和文件列表剪贴板。
> 目标：桌面端（Go service）与移动端（core-ts runtime + quicbridge 原生持久层）共用同一套逻辑模型、状态迁移和账本语义，支持 LAN 优先、hub 回退、断点续传。移动端的 native/TS 边界见 §9.1。

## 1. 目标

1. 一次文件发送先形成持久化的 item / 每个 group 的 transfer copy / 每个收件人的 target，再开始网络 IO。
2. 每个 target 独立选择路由：已验证的 LAN 直连优先；LAN 不可用、失败或中断后回退 hub；本地组永远只有 LAN。
3. 同一文件的 `file_key` 和 chunk 密文在所有 group copy、LAN/hub 路径上一致；路由切换不重新分块、不重新加密，也不换 `transfer_id`。
4. 断点续传覆盖：发送端或接收端进程重启、LAN 连接中断、hub 掉线重连、同一 transfer 从 LAN 切到 hub。
5. 两端的 target 状态、重试语义、聚合规则、进度和原因一致；重复或迟到的协议消息不会把终态改回去。
6. 复用现有 `FileOffer / FileAccept(Have) / ChunkFrame / ChunkFetch / ManifestOffer / FileDone / FileCancel`，不新增业务消息类型。
7. 不做跨文件去重承诺；一次文件发送的 `file_key` 只属于这个文件 item，同 item 的所有 group copy 共享 chunk 密文；同一 transfer 的重试/续传继续复用同一份块。

## 2. 现状

### 2.1 桌面端

- `SendFileTo` 准备文件块后向所有 active group fan-out；一个 group 一份 `transfer_id` / manifest，每个收件人一条 `file_targets`。
- 共享组文件依赖 hub 队列和服务器 CAS，默认 `eager`（offer 前上传），可选 `lazy`；没有生产路径的共享组 LAN 优先。`SendFileToLAN` / `SendFileToRelay` 存在但只被测试调用，且各自 `PrepareFile`，不是同一个 transfer。
- 本地组的文件块在本地 CAS，接受后经直连流式发送。
- 有持久 `transfers` / `file_targets`，重启后可以恢复部分状态。

### 2.2 移动端

- `drainPendingShares` 在发送时按 group 循环：已配对的 peer 先尝试 `sendFileToLANPeers`，失败目标再回退 hub；没有统一的「先生成 transfer 账本、再按 target 选路」。
- 文件发送状态挂在 history JSON、`shareTransfer`（内存）、`serverUpload` 等临时结构上；没有和桌面端等价的持久 `transfers` / `file_targets`。
- 接收时 native 层将 chunk 解密写入 `cacheDir` 临时文件；没有持久 chunk spool，重启后不能重建 `FileAccept.Have`。
- hub 文件默认 eager，没有暴露 eager/lazy 配置。

结果：PC 的共享组文件默认走 hub，移动端是 LAN-first + hub 回退；两端的重试、回退、续传和状态账本不是同一套。

## 3. 统一模型

```text
FileItem (origin_device, origin_id, content_id, name, size, file_key, chunk set)
  └─ GroupCopy / Transfer (transfer_id, group_id, manifest, epoch)
       └─ Target (peer_id, state, retry_count, route, last_error, updated_at)
```

- **FileItem**：面向 UI 的逻辑文件，跨 group 共享 `origin_id` / `content_id` / `file_key` 和一份 chunk 密文。
- **Transfer（group copy）**：一个组一份；`transfer_id`、manifest 元数据、target 账本按它管理。`FileOffer` 的 body 就是这个 copy 的；块加密不再按 group 复制。
- **Target**：一个 transfer 对一个 peer 的投递目标；独立状态、独立路由、独立重试。整体 transfer/item 状态由 target 聚合，沿用现有词表。

用户可见状态保持不变：`pending / sending / delivered / rejected / failed / cancelled`；transfer 状态保持 `offer / active / done / failed / cancelled / rejected`。

### 3.1 路由不是 target 状态

同一个 `sending` target 可以在 `lan_offer → lan_stream` 或 `hub_offer → hub_upload → hub_fetch` 之间切换。路由尝试是 target 的内部字段（建议持久化）：

```text
target.route:        '' | 'lan' | 'hub'       # 最近/当前使用的路由
target.route_epoch:  uint32                   # 本地尝试序号，用于丢弃旧路由的迟到事件
target.next_try_ms:  int64                    # 下一次自动尝试时间
target.last_error:   string
```

不能把 `lan_offer`、`hub_upload` 等中间态暴露成新的用户状态，否则两端状态词表和聚合会再次漂移。TTL 同理：滑动 TTL 到期不新增 `expired` target 状态，一律记终态 `failed(reason=expired)`（见 §6.3、§8），用户可见状态词表始终保持六个。

### 3.2 持久化账本

- 桌面端继续使用 `transfers` / `file_targets`；增加上面的路由和重试字段。
- 移动端必须增加等价的持久 `transfers` / `file_targets`：**不再放 history JSON、内存对象或 Kotlin 侧手写 schema，而是由 quicbridge 内嵌 `core/localstore`（独立 `necto-transfers.db`）**——与桌面端同一份代码、同一组迁移，字段、状态枚举和迁移语义天然同名字、同含义（分层边界见 §9.1）。
- 两端都在**第一个 FileOffer 发出前**提交 item、transfer、target 的初始行。

### 3.3 文件级内容密钥（file_key）

- 一次文件 item 发送时随机生成 32 字节 `file_key`；该 item 的所有 group copy 共用。
- chunk key = `HKDF-Expand(file_key, "necto/2/chunk" ‖ cid)`（32B），group key 不再参与派生。AEAD 仍为 XChaCha20-Poly1305、固定 24 字节全零 nonce，安全论证与 v1 相同：密钥经 CID 绑定块明文，同 (file_key, cid) 只可能加密同一明文。
- 普通文件块的 AAD 定稿为文件级身份（总长固定 69B = 17B 域串 + 32B content_id + 8 + 8 + 4；原稿“51B”为算术笔误；数值字段一律小端、沿用 v1 宽度）：
  `"necto/2/chunk-aad" ‖ content_id(32B) ‖ index(LE8) ‖ offset(LE8) ‖ ciphertext_len(LE4)`，不再包含 per-transfer 的 `transfer_id` 或 group epoch。
- CID 域串保持 `necto/1/cid` 不变（纯内容哈希、不含密钥材料，升版无收益且制造 chunk 身份漂移）；`chunk_id = BLAKE3(ciphertext)` 不变。
- `file_key` 通过 `FileOffer` 新增 field 21（32B）下发，受 group key/epoch 的 envelope 加密保护（与 Offer body 同层）；不写入 manifest、history、日志。
- group key 不变：`FileOffer` / `ManifestOffer` 的 body 仍由该 group 的 group key/epoch 加密，`file_key` 放在 Offer body 内，只有该 group 成员能解开取得。接收端校验 group/sender/epoch/权限后才接受 `file_key`。
- 本地保存：`file_key` 存入与 group key 同级的受保护密钥存储（PC `keys.db`、Android Keystore 保护的本地密钥），按 transfer/item 关联；**不得**写进明文的 `transfers.manifest`、history、日志或 JSON。
- 生命周期：`file_key` 跟随 transfer/spool 的 24h 滑动 TTL 与清理；文件交付完成后按 spool 清理策略删除。手动重试仍需要它时会保留到该清理点。
- 边界：同一个 `file_key` 与 `content_id` 产生相同的 chunk id/密文，因此跨 group 的 chunk 可共享；不同文件或同一文件的新一次发送使用新 `file_key`，不做跨文件去重。服务器能看到不同 group 使用了相同 chunk id 的关联信息，这是采用该方案接受的隐私代价。
- **残余保密面（接受，不新增承诺）**：服务器 `ChunkFetch` 不按组/transfer 做 ACL，任何拿到该 item `file_key` 的设备（含 item 存活期内已被撤销/退出的成员）都能算出该 item 全部 chunk id 并从 CAS 取回密文，直到服务器块 TTL（默认 24h，mtime）。相比 v1（epoch 轮换后新 transfer copy 换密文，被撤销成员无法算出新上传块的 id），v2 把被撤销成员的可取回窗口延伸到「该 item 残余块在 CAS 的存活期」。该窗口处于 security.md「无前向保密、撤销不收回历史内容」的既有基线之内，属扩大而非违反；实现时把这一条写进 security.md 对应小节。
- 未来收紧路径（本阶段不做，不锁死）：服务器按 `ChunkFetch.TransferID` 与信封头组归属登记 (transfer, group, chunk_id)，取回时校验请求者是 transfer 所属组的 active 成员——纯服务器侧改动，协议消息已带齐所需字段，不需要新增消息类型或字段。
- 需要更新 Manifest/加密格式并同步更新 golden vectors 与两端实现。项目尚未发版，**不需要保留旧 v1 的 group-key 派生方式或兼容读取**；直接替换为新的文件级 key 格式。

## 4. 发送流程（PC/App 共用）

### 4.1 Plan

1. 校验暂停状态、配对状态、文件权限/大小/文件名；敏感规则照旧。
2. 建立 `FileItem`（一个 `origin_id`）/ 每个 active group 一个 `Transfer` / 每个允许收件人一个 `Target(state=pending)`。
3. 先写账本，再发任何 Offer。之后的失败只会改变 target/transfer 状态，不会留下「发了但没记录」的副本。

### 4.2 Prepare（每个文件 item 一次，所有 group 共享 chunk）

- 生成一次 32 字节 `file_key`，存入受保护密钥存储。
- FastCDC 分块（64 KiB / 256 KiB / 512 KiB）。
- chunk key 用 `file_key` 派生；AAD 绑定文件级 `content_id / index / offset / ciphertext_len`（编码定稿见 §3.3，不再绑定 transfer_id / group epoch）。
- 同一 `content_id` 的所有 group copy 共享同一份 chunk 密文和 chunk id；每个 group 仍生成自己的 transfer 行、target 行与包含该 group 元数据的 manifest（指向同一组 chunk ref）。
- 保存 manifest、chunk id 列表和所需 group epoch；`file_key` 随 `FileOffer` / `ManifestOffer` 的 group 加密 body 发送。
- 块写入统一接口的 `ChunkSpool`（按 chunk id 内容寻址，多 group copy 引用同一块）：
  - PC 使用 `core/cas`（现有 `chunks/`）。
  - App 的 spool 直接复用 `core/cas`（quicbridge 内嵌同一份代码，见 §9.1），落在应用私有 `filesDir/transfers/...`，地址仍为 `BLAKE3(ciphertext)`。不要求 App 保留全局 CAS 的跨文件去重能力。spool 不得放系统可清理的 `cacheDir`，并由 App 显式维护 **24h 滑动 TTL + 1024 MiB 容量上限**：启动/前台/重连/transfer 终态/接受新 Offer 前清理过期、孤儿和终态残留块，写入前检查上限，超限时先清理再决定是否 `FileAccept(false, "storage_full")`。共享 chunk 按 §6.3 的统一不变量回收：不再被任何非终态 transfer 引用、且到达 TTL 或容量回收顺位后才可删除。该判定依赖新增的 **chunk 引用账本**（§9 `ChunkRefLedger`，随 §10 阶段 1 落地）：写入/接收块时登记 `transfer_id → chunk_id`，进入终态只解除该 transfer 的保护。PC 现有 `core/cas` 的 mtime `Sweep` 必须改为引用感知，且只作用于入账的 transfer 块，不触碰未入账的其它用途块。
- 因为固定 nonce、同一 `file_key`/CID 与文件级 AAD，同一文件重新 Prepare 仍得到相同的 chunk id；**路由切换前不得改变 transfer_id、file_key 或 chunk 列表**。新一次发送使用新文件级 `file_key`。

### 4.3 Offer / 路由选择（每个 Target 独立）

```text
Target = pending
  ├─ 有已验证的 LAN 直连路径，或可发现到 peer 的 LAN 地址
  │    → route=lan, 在 LAN 会话上发送 FileOffer
  └─ 否则 / LAN 尝试 exhausted
       → route=hub, 通过 hub 队列发送同一个 FileOffer
```

判定条件：

- `lan` 只指经过设备身份校验的**直连**（QUIC direct peer），不计经服务器转发的 relay。
- 本地组：只允许 `lan`。LAN 不可达时不回退 hub，保持 pending 等重连。
- 共享组：允许 LAN 优先；失败后同一 transfer 回退 hub。
- 一个 target 同时只能有一个 active route attempt；用 `route_epoch` + 本地 single-flight 锁避免 LAN 和 hub 同时向同一 target 发 Offer。
- 不同 target 可以分别走不同路由；同一文件的块准备一次，由所有 group 的 target 共享。

### 4.4 成功接收（FileAccept / FileDone）

- `FileOffer` 必须对**同一 transfer_id 的再次 Offer 幂等**：接收端若已有该 transfer 的持久记录/部分块，不能当成新文件或 duplicate item 拒绝；应重建/返回带当前 `Have` 的 `FileAccept`。
- `FileAccept.Accept=false`（权限、空间、策略、用户拒收）是终态 `rejected`，**不回退 hub**。
- `Accept=true` 后：
  - LAN：sender 从 ChunkSpool 读块，按 `Have` 只流缺失的 `ChunkFrame`。
  - hub：sender 按「本 transfer 全部非终态 hub target 缺失块的并集」把块上传到服务器 CAS（每块至多上传一次，见 §7）；receiver 通过 `ChunkFetch` 拉各自缺失块。
- 所有块到齐、整文件哈希校验成功并且落盘完成后，receiver 发 `FileDone`；sender 把 target 置 `delivered`。`FileDone` 必须幂等。

## 5. LAN 失败与 hub 回退规则

每个 target 独立判断，不能因为另一个 target 成功/失败而改变路由。

回退到 hub 的情况：

- LAN 地址解析/连接失败，或 LAN session 在 Offer 前断开；
- 正常发出 Offer 后在 accept 超时内没有收到 `FileAccept`；
- 已开始流块，但连续一段时间没有 block 进度/连接中断；
- LAN 流块被对端以**传输可恢复错误**中断（不是 `FileAccept(false)`）。

不回退的情况：

- `FileAccept.Accept=false` / 明确拒收；
- 权限被撤销、文件被取消（`FileCancel(Cancelled)`）；
- 终态错误码（校验不匹配、文件过大、格式不支持等）；
- 本地组失败（本地组只走 LAN）。

回退策略：

- 保持同一个 `transfer_id` / manifest / chunk id，不重新 Prepare。
- 重新通过 hub 发 FileOffer；receiver 返回 `FileAccept.Have` 中的已有 chunk id；sender 只上传/发送缺失块。
- hub 不在线时 target 保持 `pending/sending`（不是 failed），等连接恢复或下一次 `flush` 重试；该等待不消耗重试预算，但无进展累计达到滑动 TTL 后按 §6.3 记 `failed(reason=expired)` 兜底。
- 一旦 target 选择 hub 并开始传输，不因 LAN 重新出现而切回；下一次新的 transfer 可以重新 LAN-first。
- 超时常量集中在 transport 侧：LAN 发现+连接 2s（总预算，不按候选地址叠加）、LAN 发出 FileOffer 后等 FileAccept 5s、开始传块后连续无进度 15s。记录到日志，不在协议里传递。
- 每 target 重试预算 `retry_budget` 默认 5：首次尝试不计，之后最多再自动重发 5 次，合计实际尝试 ≤6；每次失败后实际重新发起的尝试消耗一次额度，首次 LAN→hub 回退也算一次。退避 2s/4s/8s/16s/30s，持久化到 `target.next_try_ms`。预算耗尽后 target 进入终态 `failed(reason=retry_limit)`。用户手动重试清零该 target 的计数。

### 5.1 与现有重试语义的迁移

现有桌面端模型是「网络失败先把 target 置 `failed`，再由启动/重连扫描 `failed` 行触发自动重发，预算取自用户设置 `file.retry_count`（默认 5，0=关闭）」；本方案改为「可恢复失败期间 target 保持 `pending/sending`，按 `next_try_ms` 退避重发，预算耗尽才进入终态 `failed(reason=retry_limit)`」。实现时必须同步处理以下变更：

- `failed` 从「可自动重试态」变为终态，受 §8「终态不回退」约束；自动重试不再以 `failed` 行为触发源，`retryPersistedFileTargets` / `resumeTransfers` 改为按 `next_try_ms` 重新调度未耗尽的非终态 target。
- 用户设置 `file.retry_count` 保留，语义重定义为 `retry_budget`：0 = 关闭自动重试，首个可恢复失败直接进终态 `failed(reason=retry_limit)`，手动重试仍可用。
- 存量持久 `failed` 行在新语义下仍为终态，不做回改；UI「重试次数」继续展示现有 `file_targets.retry_count` 列，并新增 `retry_limit`/`expired` reason 词表（两端共用，见 §8 约束）。
- 移动端当前没有持久重试状态（内存 + history JSON），本节的模型对其是全新建立，不涉及迁移。

## 6. 断点续传

### 6.1 发送端

- file item 的 `file_key` + manifest + chunk spool 在第一个 Offer 前持久化；重试/重启后按 transfer 加载，不重新分块或加密。
- 同一 transfer 的 retry、LAN→hub 切换都使用同一 `transfer_id`、manifest、chunk id；不同 group copy 共用同一 `file_key`、chunk id 和 spool 块，但各自保留自己的 `transfer_id` / manifest 元数据 / targets。
- 每次重新 Offer 以 `FileAccept.Have` 为准，只发/上传缺失 chunk。重复发送同一块是幂等的（CAS `Put` 校验地址；接收端按 chunk id 去重）。
- 若源文件已丢失且 spool 也不存在：target 明确 `failed`（reason=`source_missing`），不得静默重传空文件。
- group epoch 变化时，旧 transfer 的 group 信封授权不再可用：显式失败（`epoch_rotated`）并创建新的 transfer copy（新的 transfer_id / manifest 元数据）。chunk 密文本不依赖 epoch，但不得绕过 group 成员校验把旧控制信封或旧权限状态当作新 epoch 继续使用。

### 6.2 接收端

- 接收端必须有持久 chunk spool/部分块存储：每块应在校验（AEAD + cid/plain_len）通过并落盘后，才计入 `Have`。
- 接收端从加密 Offer/manifest 中取得 `file_key` 后存入受保护密钥存储；重启恢复时从那里取回。缺失时只能重新请求 Offer/manifest，不能退化为明文或猜测密钥。
- `FileAccept.Have` 从持久 chunk 集合重建，而不是内存计数器；进程重启或 LAN 连接换到 hub 后都能返回。
- 因为 chunk 按 `file_key` + content_id 加密，同一 `content_id` 的另一个 group copy 使用相同 chunk id；接收端可从共享 spool 直接填 `Have`，命中的块不再下载第二份文件字节，只登记组关系和 target 状态。该跨 group 去重是 best-effort 优化而非承诺：终态残留统一保留到 TTL（见 §6.3），被 TTL/容量回收后未命中时退化为正常重传，正确性由 CAS `Put` 幂等与 `Have` 重建保证。
- 接收中的 transfer 记录持久化（transfer_id、manifest、group、sender、已收块集合、目标文件元数据）；只有全部块到齐并整文件 `blob_id` 匹配后，才原子发布最终文件并标记 delivered。
- 收到同 transfer_id 的重复 FileOffer / ChunkFrame / FileDone 不能重复计数或回退状态。
- 接收端并发上限沿用各自设置，但状态迁移使用同一个 reducer。

### 6.3 路由切换中段的语义

```text
LAN: offer → accept(have=k) → chunks k..n-1 (中途断)
hub: offer(same transfer) → accept(have=k+r) → upload/fetch only missing chunks
```

- 因为 `FileAccept.Have` 是幂等的接收端事实，LAN 失败后 hub 重试不需要额外的「恢复握手」消息。
- sender 的 ChunkSpool 和 receiver 的 chunk spool 都不按路由或 group 分目录；同一个 chunk id 只有一份。
- 清理按滑动 TTL：从最后一次有效进展（写块、收到进度/接受）算起 24 小时无进展的未完成 target 记终态 `failed(reason=expired)`（状态词表不新增 `expired`，仅以 reason 区分）。统一回收不变量：chunk 不再被任何**非终态** transfer 引用，且（超过滑动 TTL 或轮到容量回收）时才可物理删除；任一 group copy 进入终态（`delivered/rejected/failed/cancelled`）只解除该 transfer 的引用保护，不直接删块，四个终态的残留统一保留到 TTL，容量压力下按 §6.4 的优先级回收。App 私有 spool 总容量默认 1024 MiB，**占用按唯一 chunk 计**（多个 group copy 引用同一块只占一份）；正在传入且有进展的块优先保留。清理触发：App `init()`、回到前台、网络重连恢复前、transfer 进入终态、接收新 FileOffer 之前、以及运行时每小时维护；没有对应 transfer 记录的孤儿块超过 1 小时宽限期清理。

### 6.4 设置页：存储管理

PC 与 App 的设置页都增加一个「存储管理」区域（PC 放在设置页的「文件」tab，App 作为设置页的新条目）。它管理的是**本机 chunk spool**，不涉及服务器 CAS，也不跨设备同步。

展示：

- spool 当前占用（唯一 chunk 的实际磁盘字节数）/ 当前上限；
- 可回收空间（过期、终态残留、孤儿块）和最近一次清理时间。

可配置项（本地设置，随设备保存）：

| 设置           | 默认值   | 建议校验范围                | 说明                                     |
| -------------- | -------- | --------------------------- | ---------------------------------------- |
| spool 存储上限 | 1024 MiB | 64 MiB – 8 GiB，步进 64 MiB | 超过后按下述回收策略处理，不静默写爆磁盘 |
| spool TTL      | 24 小时  | 1 – 720 小时，步进 1 小时   | 滑动 TTL，按最后一次有效进展计算         |

行为：

- 保存后立即生效并持久化。TTL 调小会立刻让过期 chunk 进入可清理集合；上限调小会立刻触发一次回收。
- 回收优先级：过期/孤儿块 → 终态残留（`delivered/rejected/failed/cancelled` 同等对待；`delivered` 在容量压力下最先被牺牲）→ 仍不够时拒绝新的 FileAccept（`storage_full`）。**不删除仍有非终态 transfer 引用且在 TTL 内、还有进展的 chunk**。终态残留被回收后，同 item 后续到达的 group copy 未命中 `Have` 时按正常重传处理（见 §6.2），不视为错误。
- 如果当前占用高于新上限且回收后仍超限，设置可以保存，但 UI 显示「已超出上限」；新 Offer 拒绝，现有非终态 transfer 继续，直到占用降到上限以下。
- 提供「立即清理」按钮，执行与自动清理相同的流程并刷新占用。
- 两端默认值、字段语义和校验一致；设置保存使用各自现有的设置持久化/API 管道（PC `SettingsUpdate`、App runtime settings）。
- 默认值沿用已确认的 24h / 1024 MiB 决策；设置字段名在实现时统一，例如 `spool_max_bytes` / `spool_ttl_hours`。

## 7. 服务器 CAS / hub 的角色

- hub 只负责队列、转发控制消息和存储 CAS；LAN 成功的文件不经过服务器 CAS、不上传块。
- 共享组文件中，**只有 target 路由决定为 hub 时**才上传缺失 chunk；上传发生在 Offer/接受流程中，沿用现有 `eager|lazy` 的语义，但不再是「共享组先上传再看 LAN」。`eager` / `lazy` 只作为**已选定 hub 路由后**的策略：`eager` 在 hub 的 Offer 前上传，`lazy` 在收到接受后上传；有 LAN 尝试时不做任何服务器预上传。
- **上传集（eager/lazy 通用）**：同一 transfer 可有多个 hub 路由 target，各自 `Have` 不同。上传集定义为「全部非终态 hub target 缺失块的并集」：每轮上传前按已知 `Have` 重算（`Have` 单调增长，并集只减不增），服务器 CAS 按 chunk id 幂等，每块至多上传一次。`transfers.bytes_done` 继续承载该并集的 transfer 级上传进度（与现有字段语义一致）；per-target 的下载进度只存在于 §8 reducer 的内存单调展示，不新增持久列。
- 同一文件的多个 group copy / 多个 target 共用 chunk 密文：块只准备一份；给 hub 的目标按接收端缺失情况上传到服务器 CAS，LAN 目标直接从 sender ChunkSpool 流。同一 chunk id 在服务器 CAS 只存一份，被多个 group/transfer 引用时由 CAS 按 chunk id 共享，不需要重复上传。
- 本地组文件永远不写服务器 CAS。
- 服务器 CAS 老块的 TTL/GC 保持不变。

## 8. 同一套状态迁移（两端共同实现）

两端使用同一张迁移表；平台代码可以分别是 Go/TypeScript，但必须由同一组契约测试校验：

| 输入事件                         | target 当前状态     | 结果                                                       |
| -------------------------------- | ------------------- | ---------------------------------------------------------- |
| FileOffer 排队                   | pending             | sending (route 选定)                                       |
| FileAccept(true)                 | sending             | sending (记录 Have，LAN 流缺失块 / hub 按 §7 缺失并集上传) |
| FileAccept(false)                | sending/pending     | rejected（终态，不回退）                                   |
| Chunk ack/进度                   | sending             | sending (单调更新 bytes_done)                              |
| LAN 可恢复失败                   | sending (route=lan) | sending (route 改 hub 或回 pending，route_epoch++)         |
| hub 当前离线                     | sending (route=hub) | pending/sending，保留现状等待重连                          |
| 滑动 TTL 到期无进展              | pending/sending     | failed（终态，reason=expired）                             |
| 全部 chunk 确认 + 全文件校验     | sending             | delivered（终态）                                          |
| 重试耗尽/永久错误                | sending/pending     | failed（终态）                                             |
| 用户取消 / FileCancel(Cancelled) | pending/sending     | cancelled（终态）                                          |

约束：

- 终态不回退（重复/迟到的 FileAccept/FileDone 不能把 `delivered/rejected/failed/cancelled` 改回 `sending`）。
- 聚合状态与原因只来自 target 行；两端聚合优先级沿用当前规则（pending/sending > partial_expired > failed > declined > cancelled > rejected > delivered > skipped）。
- 状态转移要记录 `route_epoch`，旧路由迟到事件不能覆盖新路由的进度。

## 9. 实现分层

建议两端都按下列边界组织代码，而不是把分支继续散在 UI 调用点：

```text
TransferCoordinator (跨平台契约/状态迁移；PC 在 Go service，App 在 core-ts)
  ├─ TransferStore        # 持久 transfers / file_targets / target route state；PC 与 App 均复用 core/localstore
  ├─ ChunkSpool           # 按 chunk id 内容寻址，多 group copy 共用；PC 与 App 均复用 core/cas（App 由 quicbridge 内嵌）
  ├─ ChunkRefLedger       # transfer→chunk 引用登记/解除；§6.3/§6.4 回收判定的唯一依据（两端各自持久化）
  ├─ FileKeyStore         # file_key 的受保护持久存储（PC keys.db / Android Keystore）
  ├─ LanDialer            # 已验证 peer 的直连；不包含 relay
  ├─ HubTransport         # 服务器队列 / CAS / relay
  └─ ProtocolCodec        # 现有 FileOffer / FileAccept / FileDone / FileCancel
```

- `TransferCoordinator` 只接受事件（offer/accept/progress/route failure/cancel/done）并产出状态变更 + 下一步动作；路由选择是 coordinator 的一个策略函数。
- 不把「LAN 尝试」和「hub 尝试」写成两套独立状态机；两者只是同一个 target 的两条 transport adapter。
- PC 现有的 `SendFileToLAN` / `SendFileToRelay` 不再各自 PrepareFile；改为接收已准备的 transfer/ChunkSpool，并由 coordinator 调度。App 的 `sendFileToLANPeers` / `sendSharedFileNatively` 同样收敛到 coordinator。

### 9.1 移动端 native/TS 边界（quicbridge 决策）

移动端「重数据、重 IO」的组件一律下沉 quicbridge（同进程 JNI，非独立服务），「状态机」留在 core-ts：

| 组件                                            | 归属                                                                   | 理由                                                                                                                                                                                                                             |
| ----------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ChunkSpool、ChunkRefLedger、TTL/容量清理        | quicbridge：内嵌 `core/cas` + `core/localstore`                        | Prepare 产出的密文块在 Go 侧就地落盘，整块零桥拷贝（对比：TS 持 spool 时每块要过 1~2 次 JNI 拷贝 + 数千次 RN FS promise）；批量目录扫描/回收不占 Hermes 线程；与 PC 同一份实现，杜绝第二套 spool 漂移                            |
| transfers/file_targets 账本持久化               | quicbridge：`core/localstore` 开独立 `necto-transfers.db`（事务/WAL）  | AsyncStorage 的非事务 JSON 保证不了 §8 的原子迁移与「终态不回退」；复用桌面 schema 和迁移脚本，「同名字、同含义」由代码共享而非约定达成                                                                                          |
| TransferCoordinator reducer、路由选择、退避调度 | core-ts（TS）                                                          | 协议泵（FileOffer/FileAccept/进度）与 UI 编排在 TS；reducer 下放 native 等于重写 runtime.ts 分享路径，且让 §11 的 Go/TS 契约测试变成同语言自证，失去交叉验证意义                                                                 |
| `file_key` 落盘                                 | Kotlin `SecureStore`（Android Keystore 封）                            | Keystore 只在 Kotlin 侧可达，Go .so 碰不到；prepare/upload 时按现有 group key 的同款方式过桥注入                                                                                                                                 |
| Ledger/Spool 访问                               | 窄接口 `LedgerBridge` / `SpoolBridge`（接口在 core-ts 声明，JNI 实现） | `LedgerBridge`：`applyTransition`（单事务提交状态迁移+引用变更）、`batchUpdate`、`listDueTargets`；`SpoolBridge`：`sealToFile`（Prepare→落盘一步完成）、`missingFor`（按 Have 查缺）、`prune`。错误通道沿用现有 `setCError` 模式 |

约束：

- 进度类写入节流：`bytes_done` 每 ≥1s 或 ≥1% 才持久化一次，终态迁移必须即时落账；桥两侧都不得缓存未落账的终态。
- 单写者：账本事务只从 `LedgerBridge` 进出，Go 侧由 `core/localstore` 串行化，TS 侧由 coordinator 串行派发事件，禁止双端并发写同一 transfer 行。
- iOS 降级：quicbridge 仅 Android（JNI）。`LedgerBridge`/`SpoolBridge` 契约在 core-ts 声明；iOS 无原生实现时以纯 JS 实现兜底，或明确 iOS 不支持持久续传并写进 `docs/transfer.md` 平台差异表——二者择一，不留「隐式半支持」。
- `necto-transfers.db` 存放文件名/大小等明文元数据，与桌面 `necto.db` 的 transfers 行同级，不新增秘密；`file_key` 一律进 `SecureStore`。实现时在 `docs/security.md` 补一句账本明文面。

## 10. 分阶段落地

1. **账本层**：桌面端在现有 `transfers` / `file_targets` 上补 `route` / `route_epoch` / `next_try_ms`；移动端由 quicbridge 内嵌 `core/localstore` / `core/cas` 落地持久 transfer/target 表、chunk spool 与 `LedgerBridge`/`SpoolBridge` 接口（§9.1）；两端新增 chunk 引用账本 `ChunkRefLedger`（transfer→chunk_id），PC 把 `core/cas` 的 mtime Sweep 改为引用感知；实现共享的状态迁移单元测试。
2. **加密层**：把 chunk key/AAD 改为 `file_key` + `content_id` 的格式，`FileOffer`/`ManifestOffer` 传 `file_key`（在 group 加密 body 内），新增 `FileKeyStore`；Go/TS 两端和 golden vectors 同步更新。不需要旧的 group-key 派生兼容层；开发数据可直接清空。
3. **App 接收端**：把 core-ts 内存 Map / `cacheDir` 临时态改为 quicbridge 内 `core/cas` 的可重建 `Have` 持久共享 chunk spool；接收端实现同 transfer 的幂等 FileOffer/FileAccept，并保存 `file_key`。
4. **App 发送端**：发送文件先 Plan → Prepare → target 注册，再由 coordinator 决定 LAN/hub；把 `drainPendingShares` / 历史重发 / 大文本转文件都接到同一入口。
5. **PC 发送端**：共享组文件也走 LAN-first；`SendFileTo` 只做 Prepare + 建 target，路由交给 coordinator；hub fallback 用同 transfer 重发 Offer。
6. **清理**：删除两套旧路由实现和各自 Prepare 的路径；启用基于 `ChunkRefLedger` 的滑动 TTL + 容量回收（含 `failed(reason=expired)` 兜底）；更新 `docs/transfer.md` 的「平台差异」表；回归测试和真机回归完成后再启用新默认。

## 11. 验收 / 测试矩阵

必须由共享的契约场景锁定（Go 与 TS 各跑一遍，结果相同）：

1. 共享组 LAN 成功：没有服务器 CAS 上传；target delivered。
2. 共享组无 LAN：直接 hub；eager/lazy 的行为一致。
3. LAN 在 Offer 前失败：同一 transfer 回退 hub，FileAccept.Have=[]。
4. LAN 在第 k 个 chunk 后断开：hub 重新 Offer，Have 包含前 k 个块，只补传缺失块。
5. sender 重启 / receiver 重启后继续：transfer_id、manifest、chunk id 不变；不重复分块加密。
6. 重复 FileOffer / 重复 FileAccept / 迟到 FileDone：状态不回退，不重复计数。
7. 部分 target LAN、部分 target hub；一个 target 拒收不影响其他 target。
8. FileAccept(false)、权限撤销、用户取消：不触发 hub fallback，终态正确。
9. 本地组永不走 hub CAS；共享组才允许 hub 回退。
10. group epoch 轮换 / 源文件丢失 / spool 被清理 / 滑动 TTL 到期：明确的 failed reason（`epoch_rotated`/`source_missing`/`expired`/`retry_limit`），不伪造成成功，且除 TTL/预算耗尽外 `failed` 不由中间态直接暴露。
11. 多 group 同一 item：target 聚合和 UI 词表一致。
12. 同一文件发往 N 个 group：`file_key`、chunk id 和密文相同；sender spool 只存一份 chunk，hub CAS 每个 chunk id 只存一份；新的一次发送使用新 `file_key`，不跨文件/跨发送去重；`file_key` 不出现在明文 DB/history/日志中。跨 group 去重分两种确定性场景：(a) 容量有余——第一 copy `delivered` 后残留仍在，第二 group 的 `Have` 直接命中、零字节重传；(b) 残留已被 TTL/容量回收——第二 copy 完整重传，`Put` 幂等、`Have` 重建，状态机与聚合不出错。
13. 未发布阶段不做旧 manifest/旧 transfer 兼容测试；测试覆盖全新数据路径和两端使用同一新格式即可。
14. 设置页：两端都能保存/恢复 spool 上限和 TTL；修改后立即生效；调小上限触发回收但不动有进展的活动 chunk；回收后仍超限时新 FileAccept 返回 `storage_full`；占用、可回收空间和手动清理在两端显示一致。
15. 引用账本：同一 chunk 被多个 transfer（非终态/终态混合）引用时，只有最后一个非终态引用解除且到达 TTL 或容量回收顺位才允许物理删除；存在非终态引用且有进展时不得被 sweep。PC 本地 CAS 中未登记入账的块不在 spool 回收范围内。
16. 移动端桥语义（§9.1）：进度持久化节流不超过 1s/1%，终态迁移即时落账；发送中途 kill 进程再启动，账本与 spool 无「发了但没记录」或「终态回跳」；绕开 `LedgerBridge` 的并发写被单写者约束拒绝。
17. 同组多 hub target 混合 `Have`：两个 hub target 缺失集不同（如一个保留 LAN 中断时的部分块）时，上传集按缺失并集每块至多一次；后续 target 报来增长的 `Have` 触发并集重算且只减不增；`bytes_done` 按并集推进，一个 target 的完成/拒收不影响另一个 target 的上传与投递。

## 12. 已确认决策

- 移动端 chunk spool 持久化到应用私有 `filesDir`（不是系统可清理的缓存），并显式设置 TTL 与容量上限。
- 保留 `eager/lazy`，但仅作为「已经选定 hub 路由后」的上传策略；LAN 尝试之前不允许向服务器预上传。
- LAN 超时：发现+连接 2s / 等 FileAccept 5s / 无进度 15s。
- target 重试预算 `retry_budget`：默认 5（首次不计，最多再自动重试 5 次，合计实际尝试 ≤6），按 target 计算；LAN→hub 首次回退占一次；退避 2/4/8/16/30s 写入 `next_try_ms`；hub 离线不计但受滑动 TTL 的 `failed(reason=expired)` 兜底；现有 `file.retry_count` 设置保留，语义按 §5.1 迁移（`failed` 转为终态）。
- spool：24h 滑动 TTL、1024 MiB/App 总容量；容量按唯一 chunk 计（多个 group copy 共享一块只占一份）；清理触发与按引用回收见 §6.3。
- 终态残留统一策略：任一 group copy 进入终态（含 `delivered`）只解除引用保护，物理删除一律按「无**非终态**引用 + 超过 TTL 或容量回收顺位」，四个终态规则一致；容量压力下 `delivered` 残留是第一顺位牺牲者。跨 group 去重为 best-effort，未命中退化为正常重传，不作为正确性依赖。
- expired 映射：target 状态词表不扩充；滑动 TTL 到期无进展一律记 `failed(reason=expired)`，进入 §8 迁移表并遵守终态不回退约束。
- chunk 引用账本：统一回收依赖新增的 `ChunkRefLedger`（transfer→chunk_id），随阶段 1 落地；PC `core/cas` 的 mtime Sweep 改为引用感知，只作用于入账的 transfer 块。
- 移动端分层（§9.1）：ChunkSpool/ChunkRefLedger/账本持久化归 quicbridge（内嵌 `core/cas` + `core/localstore`，独立 `necto-transfers.db`）；TransferCoordinator reducer 留在 core-ts，经 `LedgerBridge`/`SpoolBridge` 窄接口访问；`file_key` 落 Kotlin `SecureStore`；进度落账节流 ≥1s/1%，终态即时落账；iOS 以 JS 降级实现或明确排除，不留半支持。
- hub 上传语义：上传集 = 全部非终态 hub target 缺失块的并集，每块至多上传一次，`Have` 增长后重算且只减不增；`transfers.bytes_done` 固定为 transfer 级并集上传进度，per-target 下载进度不入账。
- 同一文件 item 的多个 group copy 共享 `file_key` 和 chunk 密文：chunk key 由 `file_key + CID` 派生，AAD 绑定文件级 `content_id / index / offset / ciphertext_len`，不再使用 group key 或 `transfer_id` 加密块；`FileOffer` body 仍由各 group key 加密来保护 `file_key`。group key 的生成/分发/轮换不变；不同文件或不同发送使用新 `file_key`。
- Manifest / 加密版本升到 v2；`file_key` 存在受保护密钥存储，不能明文入库。
- CAS 残余风险：接受 v2 下持有 `file_key` 的设备（含被撤销成员）在「item 存活期 + 服务器 CAS TTL」内可无 ACL 取回该 item 全部块；属 security.md 既有「无前向保密」基线内的扩大，需在 security.md 补记；本阶段不加服务器 ACL，未来收紧走服务器侧 (transfer, group, chunk) 登记校验，不动协议（见 §3.3）。
- v2 加密编码定稿：`chunk_key = HKDF-Expand(file_key, "necto/2/chunk" ‖ cid)`；AAD = `"necto/2/chunk-aad" ‖ content_id(32B) ‖ index(LE8) ‖ offset(LE8) ‖ ciphertext_len(LE4)`（固定 69B，小端，数值字段沿用 v1 宽度）；nonce 保持全零；CID 与 chunk_id 的域串/算法不变；`file_key` 走 `FileOffer` field 21。golden vectors 按此生成。
- PC 与 App 设置页都提供「存储管理」：显示 spool 占用，支持配置存储上限（默认 1024 MiB）和 TTL（默认 24 小时），保存后立即生效、持久化，并提供立即清理。
