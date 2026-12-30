# 文件投递

> 适用版本：`0.1.0-dev.1`。本文描述文件从发送到保存的当前链路、逐收件人状态与平台差异；块加密/CAS 的持久化边界见 [storage.md](./storage.md) §5，文件夹同步见 [folders.md](./folders.md)。

## 1. 模型

- 用户的一次文件发送是一个**文件 item**，使用 `origin_id` 作为跨设备逻辑身份。文件投递不走 ClipKind（协议没有 `ClipKind=file`），使用独立的 `transfers`/`FileOffer`；文件本身的哈希是 32 字节 `blob_id`（即 `FileOffer.content_id` 字段中的值）。
- 文件按组 fan-out：同一逻辑文件在不同组有独立 `transfer_id`、`transfer` 行、manifest 与收件人目标；共享 `origin_id`。
- **transfers** 表保存一次传输（组、方向、offer、manifest、进度、上传策略、接受时间）；**file_targets** 表按 `(transfer_id, peer_id)` 保存每个收件人的状态。群发文件不是“一条发送记录 + 一个总状态”。
- 与剪贴板信封的 `deliveries` 表不同，文件目标没有 `acked/expired` 状态；文件目标状态是 pending、sending、delivered、rejected、failed、cancelled。传输行状态是 offer、active、done、failed、cancelled、rejected。

## 2. 准备与分块

- 文件经 FastCDC 分块（最小 64 KiB、平均 256 KiB、最大 512 KiB）；每个块用组密钥 + CID 派生密钥加密，写入按密文哈希寻址的 CAS。普通文件投递的 AAD 绑定 `transfer_id/index/offset/ciphertext_len`，所以**普通文件在同一 transfer 内重试/续传可复用块，不能跨文件去重**。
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

- `file.upload_policy="eager"`（默认）：共享组在发 FileOffer 前上传块到服务器 CAS，接收方之后通过 `ChunkFetch` 拉缺失块；`lazy`：先发 Offer，收到接受后再上传。上传进度按块推进到 `transfers.bytes_done`，重启后从完整块边界续传。
- 当前移动端 hub 模式默认 eager，没有暴露可配置的 eager/lazy；局域网/直连在收到接受后才流块。
- 本地组（LAN 直连）不会经过服务器；共享组在桌面端依赖服务器队列/中继和服务器 CAS。桌面 LAN fallback worker 当前只重发有 delivery 行的剪贴板/状态信封，**不会自动把共享组文件改走 LAN**。移动端发送文件会优先尝试已配对 peer 的直连，失败的收件人再回退 hub；这是移动端与桌面端当前的路由差异。

### 3.2 续传与接收

- 接收端以 `FileAccept.have` 告知已有块；发送端跳过这些块。接收端可从本地 CAS 重建已收块集合，发送端按 `have` 只发缺口。
- 每次发送块都校验地址/长度/解密/`cid`/`plain_len`；最终校验总大小与整个文件 `blob_id`。任何块缺失或校验失败都不能发布为成功文件。
- 接收端先落临时文件/分块目录，完成校验后以“不覆盖”方式移到下载目录；Go 桌面重名时生成 `name (1).ext` 样式。桌面默认下载目录为空时使用系统 Downloads，`file.download_dir` 可覆盖；Android 10+ 写入 MediaStore `Downloads/Necto`，旧版写应用外部 Downloads/Necto，重名额外加 `(1)`。
- `FileAccept(false)` 拒绝、`FileCancel` 取消/中止都属于正常业务结果，发送端不应显示为传输协议故障。

### 3.3 并发与限流

- Go 接收端同时接收文件的数量受 `file.max_concurrent_incoming` 约束（默认 3，0 为不限）；超出的 offer 被接受但排队下载。内部 ChunkFetch 有批处理（每批 ≤256 块）和缺块重试退避。
- 移动端 Go 桥接收采用分批/原生暂存以降低 JS 往返；并发处理与 UI 队列以移动运行时的实际队列为准，不使用桌面端的全部配置键。
- 服务端 CAS 清理按 `retention.file_ttl_hours`（默认 24h）；它不是配额强校验，`storage.quota_bytes` 当前只展示。

## 4. 收件人状态、重试与取消

- 每个收件人有独立目标状态：
  - `pending`：已登记、尚未开始；
  - `sending`：上传/下载/确认中；
  - `delivered`：收到 `FileDone` 并保存成功；
  - `rejected`：接收端 `FileAccept(false)` 或权限/容量拒绝；
  - `failed`：校验失败/网络失败等，可自动或手动重试；
  - `cancelled`：任一端取消。
- 传输整体状态：`done` 仅在全部目标成功时成立；`failed`/`cancelled`/`rejected` 按实际失败/取消/拒绝聚合。目标终态不会因为整笔传输重试而被回滚为成功。
- 发送端自动重试仅针对 `failed` 目标，默认 5 次、0 关闭；次数在桌面本地设置/移动本地设置中保存，不在 TOML 的 `file` 组。桌面文件详情可对单个 failed 目标重试；移动端当前显示重试次数但不提供手动重试按钮。
- 桌面可取消整笔或某收件人的 pending/sending 目标；移动端可取消正在进行的分享目标或整次分享。接收端可在传输中拒收/取消。`FileCancel` 与 `FileTargetCancel` 的结果应表现为“已取消/已拒收”，不要伪装成发送失败。
- 删除/置顶文件 item 走 ItemState，只隐藏历史或改状态，不删磁盘文件、不自动取消传输。

## 5. 文件列表剪贴板与大内容

- 文件列表不是把文件内容塞进 ClipPut：发送端先发带文件清单引用的 ClipPut，再按每个文件正常发 FileOffer；接收端全部文件到达后才写系统文件列表。
- macOS 接收端支持延迟粘贴（`LazyFileClipboard`）：只把名称/大小 promise 放上剪贴板，粘贴时再物化文件列表；Windows 当前自动下载后用 `CF_HDROP` 写回，没有 `CFSTR_FILECONTENTS` 惰性实现；Android 不支持文件列表剪贴板。
- 文件列表清单本身 ≤256 KiB、最多 4096 项。移动端不接收 FileList 或无内联载荷的 blob ClipPut，会跳过。

## 6. 平台/实现差异

| 方面 | Go 桌面 / CLI | Android |
| --- | --- | --- |
| 文件发送入口 | UI 拖放/选择文件、`necto send` | 分享菜单/系统分享；历史分享 |
| 上传策略 | 共享组可配置 eager/lazy；本地直连接受后流式 | hub 默认 eager（未暴露配置）；直连接受后流式 |
| 路由 | 共享组走 hub 队列/CAS；本地组 LAN 直连；桌面共享组文件无自动 LAN 兜底 | 优先直连已配对 peer；失败目标回退 hub |
| 接收 | Go 传输层分块、校验、临时文件、下载目录 | Go 桥/原生分块、原生暂存、MediaStore 下载目录 |
| 手动重试 | 桌面文件详情只对 failed 目标重试 | 当前无手动按钮，只显示重试次数 |
| 大文件 | `file.max_file_bytes` 当前未实际使用 | core-ts 接收默认上限 128 MiB |
| 文件记录 | 与剪贴板统一内容页展示；终态记录约 30 天清理 | 内容页统一列出；本地设置/运行时清理 |

共享组文件实际依赖服务器可用的队列与 CAS；不要把“剪贴板可以 LAN 直连”推断成“任何组的文件在服务器离线时都能自动 LAN 投递”。本地组是明确的例外：它的文件只走局域网。

## 7. 当前边界

- 普通文件块不做跨文件去重；只有文件夹同步使用位置无关的加密 AAD 以支持同组/同 epoch 内跨文件去重。
- `FileOffer` 内联清单上限为 512 块/`MaxManifestBytes=512 KiB`；超限清单拒绝发送。压缩（zstd）未实现。
- 服务器 `storage.quota_bytes` 未强制，`storage.gc_grace_hours` 未使用；文件块按 mtime 的 TTL 清扫，且本地桌面/CLI 没有等价的定期 CAS 清理。
- `file.max_concurrent_incoming` 是 Go 接收端设置，移动端有自己的并发队列语义；`file.max_file_bytes` 在 Go 当前未接线，移动端默认 128 MiB 是 core-ts 的接收上限。
- 文件记录的 `file_targets` 没有级联清理；桌面启动时只清理部分终态 transfer 行，当前不会选中 rejected 状态，也不会清理其 targets。
- 发送端与接收端的 UI 聚合词表不完全一致：桌面剪贴板 deliveries 将 acked/stored 都显示为“已送达”，文件目标是独立状态，不应把两者混用。

## 8. 实现索引

- 分块、加密、CAS：`core/chunk/`、`core/cas/`、`core/manifest/`
- 清单与消息：`core/transfer/`（`messages.go`、`drop.go`）
- 发送/接收/重试/取消：`core/service/`（`files.go`、`file_*.go`、`file_lan.go`、`file_upload.go`、`direct_chunk_fetch.go`）
- 本地账本：`core/localstore/transfers.go`、`core/localstore/file_targets.go`
- 桌面 UI：`apps/desktop/frontend/src/pages/content/`、`apps/desktop/lan.go`
- 移动/原生：`apps/mobile/src/services/runtime.ts`、`apps/mobile/android/app/src/main/java/com/necto/mobile/`、`cmd/quicbridge/`、`packages/core-ts/`
