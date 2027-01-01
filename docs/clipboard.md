# 剪贴板与内容模型

> 适用版本：`0.1.0-dev.1`。本文覆盖内容捕获、发布、接收应用、敏感信息、item 状态、历史与检索。线格式见 [protocol.md](./protocol.md)，存储/清理见 [storage.md](./storage.md)。

## 1. 内容模型

- **ClipKind**（协议）与**内容类别**（权限/展示）是两套枚举：
  - ClipKind：0 Text、1 HTML、2 RTF、3 PNG、4 FileList、5 Binary（仅定义，未实现采集/发送）。
  - 内容类别：文本、链接、HTML、富文本、图片、文件、颜色。链接与颜色不是独立 wire kind，而是文本经 `ClassifyText` 识别出的展示/权限类别；HTML/RTF 分别是类别。
- `ClipPut` 的主要字段：`event_id`、`origin`、`origin_id`、`seq`、`created_at_ms`、`content_id`、`kind`、`payload`、`sensitive`、`degraded_from`、`preview`、`mime`、`blob`、`pinned`、`ttl_ms`、`ts`、`schema`。
- 一次本地复制产生新的 UUIDv7 `event_id`、新的随机 16 字节 `origin_id` 和本地 `seq`，并创建 item；**相同文本复制两次是两个 item**，但 `clip_contents` 可按 `(kind,payload)` 复用内容行。
- 跨设备 item 主键是 `(origin_device, origin_id)`，不是 `content_id`。同 item 的多个组 copy 只补组来源，不新增历史、不重复应用；同主键携带不同 `content_id` 会被拒绝。
- `content_id` 基于 kind 与原始 payload 计算；文本不 trim、不归一化换行。HTML 的 CF_HTML 容器会先剥成 fragment 再存储/发送。

## 2. 捕获与发布

### 2.1 桌面端

- Windows/macOS 的 watcher 以首次读取建立基线，结合 revision/变化通知判断新复制；同一文本在新 revision 下仍是新 item。写回系统剪贴板后更新基线，避免自写回环。
- 系统敏感标记优先生效：Windows 检查 `ExcludeClipboardContentFromMonitorProcessing`，macOS 检查 `NSPasteboard` 的 concealed 类型。命中后不读取内容、不入库、不发送。
- `clipboard.blocked_apps` 在前台应用命中时跳过采集；匹配不区分大小写，支持带 `.exe` 与去后缀名。**只有桌面 watcher 实现此检查**。
- 未接入任何设备时，新捕获直接进入本机历史。桌面 watcher 在接入设备后直接发布新的非敏感内容；只有 Android 的前台检查会在有其他设备时弹出“同步/暂不同步”选择，选择“暂不同步”会记住指纹。
- 大文本/富内容（Text/HTML/RTF/PNG）超过内联上限时，Go 端可改走单文件传输，再发带 `blob_id` 的 ClipPut；浏览器/移动端能力见下述限制。

### 2.2 Android

- 不轮询系统剪贴板；入口是分享菜单、快捷设置磁贴、内容页发送、回到前台时检查当前剪贴板。前台检查在有其他设备时弹窗询问，用户选择后记住指纹。
- 系统敏感标记读取 `ClipDescription.extras["android.content.extra.IS_SENSITIVE"]`；命中跳过。
- 移动端文本 >256 KiB 会改发 `.txt` 文件；富文本/图片 >256 KiB 没有等价文件兜底，会在 ClipPut 校验失败。Android 不接收 blob 或 FileList（无内联载荷的 ClipPut 直接 Skipped）。

### 2.3 本地优先与 fan-out

- 服务先把内容/事件/item 提交到本地，再遍历所有 active 组；每组生成独立组内 seq、`msg_id`、outbox 行和 deliveries。没有可用组时，本地保存成功，fan-out 是空操作。
- 敏感内容在发送端不自动发布：桌面自动采集、键入发送、移动发送/前台确认命中启发式后，只保存本机历史并提示“敏感 · 仅本机”。发送端后续可对已存记录做**一次性确认发送**。
- Go `RepublishEvent` 只看记录中已存的 `Sensitive` 标记，不重新检测；移动 `confirmSendHistoryEntry` 会重新检测并与旧标记取 OR，且 >256 KiB 直接拒绝。两端确认发送语义存在差异，修改时必须一起校对。

## 3. 大小限制与富格式

| 对象                  | 当前实现                                                                                                     |
| --------------------- | ------------------------------------------------------------------------------------------------------------ |
| 内联 `payload.inline` | 硬编码 256 KiB，协议常量与 `PayloadRef.Validate` 强制；`clipboard.inline_threshold` 配置当前未用于运行时判定 |
| 单次采集上限          | `clipboard.max_capture_bytes` 默认 64 MiB                                                                    |
| Go 富内容 blob        | Text/HTML/RTF/PNG 超内联阈值可转为单文件传输；默认 blob 配额 64 MiB                                          |
| 文件列表              | 描述符清单须 ≤256 KiB、最多 4096 项；每个文件走正常文件投递，ClipPut 只带清单/惰性引用                       |
| HTML                  | 支持 CF_HTML 归一化；内容策略允许但平台应用失败时降级为可见文本并设置 `degraded_from`                        |
| RTF / PNG             | 平台不支持时标记 Skipped；不会把未知二进制当文本应用                                                         |
| 颜色                  | 只是 Text 的展示/权限分类，不是独立 wire kind                                                                |
| Binary kind           | 只有协议常量，无采集/发送/应用路径                                                                           |

文件列表剪贴板的行为：

- 发送端先发描述符 ClipPut，再为每个文件发 FileOffer；接收端等所需文件全部完成后才把文件列表交给系统剪贴板。
- macOS 接收端可通过 `LazyFileClipboard` 只放名称/大小 promise，粘贴时再拉取/Materialize；Windows 当前自动下载后用 `CF_HDROP` 写回，不支持 `CFSTR_FILECONTENTS` 惰性粘贴；Android 不接收/发送文件列表。

## 4. 接收、应用与确认

- 收到组内副本后校验信封、组/epoch、权限与补同步策略；同一组 `msg_id` 与同一 item 均已做持久/逻辑去重。
- 自动应用前检查远端 `created_at_ms`：超过 `clipboard.auto_apply_max_age_minutes`（默认 10 分钟）的只入库并回 `ClipAck(stored)`，不覆盖当前剪贴板；`0` 表示不限制。
- 应用结果：
  - 成功写入系统剪贴板：`applied`，发送端映射为 acked；
  - 内容已存储但不自动应用（旧内容或敏感）：`stored`，发送端映射为 stored；
  - 平台不支持/策略跳过：`skipped`，发送端映射为 skipped；
  - 校验/处理失败：`failed` 或 `rejected`，带原因码。
- 发送端 UI 将 `acked` 与 `stored` 都聚合显示为“已送达”，没有独立“已确认”状态；不要把服务器 `EnvelopeAck` 当作应用级确认。
- **敏感接收**：只有内联 Text/HTML/RTF/PNG 会入库并设 `ApplyState=2`、`SensitiveRule="peer"`、不自动写剪贴板，回 `ClipAck(stored)`；敏感 blob 或文件列表因缺少内联载荷回 `AckSkipped`。接收端没有独立规则重检，只信任发送端的 `sensitive` 布尔值；未标记内容仍可能自动应用。`sensitive_rule` 不进入协议、只留本机。
- 接收端敏感内容只能手动放回剪贴板，不能直接“确认发送”。发送端对本地/出站的已存敏感记录可以一次性确认发送：桌面确认不重新检测；移动端会重新检测并与旧标记取 OR，二者当前不一致。
- 失败/跳过/降级的条目仍在历史中可查看原因；敏感条目不进入 FTS，但可在历史真实存在并展示。

## 5. 去重与防回环

- 跨设备主去重是 `(origin_device,origin_id)`；组内还有 `seen_messages`（以 `group_id + msg_id`，TTL 约 8 天）与内存 `(origin, seq)` 窗口。
- 写回系统剪贴板后记录 `applied_fingerprints`（约 60 秒）；`LoopGuard` 还检查 self-origin、内存中的 `msg_id` 与 `(origin,seq)`。
- 当前 Go 服务在 `handleEnvelope` 中只对 self/重复分支短路，**没有把 `recently_applied` 作为跳过分支处理**；因此该 60 秒指纹不是服务层的硬抑制条件，实际防重仍以 item/组消息键为主。
- `(origin, seq)` 已无数据库全局唯一约束；没有对应 item 的旧序号被当作发送端序号重置后的新内容。升级/重装后不应依赖 seq 作为跨会话身份。
- 本地清空、自动清理、删除操作只影响本机视图/历史；不会删除其他设备的副本。删除文件 item 只是隐藏历史，不删除磁盘文件，也不自动取消传输。

## 6. Item 状态同步

- pin/unpin/delete（以及预留的 read）是 item 级状态，使用 `ItemState` 消息；每个 item 只发送给 `item_groups` 中出现过的组，不跨组转发。
- 合并顺序由 `(lamport, actor, action_id)` 决定：pin/unpin 要求 Lamport 严格更大；delete 使用 `>=` 并永久压过迟到的 pin/read。每个 `action_id` 只应用一次。
- 删除产生 30 天 tombstone；墓碑存在时迟到 copy 不恢复历史。删除压过 pin 的语义是终态，不要试图用较晚但更小的 Lamport 撤销它。
- 收到未知 item/组的 ItemState 会进入 `pending_item_states`，等对应 copy 到来后关联；新组 copy 出现时会重放该 item 当前获胜状态。状态事件本身不重新发给其他组。
- 置顶条目在本地历史查询中保留；清空未置顶、自动清理不影响置顶/文件记录。桌面 `Ctrl/⌘+1…9` 把置顶条目放回系统剪贴板（不是重新发送）。

## 7. 历史、搜索与过滤

- 本地历史默认保留 30 天、最多 5000 条；桌面在采集/主动发送后触发清理，没有独立定时器。置顶不删，先删过期，再删未置顶的超额条目；文件传输记录不参与剪贴板清理（但有独立的 30 天终态清理，见存储文档）。
- Go 本地库有 FTS5 trigram 索引，只索引非敏感 Text/HTML；查询 ≥3 个字符走 FTS 短语，1–2 个字符退回子串匹配。过滤包括 kind、来源设备、时间、排除敏感、仅置顶、分页。
- Android 没有 FTS5；历史以 JSON 行存于原生 `clip_history` SQLite，由 JS 做字段子串/类别/置顶过滤，能力集与桌面不同。移动端列表的“置顶”只影响标记/筛选，不改变时间排序（与桌面行为不同，需在 UI 文档中按平台说明）。
- 敏感内容不进 FTS，但历史仍可按 `exclude_sensitive` 过滤；内容类别与 clip kind 的映射用于权限过滤/拒绝原因。

## 8. 当前边界与已知不一致

- 内联阈值固定 256 KiB，配置 `clipboard.inline_threshold` 未生效；`notify_on_apply` 未在 Go 运行时使用。
- 文件/富内容跨端能力不对称：Go 桌面支持 blob/文件列表；Android 只支持内联 Text/HTML/RTF/PNG，且大富文本可能失败；Windows 文件列表是自动下载，macOS 才有惰性粘贴。
- 接收端无独立敏感复检，发送端标记是唯一敏感信号；敏感 blob/文件列表不落接收端，发送方看到 Stored/Skipped 而不是“应用成功”。
- Go 发送端确认不重新检测，移动端确认会重新检测，二者待统一。
- 30 天墓碑/状态数据与剪贴板历史清理是分开的；不要认为删除历史等于清除 item/状态/墓碑。
- `ClipFetch/ClipFetchResult` 尚未接入调用方；该能力不能作为现有跨设备富内容回填路径。

## 9. 实现索引

- 内容/敏感规则：`core/clipboard/`（含 `sensitive.go`、`loopguard.go`、`cfhtml.go`）
- 本地历史/检索/item：`core/localstore/`（`store.go`、`fts.go`、`items.go`、`prune.go`）
- 服务流程：`core/service/`（`service.go`、`clip*.go`、`itemstate.go`、`deliveries.go`）
- 桌面采集/应用：`apps/desktop/watcher.go`、`apps/desktop/sync.go`、`apps/desktop/sensitive.go`
- 移动实现：`apps/mobile/src/services/runtime.ts`、`apps/mobile/src/services/clipboard-*.ts`、`packages/core-ts/src/`
- 与权限交互：`core/peerpolicy/`、`core/protocol/content.go`
