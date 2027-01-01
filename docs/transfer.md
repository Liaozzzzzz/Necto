# 文件投递

> 适用版本：`0.1.0-dev.1`。本文描述文件从发送到保存的当前链路、逐收件人状态与平台差异；块加密/CAS 的持久化边界见 [storage.md](./storage.md) §5，文件夹同步见 [folders.md](./folders.md)。

## 1. 模型

- 用户的一次文件发送是一个**文件 item**，使用 `origin_id` 作为跨设备逻辑身份。文件投递不走 ClipKind（协议没有 `ClipKind=file`），使用独立的 `transfers`/`FileOffer`；文件本身的哈希是 32 字节 `blob_id`（即 `FileOffer.content_id` 字段中的值）。
- 文件按组 fan-out：同一逻辑文件在不同组有独立 `transfer_id`、`transfer` 行、manifest 与收件人目标；共享 `origin_id`。
- **transfers** 表保存一次传输（组、方向、offer、manifest、进度、上传策略、接受时间）；**file_targets** 表按 `(transfer_id, peer_id)` 保存每个收件人的状态。群发文件不是“一条发送记录 + 一个总状态”。
- 与剪贴板信封的 `deliveries` 表不同，文件目标没有 `acked/expired` 状态；文件目标状态是 pending、sending、delivered、rejected、failed、cancelled。传输行状态是 offer、active、done、failed、cancelled、rejected。

## 2. 准备与分块

- 文件经 FastCDC 分块（最小 64 KiB、平均 256 KiB、最大 512 KiB）；每次新发送为文件 item 生成一个 32 字节 `file_key`，同一 item 的所有 group copy 共用它。块密钥为 `HKDF-Expand(file_key, "necto/2/chunk" ‖ cid)`，不再由 `group_key` 派生；文件 key 以 `FileOffer` field 21 放在 group key/epoch 加密的 body 内，不写入明文 transfer 行、history 或日志。
- v2 普通文件 AAD 是 `"necto/2/chunk-aad" ‖ content_id(32B) ‖ index(LE8) ‖ offset(LE8) ‖ ciphertext_len(LE4)`，编码后固定 **69 字节**（17+32+8+8+4；proposal 中“51B”为笔误，字段和不可能装入 51B）。它不包含 `transfer_id` 或 group epoch，所以同一 item 跨组的 chunk 密文与 `chunk_id = BLAKE3(ciphertext)` 完全相同，重试、续传和 LAN→hub 切换不重新加密；新的一次发送会生成新 `file_key`，不做跨文件/跨发送去重。
- 清单（manifest）包含文件名、大小、chunk 列表（offset/len/chunk_id/plain_len/cid）等，并在加密信封内传输；`manifest_id = BLAKE3(canonical_manifest_cbor)`。CFCB/压缩标记当前只支持 `CompressNone`，`CompressZstd` 未实现。
- 当清单 ≤512 个块时，`FileOffer` 内联块引用和 manifest；超过 512 块则只带 digest/count，由接收端返回 `FileAccept.need_manifest=true` 后，发送端用 `ManifestOffer` 补发清单。manifest 本身硬上限 512 KiB，超过会拒绝发送，而不是假装支持。
- 文件名/相对路径经过安全检查：去掉路径穿越、NUL、Windows 保留名等；接收端不得用对端给定的名字直接覆盖本地已有文件。

## 3. 投递流程

典型流程：

```text
发送端                              接收端
PrepareFile / chunks -> CAS
FileOffer ------------------------->
                                  校验权限/容量/策略
<------------------------------- FileAccept（可带 have / need_manifest / 拒收）
（若 need_manifest）ManifestOffer -> ... 重发清单
ChunkFrame / ChunkFetch ---------->
                                逐块校验 -> 重组 -> BLAKE3 校验
<------------------------------- FileDone（成功）或 FileCancel（失败/取消）
```

### 3.1 Eager / lazy

- 统一路由目标是“先选路由，再执行该路由的 eager/lazy”：`eager`/`lazy` 只对已经选定 hub 的 target 生效，选择 LAN 或尚在 LAN 尝试时不得预上传到服务器 CAS。上传集是同一 transfer 的全部非终态 hub target 缺失块的并集（`Have` 变化会重算），进度记在 `transfers.bytes_done`。
- **实现状态**：桌面 `SendFileTo` 主路径已按 target 先尝试身份固定的 LAN 直连；LAN 成功的 target 不进入 hub 队列、不上传服务器 CAS；共享组 LAN 可恢复失败回退同一 transfer 的 hub，`FileAccept(false)` 不回退；无 hub 时 target 保持 pending/`next_try_ms`，重连/ticker 再发同一 Offer。LAN 发现/连接 2s、Offer 接受 5s、开始传块后的阻塞写/等 FileDone 15s 均会触发恢复路径；滑动 TTL 到期由桌面周期维护落成终态 `failed(reason=expired)`。hub 上传按 target 缺失集合的并集计算。文件列表/大内容剪贴板的旧内部载体仍有独立旧路径。
- 移动端同样可配置 `upload_policy`（默认 eager）：`sendFile` 支持 eager/lazy，`sendFileStream`/`sendPreparedFile` 强制 eager；直连在收到 `FileAccept` 后才流块。当前移动端 hub 上传仍按整文件发送，lazy 没有按 `FileAccept.have` 过滤、也没有多 target 的缺失并集（桌面有 `uploadOutgoingDropUnion`）。
- 两端都 LAN 优先：共享组可恢复失败回退同一 transfer 的 hub，本地组只走 LAN；服务器离线且无直连时 target 保持 pending 等重连。剩余路由差异：移动端 `connectPeer` 的候选里 relay 也会被记成 `route=lan`（桌面只把身份校验过的直连算 LAN）。

### 3.2 续传与接收

- 接收端以 `FileAccept.have` 告知已有块；发送端跳过这些块。接收端可从本地 CAS 重建已收块集合，发送端按 `have` 只发缺口。
- 每次发送块都校验地址/长度/解密/`cid`/`plain_len`；最终校验总大小与整个文件 `blob_id`。任何块缺失或校验失败都不能发布为成功文件。
- 接收端先落临时文件/分块目录，完成校验后以“不覆盖”方式移到下载目录；Go 桌面重名时生成 `name (1).ext` 样式。桌面默认下载目录为空时使用系统 Downloads，`file.download_dir` 可覆盖；Android 10+ 写入 MediaStore `Downloads/Necto`，旧版写应用外部 Downloads/Necto，重名额外加 `(1)`。
- `FileAccept(false)` 拒绝、`FileCancel` 取消/中止都属于正常业务结果，发送端不应显示为传输协议故障。
- LAN 文件会话上的 `FileCancel`（包括 App 用户拒收发来的 `FileCancel(Rejected)`）是终态决定：桌面协调式发送在等待 accept/流块/等 FileDone 期间并发读取该连接，收到后按 `fileCancelTargetOutcome` 落 `rejected(recipient_declined)` 等终态并立即停发，**不回退 hub、不消耗重试预算**；不能把它当作 `lan_accept_timeout`/`lan_stream_interrupted` 之类的可恢复失败。

### 3.3 并发与限流

- Go 接收端同时接收文件的数量受 `file.max_concurrent_incoming` 约束（默认 3，0 为不限）；超出的 offer 被接受但排队下载。内部 ChunkFetch 有批处理（每批 ≤256 块）和缺块重试退避。
- 移动端 Go 桥接收采用分批/原生暂存以降低 JS 往返；接收并发同样受 `maxConcurrentIncomingFiles` 约束，但由 Runtime 的进程级共享 `IncomingFileLimiter` 调度（所有 hub/direct session 共用同一组槽位）。
- 服务端 CAS 清理按 `retention.file_ttl_hours`（默认 24h）；它不是配额强校验，`storage.quota_bytes` 当前只展示。

## 4. 收件人状态、重试与取消

- 每个收件人有独立目标状态：
  - `pending`：已登记、尚未开始；
  - `sending`：上传/下载/确认中；
  - `delivered`：收到 `FileDone` 并保存成功；
  - `rejected`：接收端 `FileAccept(false)` 或权限/容量拒绝；
  - `failed`：终态（校验失败、TTL 到期、重试耗尽等）；是否可再次发送由手动重试决定；
  - `cancelled`：任一端取消。
- 传输整体状态：`done` 仅在全部目标成功时成立；`failed`/`cancelled`/`rejected` 按实际失败/取消/拒绝聚合。目标终态不会因为整笔传输重试而被回滚为成功。
- 统一契约：可恢复失败期间 target 保持 `pending/sending`，按 `next_try_ms` 退避（2/4/8/16/30s）调度；`retry_budget` 默认 5，0 关闭自动重试，耗尽后才是终态 `failed(reason=retry_limit)`。LAN 的首次 LAN→hub 回退消耗一次预算；已实际运行但失败的 hub 尝试使用同一个 `hub_recoverable_failure` 事件并消耗预算；单纯 hub 离线是 `hub_offline` 等待，不消耗预算；滑动 TTL 到期会记 `failed(reason=expired)`。终态（含重复/迟到事件）不得回退。
- 有效上传/接收进度（`bytes_done` 推进）会同时刷新该 transfer 的 chunk_refs `last_progress_at_ms` 与全部非终态 target 的进展时间；仅“有数据进展”才刷新，重复/迟到事件和 hub 离线等待不延长 TTL。桌面在 `setOutgoingProgress` 内做这两件事；移动端由 `onFileProgress` 在一次 `updateTransferProgress` 成功后调用 `touchTransferProgress`（原生同款 `TouchChunkRefsForTransfer`+`TouchAllFileTargetsProgress`）。
- **实现状态**：`core/transfer/coordinator.go` 与 `packages/core-ts/src/transfer_coordinator.ts` 提供同构的纯 reducer（`ApplyTargetEvent`/`applyTargetEvent`、`AggregateTargetOutcomes`/`aggregateTargetOutcomes`），并由 `tests/vectors/target-coordinator-01.json` 的共享行为向量由 Go 与 TS 测试各跑一遍；`file_targets` 已增加 `route/route_epoch/next_try_ms/last_error/last_progress_at_ms/retry_budget/bytes_done`。**该 reducer 目前不是两端的唯一执行引擎**：桌面主路径的状态迁移仍在 `core/service` 的命令式分支 + localstore 原语（Go reducer 生产代码未调用）；移动端只在 `offer_queued`/`lan_recoverable_failure` 走 reducer，其余终态直接 `setTargetState` 写账本。因此把它视为共享契约与参考实现，而不是“两端都只通过它调度”。桌面重连与 ticker 按 `next_try_ms` 恢复非终态 target，`failed` 不再触发自动重发；桌面与移动端都可手动重试 failed target（重置计数、清空 route 并令其在 now 立刻到期，由正常路由器重跑 LAN-first/hub）。移动端 `hub_offline` 等待不消耗重试预算，与桌面一致。
- 桌面可取消整笔或某收件人的 pending/sending 目标；移动端可取消正在进行的分享目标或整次分享。接收端可在传输中拒收/取消。`FileCancel` 与 `FileTargetCancel` 的结果应表现为“已取消/已拒收”，不要伪装成发送失败。
- 删除/置顶文件 item 走 ItemState，只隐藏历史或改状态，不删磁盘文件、不自动取消传输。

## 5. 文件列表剪贴板与大内容

- 文件列表不是把文件内容塞进 ClipPut：发送端先发带文件清单引用的 ClipPut，再按每个文件正常发 FileOffer；接收端全部文件到达后才写系统文件列表。
- macOS 接收端支持延迟粘贴（`LazyFileClipboard`）：只把名称/大小 promise 放上剪贴板，粘贴时再物化文件列表；Windows 当前自动下载后用 `CF_HDROP` 写回，没有 `CFSTR_FILECONTENTS` 惰性实现；Android 不支持文件列表剪贴板。
- 文件列表清单本身 ≤256 KiB、最多 4096 项。移动端不接收 FileList 或无内联载荷的 blob ClipPut，会跳过。

## 6. 平台/实现差异

| 方面         | Go 桌面 / CLI                                                                                                               | Android                                                                                                                                                                                                      |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 文件发送入口 | UI 拖放/选择文件、`necto send`                                                                                              | 分享菜单/系统分享；历史分享                                                                                                                                                                                  |
| 上传策略     | 共享组可配置 eager/lazy；仅 hub 路由生效                                                                                    | 同一设置项 `upload_policy` 可配 eager/lazy；仅 hub 路由生效                                                                                                                                                  |
| 路由         | 共享组 LAN 优先，可恢复失败用同一 transfer 回退 hub；本地组严格 LAN；eager/lazy 只对已选 hub 的 target 生效；relay 不算 LAN | 同一 target 状态机：LAN 优先，可恢复失败经 reducer 回退同 transfer 的 hub；上线/重连/2s ticker 按 `next_try_ms` 恢复先选路由的 target。剩余差异：经服务器 relay 的直连会话仍记 route=lan；hub 上传无缺失并集 |
| 接收         | Go 传输层分块、校验、临时文件、下载目录                                                                                     | Go 桥/原生分块、原生暂存、MediaStore 下载目录                                                                                                                                                                |
| 手动重试     | `RetryFileTarget`（文件详情）只对 failed 目标：清零计数与 route、令其立刻到期，由正常路由器重跑 LAN-first/hub               | 同一数据模型：`resetTargetManual` 重置为 pending、清空 route、`next_try_ms=now`，内容详情 failed 收件人行提供“重试发送”；恢复走 `resumeLedgerOutgoingTransfers`                                              |
| 大文件       | `file.max_file_bytes` 只限入站接收，出站不限                                                                                | 同 `maxFileBytes` 默认 128 MiB，同样只限入站                                                                                                                                                                 |
| 超时         | LAN dial 2s（总）、等 FileAccept 5s、开始流块后无进度 15s、等 FileDone 15s                                                  | 同值：地址选择共用一个 2s 总预算、直连 FileAccept 5s、单块写入/FileDone 无进度 15s、原生直传断流 15s                                                                                                         |
| 文件记录     | 与剪贴板统一内容页展示；终态记录约 30 天清理                                                                                | 内容页统一列出；本地设置/运行时清理                                                                                                                                                                          |

共享组文件实际依赖服务器可用的队列与 CAS；不要把“剪贴板可以 LAN 直连”推断成“任何组的文件在服务器离线时都能自动 LAN 投递”。本地组是明确的例外：它的文件只走局域网。

iOS 当前没有 quicbridge 的持久 `necto-transfers.db` / `SpoolBridge` 实现，**明确不支持跨进程持久续传**；它只能依赖连接内内存状态，不能把它描述为与 Android 对等的持久文件续传。`MobileRuntime.init()` 在没有原生模块时直接进入 error 阶段，`MemoryTransferLedger` 只在测试/缺 QuicBridge 的异常构建里构造，不能当作可用的 iOS 降级路径。Android 运行时已接入持久账本、加密 chunk spool、FileDone 逐 peer 回写和上线后的同 transfer 恢复；旧的 direct in-memory resume cache（`fileResumeStore` / `directFileResume`）已删除，direct JS 路径也只从 `incomingChunkSpool` 恢复。

## 7. 当前边界

- 普通文件块不做跨文件去重；只有文件夹同步保留位置无关的 v1 加密 AAD（`necto/1/chunk`、group key 派生），与一次性投递的 v2 file-key 格式分离。
- `FileOffer` 内联清单上限为 512 块/`MaxManifestBytes=512 KiB`；超限清单拒绝发送。压缩（zstd）未实现。
- 服务器 `storage.quota_bytes` 未强制，`storage.gc_grace_hours` 未使用；hub CAS 仍按 mtime TTL 清扫。本地转义块由新增 `core/spool` 按 `chunk_refs` 引用账本清理（只管理已登记 transfer 块，不触碰未入账 CAS 文件）；桌面/移动的存储管理 UI、设置持久化、启动/前台/重连/周期清理均已接线。
- `file.max_concurrent_incoming` 与 `file.max_file_bytes` 双端同名同义：Go 接收端与 App 的共享 `IncomingFileLimiter`/接收上限都从这里取值。
- 文件记录的 `file_targets` 没有级联清理；桌面启动时只清理部分终态 transfer 行，当前不会选中 rejected 状态，也不会清理其 targets。
- 发送端与接收端的 UI 聚合词表不完全一致：桌面剪贴板 deliveries 将 acked/stored 都显示为“已送达”，文件目标是独立状态，不应把两者混用。

## 8. 实现索引

- 分块、加密、CAS：`core/chunk/`、`core/cas/`、`core/manifest/`
- 清单与消息：`core/transfer/`（`messages.go`、`drop.go`）
- 发送/接收/重试/取消：`core/service/`（`files.go`、`file_*.go`、`file_lan.go`、`file_upload.go`、`direct_chunk_fetch.go`）
- 本地账本：`core/localstore/transfers.go`、`core/localstore/file_targets.go`
- 桌面 UI：`apps/desktop/frontend/src/pages/content/`、`apps/desktop/lan.go`
- 移动/原生：`apps/mobile/src/services/runtime.ts`、`apps/mobile/android/app/src/main/java/com/necto/mobile/`、`cmd/quicbridge/`、`packages/core-ts/`

## 9. 统一文件发送落地进度

- 已落地：`core/localstore` v2 迁移（target 路由/退避字段与 `chunk_refs`）、`file_targets.retry_budget` v3 迁移、`core/keystore` `file_keys` 封装存储、`core/spool` 引用感知清理、Go/TS 双端 target reducer 与 69B v2 AAD、`FileOffer` field 21、桌面多 group 单次 `PrepareFile` + `ForGroupCopy` 共享 chunk、Go/TS 的 FileOffer/ChunkFrame 编解码 v2 与 desktop/native bridge 参数升级。明文 `transfers.offer` 不再保存 `file_key`。桌面和移动设置页已有存储管理/Spool 上限与 TTL 输入；桌面可立即清理。
- Android 已有可用的 `transferRequest` 原生 JSON 桥：独立 `necto-transfers.db`、`core/localstore`/`core/cas`/`core/spool`、TS `NativeTransferBridge` facade、Kotlin/JNI 入口；运行时初始化会打开 `filesDir/transfers` 并在 init/reconnect/修改 spool 设置时执行清理，桌面会在启动/重连执行清理。
- Android 四个 ABI 的 `libquicbridge.so` 已用当前 Go/C/JNI 源码重新构建；`:app:compileDevDebugKotlin` 在本地 Android 工具链通过。
- 移动端发送已接入规划持久化：`DeviceSession` 在首个 `FileOffer` 发出前调用 `onFilePlanned`；运行时将 transfer/target/route/chunk_refs 写入原生账本，并用 Android Keystore 的 `sealSecret` 保存文件级 key。同一文件 item 的多 group copy 复用同一个 `fileKey`、CID 与 chunk id。`onFileFinished(ok)` 在成功 FileDone 或失败/拒收/取消异常上都会调用；`onFileTargetDelivered` 还会按认证的 FileDone sender 逐 peer 回写每个 target 的状态，全部 target 终态后聚合 transfer。单一 target 的明确 reject/cancel/receiver-failed 也回写相应终态，可恢复网络错误保持非终态。桌面/移动设置页和启动/前台/重连/每小时清理入口已接线。
- 移动端接收（hub 与 direct/native 路径）都已接入持久 `core/cas` spool：hub JS 路径用 `incomingChunkSpool`；direct native 路径在 `receiveFile.consume` 验证并写暂存文件后持久化 ciphertext/chunk_refs。重开接收时从 CAS spool 解密验证并预填 plaintext staging，同时返回 `have`，因此 `FileAccept.Have` 会跳过已收 chunk；若 spool 已含全部 chunk，native 在 open 时完成 hash 并返回 `complete/blobId`，JS 发出 FileAccept 后即可直接收尾并回 FileDone，无需任何 ChunkFrame。cacheDir 仅保留最终暂存 plaintext 文件，不再是续传状态来源。
- 接收方在 FileAccept 前执行 spool 容量准入：桌面按缺失 ciphertext 字节投影，先执行引用感知 sweep；仍超限则返回 `FileAccept(false, reason=storage_full)`。移动端 `DeviceSession.spoolCanAdmit` 同样先 sweep 再判断 `used_bytes + required <= max_bytes`。发送端把 `storage_full` 映射为 `failed(reason=storage_full)`，不误报为普通拒收。
- 移动端跨进程发送恢复：运行时上线后会从持久账本读取非终态 outbound transfer，解密已保存的 file_key、重建同一 FileOffer/manifest，并通过 `DeviceSession.resumeFileOffer` 重新发出同一 transfer 的 FileOffer；只从持久 CAS spool 取出 `FileAccept.Have` 缺失的 sealed chunks 上传，不重新分块/加密。发送端 chunk 在 `sendFile`、stream、native prepared 路径均写入 spool。恢复时若 group epoch 已轮换或 spool 缺块，会落成 `failed(reason=epoch_rotated/source_missing)`，不留在 pending 等 TTL。
- 移动端发送进度经 `DeviceSession.onFileTransferProgress` 节流后落账：至少相隔 1s 或新增 ≥1% 才写 `updateTransferProgress`；达到文件总大小时立即写。终态仍由 `onFileFinished` / `onFileTargetDelivered` 即时回写，不等待节流窗口。
- 移动端自动恢复同时覆盖 `route=hub` 与 `route=lan`：恢复 hub target 使用当前 hub session；LAN target 通过 `connectPeer` 的 direct session 用同一 Offer/spool 续传，local group 保持 `allowRelay=false`，不回落 hub。
- `NativeTransferBridge` 在 TS 侧用 FIFO 队列串行派发每次 native 请求；Go 侧 `core/localstore` 自身串行化事务，对应 §9.1 的单写者约束，并发进度/终态写入不会交错执行。
- 移动端 spool 维护现在同时执行滑动 TTL：按当前 `spool_ttl_hours` 调 `expireTargets(cutoff, now)`，超时非终态 target 落为 `failed(reason=expired)`；随后把全部 target 已终态的 active transfer 按 failed > rejected > cancelled > done 聚合并立即落账。
- 接收方因 `epoch mismatch` 拒绝旧 epoch 的 FileOffer 时，桌面和移动端都把 sender 侧 target 归为 `failed(reason=epoch_rotated)`，不再误记为 `rejected(file_unsupported)`。
- 不再保留旧版文件续传 cache 兼容层：旧 direct `fileResumeStore` 已删除；direct 路径只通过持久 `incomingChunkSpool` 重建 Have。
- `content_id` 固定为完整明文的 BLAKE3 身份：`sendFileStream` / `sendPreparedFile` 必须显式携带；移动端在 native-prepared/stream 发送前用 bounded chunks 计算一次稳定 id，再传给所有 group copy/重试，避免 PC 已有 item 时重试报 `content_id mismatch for item`。
- PC 文件详情不再显示发送用的单独整体进度条，改为与 App 一致在收件人行内显示进度；接收中的进度显示保留。全局传输进度仍由底部进度 Dock 展示。
- LAN 协调发送路径在 FileAccept.Have 之后按实际发出的 plaintext 字节持续写 `bytes_done`（`already-have` 部分也计入起始进度）；失败/重试/路由变化统一触发 `OnTransferChanged`，使 PC Dock、任务管理和详情同步刷新。任务管理的多收件人目标统一显示 transfer 级进度，移动端任务卡底部信息允许换行，不再溢出。
- 桌面主动建立的 LAN 会话也安装 `SetChunkHandler`（`HandleDirectChunk`），App 复用该会话回发文件时不会再因 `BLOB_CHUNK requires a handler` 被 QUIC 关闭；同时 `DesktopApp.SendFiles` 不再用 30s 总超时截断整个多 group fan-out，避免后续 group 尚未建账就被取消。
- 收到 App 的 `FileCancel(Rejected)` / `CancelFileTarget` / `CancelTransfer` 后，会取消对应 target 的 active LAN attempt：chunk 循环与 FileDone 等改用 per-attempt context，并在每块前检查 target 已终态。hub 并集上传也每块重读 target 状态，全部 target 终态后立即停止，不会因 accepted 为空而误判为 eager 预上传而继续传完剩余块。
- PC 多 group 发送改为与 App 一致的两阶段：先把所有 group 的 transfer / target / chunk_refs 全部落库并记录 item group，再逐一做 LAN/hub 路由；第一个 group 的慢速 LAN 传输不再阻塞后续 group 建账。新增“第一个 LAN dial 被阻塞时两个 group 都已有 transfer/target”的回归测试。
- LAN 重传进度按 transfer size 封顶，`bytes_done` 不会因重试再次累加而超过文件大小；成功结算时统一写为文件大小。
- 桌面新增 `file.max_concurrent_outgoing`（默认 3，`0` 表示不限制，设置页“文件与数据”可改）：所有 group copy 仍先全部落库，随后并发执行 LAN/hub 路由，由 Service 级 outgoing limiter 限流；due-target 重试也使用同一 limiter，槽满则下一 tick 再试，不阻塞 incoming 维护。
- 移动端持久账本重试 ticker（2 秒）：只处理 `nextTryMs > 0 && nextTryMs <= now` 的非终态 target；初始分享、恢复与转发失败都走同一套 `recordLedgerTargetFailure`（共享 reducer + recordRetry + route epoch），耗尽预算后落 failed 并结算 transfer。旧的 `ShareTransferProgress` / `shareTransfer` 内存投影、`shareRetryTimer`、history 重试计数和原生 ShareInbox 重试队列已全部删除；原生分享队列只负责首次 intake，失败后由账本/spool 恢复同一个 transfer。移动端 UI（任务列表、全局进度条、内容详情）只读 `RuntimeSnapshot.fileTransfers`，它由双端同构的投影函数从 `transfers`/`file_targets` 生成。移动端接收并发改为进程级共享 `IncomingFileLimiter`（不再由每个 DeviceSession 持有/设置上限），发送侧使用 Runtime 级 `OutgoingFileLimiter`，与桌面 Service 级 limiter 语义一致。桌面设置页补齐与移动端一致的 `upload_policy`、`auto_accept`、`max_file_bytes`、`max_concurrent_outgoing` 与 spool 策略字段。
