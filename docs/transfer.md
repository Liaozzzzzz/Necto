# 分块传输与文件投递（细化）

> 配套：[design.md](../design.md) §8、[protocol.md](./protocol.md) §5.3/§7.4、[storage.md](./storage.md) §5、[decisions.md](./decisions.md) ADR-0008/0012/0016。
> P0 范围：**drop 投递**（一次性发送，发完即忘）。`sync` / `backup` 是 P2，本文只给接口预留。

---

## 1. 三种模式分开（design §8.2 的落地）

```go
enum TransferMode { Drop, Sync, Backup }   // P0 只实现 Drop
```

- **Drop**：一个 `FileOffer` + 块流 → 接收方落盘。无冲突概念。完成后发送方可释放种子。
- **Backup**（P2）：本端 → NAS，带版本；单向。复用块层与清单，但与 Drop 不共用状态机。
- **Sync**（P2）：双向、文件夹级；需要 `ManifestExchange` + 冲突。**不要**把它做成 Drop 的特例。

**共享的只有**：分块器、块加密、清单格式、块 CAS。状态机各写各的。

---

## 2. 分块（CDC）

### 2.1 参数

| 参数 | 值 | 说明 |
|---|---|---|
| 算法 | FastCDC（纯 Go 实现；或按 FastCDC 2020 规范自实现），**归一化分块开** | |
| min | 64 KiB | |
| avg | 256 KiB | |
| max | 512 KiB | |
| 归一化 | 开（`normalized_chunking`） | 防"插入一个字节导致整段重切" |
| 小文件直通 | **< 64 KiB 不做 CDC** → 1 块 | 避免 overhead，见 storage.md §8 |

- 块上限 512 KiB + AEAD 16 B tag 仍 < 1 MiB 帧上限（ADR-0012）。**这是硬约束**：改 max 要同时看帧上限。
- `avg` 选 256 KiB 的取舍：块小 → 增量粒度细、去重好，但元数据与请求多；块大 → 省内存，但改 1 个字节要传 256 KiB。design 的验收是"改 1 MB 传 1 MB"，256 KiB 够。
- **对同一文件的分块结果必须确定**（跨平台相同）：分块器的参数与版本写进 `manifest.chunker` / `chunker_version`；升级分块器 → 老清单仍能解（清单里带每块 `offset/len/id`，不依赖重算切点）。**切点不靠第三方库的默认值**：参数由自己固定，golden 向量冻结（[testing.md](./testing.md) §4）。

当前 v1 Go 实现的固定参数：`gear[i] = LE64(BLAKE3("necto/1/chunker/gear" ‖ byte(i))[:8])`；每个块从 `fp=0` 重算 `fp = ((fp<<1)+gear[b]) mod 2^64`，先滚入前 `MinSize−1` 字节，从第 `MinSize` 字节起检查切点；大小 `<AvgSize` 用 mask `(1<<20)−1`，`≥AvgSize` 用 mask `(1<<17)−1`，`(fp&mask)==0` 即切；到 `MaxSize` 仍无切点则强制切。最后一块可短于 `MinSize`，空文件不产生块。

### 2.2 流式分块

- 边读边切，**不把整个文件读进内存**。`Chunker.Next()` 返回一块 `[]byte`（下一块）。
- 读缓冲 ≥ 2×max（1 MiB）。
- 文件在传输中被改写：记录 `(size, mtime)` 启动前；完成后若变化 → 拒绝交付，报"文件已变化"（重新 offer）。**不要**把混合读到的块拼成一个文件。

---

## 3. 块加密与去重（ADR-0008）

```
plain_chunk                  ← 明文块，len ∈ [64 KiB, 512 KiB] 或 小文件 <64 KiB
cid          = BLAKE3("necto/1/cid" ‖ plain_len(LE4) ‖ encoded_chunk)  // 32 B，收敛密钥输入
chunk_key    = HKDF-Expand(knot_key[epoch], "necto/1/chunk" ‖ cid, 32)
aad          = transfer_id ‖ index(LE8) ‖ offset(LE8) ‖ chunk_len(LE4)
cipher       = XChaCha20-Poly1305(chunk_key, nonce = [0u8;24], encoded_chunk, aad)
chunk_id     = BLAKE3(cipher)                          // NAS 看到的地址
```

`encoded_chunk` 在 `compress=0` 时就是 `plain_chunk`，压缩时是压缩后的字节；`plain_len` 是未压缩长度。

- **固定 nonce 是安全的**，因为同一段明文永远得到同一个 `chunk_key` → 同一密钥下只加密一次（确定性），不存在 (key, nonce) 重用。这是收敛加密的标准做法。
- `chunk_id` 用**密文**哈希：NAS 去重不需要知道明文哈希（否则短内容可被猜测确认）。
- `chunk_key` 由 `knot_key[epoch]` 派生 → 不知道 `knot_key` 就推不出密钥（HKDF 需要 ikm）。但**已知明文猜测**是收敛加密的固有限制：攻击者若猜到完整明文，可算出 `chunk_key` 与 `chunk_id`，与 NAS 上的密文比对确认。加随机 salt 可缓解，但那会破坏去重。**接受此限制，记入威胁模型**。
- **同一 epoch 内**才去重（跨 epoch 密钥不同 → 密文不同）。轮换后旧块不重加密（懒重加密，[security.md](./security.md) §5.3）。

### 3.1 压缩

- `FileOffer.compress = 1 (zstd)`：**每块单独压缩**，在分块之后、加密之前——`plain_chunk → zstd → BLAKE3(compressed) → 加密`。
  - 去重：同一块内容得到同一压缩结果（zstd 确定性）。
  - 好处：不需要整文件压缩（内存/流式）；压缩粒度与块一致。
  - 代价：小块的压缩率不如整文件（可以接受）。
  - `ChunkRef.len` 是压缩后的长度（送进加密的字节数）；`plain_len` 是未压缩长度；`compress` 在清单里标记。**接收端要先解密再解压**。
- P0：**默认不压缩**（`compress=0`）。压缩是 P1 的优化项（若做，必须保证确定性 + 有 zstd bomb 上限：解压超过 `plain_len * 32` 就中止）。

---

## 4. 清单

### 4.1 结构（CBOR，整数键 map）

```
Manifest = {
  1: version (u8)                 // = 1
  2: name (tstr)                  // 单段文件名
  3: size (u64)                   // 原始明文大小
  4: chunker (u8)                 // 0 = fastcdc-256k-normalized, 1 = whole-file
  5: epoch (u32)                  // 生成此清单的 key epoch
  6: chunks (array<ChunkRef>)
  7: mime (tstr | null)
  8: created_at_ms (i64)
  9: compress (u8)                // 0 none 1 zstd
}
ChunkRef = { 1: offset (u64), 2: len (u32), 3: chunk_id (bstr32),
             4: plain_len (u32), 5: cid (bstr32) }
```

- 清单在**内容层加密**（`k_manifest[epoch]`，AAD = knot_id ‖ epoch ‖ "manifest"）后存 NAS：`manifests.body`。
- `manifest_id` = `BLAKE3(plaintext_manifest_cbor)`，**也**就是 `manifest_digest`。
- `FileOffer.manifest_digest = manifest_id`；小清单直接内联（`chunks` 数组放进 FileOffer）。
- **块号 → (offset,len)** 映射在清单里，接收端不需要重算分块。

**ChunkRef 五字段**：

| # | 字段 | 类型 | 说明 |
|---|---|---|---|
| 1 | `offset` | u64 | 明文偏移（原始文件） |
| 2 | `len` | u32 | 压缩后、加密前的长度（送进 AEAD 的明文长度） |
| 3 | `chunk_id` | bstr(32) | `BLAKE3(ciphertext)`，CAS 地址 |
| 4 | `plain_len` | u32 | 未压缩长度（= 这块在原始文件里的长度，用于最终 size 校验） |
| 5 | `cid` | bstr(32) | 收敛密钥输入，`BLAKE3("necto/1/cid" ‖ plain_len(LE4) ‖ compressed_bytes)` |

> **为什么 `cid` 必须在 ChunkRef 里**：解密块要用 `chunk_key = HKDF(knot_key[epoch], "necto/1/chunk" ‖ cid)`。
> 接收端只有拿到 `cid` 才能派生密钥。`chunk_id`（密文哈希）只是 NAS 的 CAS 地址，推不出 `cid`。
> `cid` 是明文块哈希，只存在于**加密后的清单**里：NAS 看不到它，组成员本来就能看到内容。
> 压缩与否会改变 `cid`（`compress` 在清单里，所以可解）。

### 4.2 传输完成时的校验

1. 每个块：用 `chunk_key(ChunkRef.cid)` 解密 → 解压（如压缩）→ `BLAKE3("necto/1/cid" ‖ plain_len(LE4) ‖ compressed_bytes) == cid`；密文 `BLAKE3(ciphertext) == chunk_id`。
2. 全文件：解压后拼接，算 `BLAKE3` == `FileDone.blob_id`，且总长 == `size`。
3. 任何一步失败 → `FileCancel(checksum_mismatch)`；已写入的临时文件删除。

---

## 5. 文件投递（drop）时序

```
发送方 A                                            接收方 B（可离线）
  │ 读文件 → CDC → 每块 cipher → 写本地 chunks 缓存     │
  │ 清单元数据 → manifest_id                            │
  │ 先把所有块上传到 NAS（CAS）                          │
  │  ├─ 每块：BLOB_CHUNK(transfer_id, index, offset, …) │
  │  ├─ NAS 按 chunk_id 去重落盘（已存在就不写）          │
  │  └─ 全部成功后（或放后台并发）                        │
  │ FileOffer{transfer_id, name, size, chunk_count,      │
  │           manifest_digest, chunks, …}  → NAS 队列     │
  │◀─ EnvelopeAck ─                                     │
  │              NAS 存 offer 直到 B 上线                 │
  │                                                     │
  │                                     B 上线 → FileOffer
  │                                     B 看 chunk_id 有本地已有哪些 → FileAccept{have}
  │ FileAccept → A（经 NAS 转发）                          │
  │ A 只发 B 没有的块（块流，批量）                         │
  │ 块全部到达 → B 校验 → FileDone{blob_id, ok}            │
  │ A 收 FileDone → deliveries 更新                       │
```

### 5.1 谁上传到 NAS、什么时候

两个可选策略（`file.upload_policy`）：

| 策略 | 行为 | 默认 |
|---|---|---|
| `eager`（默认） | A 在发 `FileOffer` **之前**把块上传 NAS；offer 只在块都在 NAS 后发 | ✅ |
| `lazy` | 只发 offer（带清单），B 接受后才让 A 传块（A 必须在线） | 可选 |

- **默认 eager** 的理由：design 信条 #1（NAS 常在线，A 可以下线）。`lazy` 只适合"两端都在线"的 LAN 场景，能省 NAS 存储。
- 但 eager 的问题是：A 传完 500 MB 后 B 才上线，NAS 要一直存着（`ttl` 默认 24 h 或直到取走）。
- **块的上传是 `BLOB_CHUNK`，但 `transfer_id` 用 A 生成的**；NAS 只按 `chunk_id` 存，不关心谁传的（去重）。**NAS 需要知道这些块属于哪个 offer 才能做 GC**：`FileOffer` 里带 `chunks` → NAS 建 `chunk_refs(ref_kind=1, ref_id=transfer_id)`。**在 offer 到达前**，先到的块没有 ref → `gc_after_ms = now + 24h`（宽限），offer 到达后被引用（清 gc_after）。

### 5.2 接收方

1. 收 FileOffer → 读清单（内联或 `ClipFetch`/`FileChunk` 流的 metadata 帧拿）。
   - P0 若清单超过 offer 限额：`FileAccept{need_manifest:true}` → A 回一个控制信封（`FileOffer` 的第二段，`chunks=null` 时单独发清单，类型仍 `FileOffer`、`manifest` 内联或 `manifest_ref` 为 blob）。
2. 若 `drop.mode=drop`：接受 → 建 `transfers(in)`，`state=active`；按 `have` 回 `FileAccept`。
   - **默认拒绝未配对的 / 不支持的**。用户可配 `file.auto_accept`（默认 true，来自 已配对 的 drop）。
3. 逐块收 → 写 `tmp/<transfer_id>.part`（稀疏/顺序）→ 校验 cid → 入本地 chunk 缓存（可选，或直接拼）。
4. 全部到 → 拼装到 `tmp/` → 校验全文件 → 移到配置的下载目录 `<name>`（桌面端默认是系统“下载”目录，可在设置页修改并立即生效）。
   - **文件名**：`name` 是单段；落盘时若存在同名 → 加 ` (1)`，不覆盖。
   - 路径穿越：拒绝 `name` 含 `/`、`\`、`..`、NUL、绝对路径、Windows 保留名（`CON`、`NUL`…）、以 `.` 结尾（Win）。**统一在 `sanitize_filename()` 一处做**。
5. 回 `FileDone{ok:true, blob_id}`。

### 5.3 进度与取消

- 进度：`bytes_done / size`，本地 SQLite `transfers.bytes_done`；UI 每 200 ms 读一次。
- 取消：任一方 `FileCancel` → 都停；NAS 标记 drop 的 state。A 的本地块缓存保留（下次同内容还能去重）。
- 超时：**单块** 30 s 无进展 → 重传该块（最多 3 次，指数退避）；**整个传输** 10 min 无进展 → 失败。传输可断点续传（重连后从 `have` 继续）。

---

## 6. 断点续传与重试

- 状态都在 SQLite：`transfers`（传输级）+ 清单里的每块（`chunks` 表有 `chunk_id`）。
- 重连：双方都重新读 `transfers.state=active` 的清单 → B 重算 `have`（本地已有的 chunk_id）→ 再 `FileAccept` → A 只发缺口。
- 块级幂等：同一 `chunk_id` 重复到达 → 覆盖/忽略都一样（CAS 写一次）。
- **不要**为了省事在断线后重发全部块——那是 resume 的反面。
- 去重的边界：如果 B 早就有一个同内容的块（例如上次另一份文件里），`have` 里也会包含它（B 的 chunk 缓存是全局的）→ 跨文件去重也成立。

---

## 7. 大文件惰性粘贴（design §7.5，P2，先 spike — ADR-0016）

**目标体验**：在 Windows 复制（Ctrl+C）一个 500 MB 视频，到 macOS Finder 里 ⌘V，得到一个文件；**字节在粘贴那一刻才拉**；有进度；能取消。

### 7.1 设计（三平台）

| 平台 | 机制 | 怎么接我们的管道 |
|---|---|---|
| **Windows** | 实现 `IDataObject`：格式 `CFSTR_FILEDESCRIPTORW`（`FILEGROUPDESCRIPTOR` 描述每个文件）+ `CFSTR_FILECONTENTS`（`FORMATETC.lindex` 区分文件，`Tymed`=`TYMED_ISTREAM` 或 `TYMED_HGLOBAL`）。`IDataObject::GetData(FILECONTENTS)` 返回一个 `IStream`（自己实现或 `SHCreateMemStream` 不支持进度）→ **自实现 `IStream`**，`Read` 里按需从本地 chunk 缓存 / NAS 拉。 | 复制时：写 `CF_HDROP`? **不行** —— 复制时还没有文件。所以要写自定义 `IDataObject` 到剪贴板（`SetClipboardData` 一个 `IDataObject`，`SetClipboardData` 要求 HGLOBAL？→ 用 `OleSetClipboard` + `IDataObject` 实现）。**这是 spike 的核心难点**。 |
| **macOS** | `NSFilePromiseProvider`（`NSFilePromiseProviderDelegate`，`writePromiseTo:url:` 回调） + `NSPasteboardItem` 的 `NSPasteboardTypeFileURL`（promise）。 | 复制时写 promise；Finder 粘贴 → delegate 被调用 → 写文件（同步写/异步：`NSFilePromiseWritePromiseToURL` 在后台队列）。 |
| **Android** | 不做惰性粘贴。 | 复制文件 → 物化到 cache → 分享。 |

### 7.2 Windows 侧的 spike 清单（按顺序验证）

1. 一个最小 Win32 程序（不要 Wails/界面），`OleInitialize` → `OleSetClipboard(dataObject)`，`IDataObject` 支持 `CFSTR_FILEDESCRIPTORW` + `CFSTR_FILECONTENTS`。Go 侧可用 `syscall`/`x/sys/windows` + 手写 COM vtable，或桌面壳允许 cgo 时用一个小 C 文件做 `IDataObject`/`IStream`。
2. 在 Explorer 里能看到"复制"了该文件（粘贴可用），粘贴到**本地磁盘**成功，`lindex` 正确区分多文件。
3. `IStream::Read` 被调用 → 从本地文件流式喂数据；Explorer 显示复制进度；在 2 GB 文件上内存不涨。
4. 在复制过程中取消（Esc）→ 观察 Explorer 如何中止（它大概率会释放 `IStream`，并可能调用 `Stat`/`Seek`）；要保证我们的读线程能退出。
5. 粘贴到**另一个进程**（比如把剪贴板内容粘到 WinRAR 的"添加文件"对话框）——不同 `OleGetClipboard` 消费者对 `TYMED_ISTREAM` 的容忍度不同。
6. 粘贴到 **Explorer 本身**（同一份剪贴板既是源又是目标）不能死锁。

**通过标准**：2 GB 文件粘贴成功、内存 < 100 MB、取消能中断、3 种消费者（Explorer、记事本类、第三方）至少 2 种工作。

**失败时的 Plan B**（不改体验太多）：复制即"在后台开始把文件拉/推到 NAS"，等它完成时弹通知"可以粘贴了"；粘贴时本端已有一份（缓存），Copilot 通过 `CF_HDROP` 写真实文件路径。**代价**：不是"惰性"，是"提前"；用户会觉得复制卡了一下。

### 7.3 惰性与安全的交叉点

- 惰性粘贴意味着**粘贴瞬间才从 NAS 拉密文** → 需要 `knot_key` 解 → 若此刻 epoch 已轮换，旧 epoch 的 key 可能已擦（30 天后）→ **前提：pin 住这个文件所属的 epoch 的 key**，或惰性条目过期时间 ≤ epoch key 保留期。设计决定：**惰性粘贴条目的有效期 = min(24 h, epoch key 剩余保留期)**；过期后粘贴 → 得到"已过期"错误（而不是损坏文件）。
- `FileOffer` 来自可信成员。**不要**在复制时就把 500 MB 传完（那就不叫惰性了）。真要做，也是 B 粘贴时才 `FileAccept`。

---

## 8. 过期与清理

| 对象 | 保留 | 触发 |
|---|---|---|
| NAS 的 drop（块 + 清单） | 直到所有收件人 `FileDone`，或 `ttl`（默认 24 h），或用户删除 | GC（[storage.md](./storage.md) §5） |
| A 的本地块缓存 | `chunk_cache.max_bytes`（默认 5 GiB，LRU） | LRU |
| B 的 chunk 缓存 | 同上 | LRU |
| B 的 `.part` 临时文件 | 7 天 | 启动扫描 |
| 已完成的 transfers 行 | 30 天 | 清理 |

---

## 9. Q&A（防实现跑偏）

- **Q：为什么不全用一个大流，要这么多消息？** A：因为 NAS 要在中间存着，双方异步在线。消息边界就是持久化边界。
- **Q：去重的哈希要不要怕"侧信道"？** A：见 §3；NAS 只看密文哈希。组内成员本来就有明文。
- **Q：为什么 `eager` 默认？** A：design 信条 #1。A 可以离开；NAS 是常驻。
- **Q：`FileChunk` 为什么不在 Envelope 里？** A：块不是一条消息，是不可重放的二进制碎片。重放它没有意义（idempotent by chunk_id）。它走块流、会话层加密、内容层再加密。
- **Q：`transfer_id` 的作用？** A：把一堆 `BLOB_CHUNK` 帧归属到一次传输；它还是块 AAD 的一部分（防把 X 传输的块拼到 Y 传输里）。**`transfer_id` 由 A 随机生成（16 B），在 offer 前定好。**
- **Q：B 收到 offer 时 A 已经下线，块从哪来？** A：eager 策略下块已在 NAS（§5.1），B 直接从 NAS 拉，不需要 A 在线。协议是 `ChunkFetch`（§9.1）——**P0 必做**，否则 eager 策略没意义。

### 9.1 ChunkFetch（P0，B → NAS 拉已入 CAS 的块）

NAS 手上的 offer 是**密文**，它不知道 `chunk_id → (index, offset, len)` 的映射。B 解密清单后知道，所以由 B 把清单元数据放进请求：

```
ChunkFetch = {                                   // SEALED，body_type 0x0014
  1: transfer_id (bstr16)
  2: want: array<ChunkWant>                      // 一次最多 256 个
}
ChunkWant = { 1: chunk_id (bstr32), 2: index (u32), 3: offset (u64), 4: chunk_len (u32) }
```

NAS 回 `BLOB_CHUNK`（`ChunkFrame`，§5.3 of protocol）：`transfer_id/index/offset/chunk_len` 用请求里的值，`chunk` 是 CAS 里按 `chunk_id` 读出的**密文原样**。

- NAS 不验证这些字段、不解密——它只搬字节。正确性由 B 负责：B 用清单重算 AAD 解密，tag 不过就丢。
- NAS 不认识 → 回 `Error(ERR_NOT_MEMBER / ERR_TRANSFER_UNKNOWN)`，B 退化为 `FileAccept` 让 A 直发。
- 这样 NAS 依然不需要 `chunk_id ↔ index` 映射，也就无需解密任何内容。

---

## 10. 实现现状（2026-12-18）

共享 Go 核心与设备同步引擎已具备 P0 drop 的完整文件管线：

- `core/chunk` 的流式 FastCDC 与收敛块加密、`core/manifest` 的清单/五字段 `ChunkRef`、`core/transfer` 的
  `FileOffer` / `FileAccept` / `FileDone` / `FileCancel` / `ChunkFetch` / `ChunkFrame` 编解码均已实现并有单测。
- `core/cas` 实现 §1.1 的密文块目录：分片路径、`ChunkID = BLAKE3(ciphertext)` 校验、0600 临时文件 + fsync +
  原子发布、重复写幂等、读取复验、幂等删除。`transfer.ChunkStore` 由它直接实现。
- 发送：`transfer.PrepareDrop` / `PrepareFile` 从 reader / 文件流式切块，逐块加密后放进 `ChunkStore`，同时构建清单与
  `FileOffer`（≤512 块内联 chunks + manifest；>512 块首包只带 digest/count）。`PrepareFile` 比对读前读后的 inode(同文件)、
  大小与 mtime，被改写的输入返回 `ErrDropFileChanged`。`ManifestOffer` 生成回应 `need_manifest=true` 的仅清单 offer；
  `FramesFor(FileAccept)` 按 `Have` 跳过已收到块，只给出缺口 `ChunkFrame`。
- 接收：`transfer.NewReceiver` + `HandleOffer` 验证 offer、清单摘要/内容与已给 chunks 的一致性，并从 ChunkStore 生成
  `Have`；清单缺失时先回 `need_manifest=true`。`HandleChunk` 校验 transfer/index/offset/chunk_len、`ChunkID`、收敛 `cid`
  和 AEAD，再写入 ChunkStore（重复到达幂等）。`Finalize` 顺序解密、对每块复验、流式重组到临时文件、比对称量与总长、
  产出 `FileDone{ok:true,blob_id}`，最后以 `name (n).ext` 永不覆盖已有文件落盘；任何校验失败删除临时文件，
  `CancelReasonFor` 映射到 `checksum_mismatch`。这些检查把协议 §4.2 的完整性与路径安全放在接收侧唯一出口。
- 断点续传：接收端重建 `Receiver` 后再次 `HandleOffer`，ChunkStore 中已收到的块会出现在 `Have`，发送端只发缺口。
  `localstore.transfers`（v0006）保存方向/状态、FileOffer/manifest、sender/blob/path；`core/service.resumeTransfers`
  在每次认证连接后重建 sender seed / Receiver 并从 CAS 计算 missing，因此进程重启与网络断开都能续传；接收端
  `Receiver.HandleOffer` 的 `Have` 会跳过已有块。终态 transfer 行 30 天后清理。
- zstd 压缩（`compress=1`）仍未实现：`PrepareDrop` 只生成 `compress=0`，接收端对压缩 offer 回
  `FileAccept{accept:false, reason:"unsupported"}`。
- **QUIC / WSS 传输已接线（2026-12-18）**：`core/service.SendFile` 做 eager drop：`transfer.PrepareFile` 分块入 CAS，逐块以会话层加密 BLOB_CHUNK 上传到 NAS `core/cas`，再发签名 FileOffer（>512 块时等 FileAccept.need_manifest 后补清单）；收端验信封/清单、回 FileAccept，按缺失块发 `ChunkFetch`，逐块 `HandleChunk` 后 `Finalize`，成功回 FileDone、失败回 FileCancel。QUIC 服务端与 WSS `/ws/v1` 复用同一 session/queue 逻辑，`BLOB_CHUNK` 写入 CAS、按 `ChunkFetch` 的 want 以 `BLOB_CHUNK`/`ChunkFrame` 回密文；`SendFile` 返回 transfer_id 并持久化状态。桌面已配置本地 chunks 与系统下载目录自动接收，文件历史页可拖放/选择文件发送，并筛选发送/接收记录、查看落盘路径与失败原因。
- **已接线 upload_policy / 发送端进度**：`file.upload_policy` 已从 `core/config` 传入桌面与 CLI 的 `service.Options.UploadPolicy`。`eager` 在 FileOffer 前上传全部密文块；`lazy` 先生成清单并发 FileOffer，收到 `FileAccept{accept:true}` 后才由发送方上传。接收端在 `FileAccept` 后立即 ChunkFetch，之后按 `FileRetryInterval`（默认 2 s）周期重试缺失块；hub 对尚未到达的 want 静默跳过，因此不需要新的协议消息。lazy 的 `transfers.accepted_at_ms` 持久接受状态、`upload_policy` 记录策略、`bytes_done` 记录字节前缀：发送方逐块写进度并触发 `OnTransferChanged`；重连/重启后从该前缀继续上传剩余块（eager 也逐块写进度）；取消会停止后续块并发送 FileCancel。桌面文件历史据此显示发送端进度，CLI `necto send --wait` 打印字节变化。当前发送端的上传循环按 manifest 前缀推进、不按 `FileAccept.Have` 跳过接收端已有的块（接收端缓存仍通过 Have 上报），这是为了让 `bytes_done` 可无歧义地重启恢复。sender offline 时 receiver 保持 active 并继续轮询，重连后自动恢复，不做额外的超时失败。
- **仍未接线**：按收件人的文件 `sent_to`/投递明细、每个 drop 的精确引用计数与配额强校验、eager 上传失败后的撤回/重试、入站 `.part` 扫描（接收重组仍使用系统临时目录）；Hub 目前仅按最后上传/ChunkFetch 读取时间对 CAS 做 TTL 清扫（`file_ttl_hours`），不引用 drop 表。
- **已补**：接收端每收到一块就把已校验的明文字节数写入 `transfers.bytes_done`（重连恢复也会更新），文件历史页据此显示真实进度；`Service.CancelTransfer` 支持取消进行中的发送或接收，持久化为 `TransferCancelled` 并向对端排队 `FileCancel`，桌面文件历史行和 Wails `CancelTransfer` 已接入；`Service.SendFileTo` 与 CLI `necto send --to <设备 id/名称>` 支持只向选定成员发 FileOffer。
