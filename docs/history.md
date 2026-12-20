# 剪贴板历史细节（v0011 之后）

本文件对应 `design.md` §7.4–§7.6 的剩余闭环项。

> 2026-12-20：桌面端和移动端的「剪贴板历史」与「文件历史」已合并为单一「历史」入口，在页内用“剪贴板历史 / 文件历史”标签切换；两个列表的数据、筛选与操作保持不变。

## 检索与筛选

- 本地库迁移 v0011 新增独立的 `clip_fts`（FTS5 `trigram`）索引；只索引非敏感的 text/html 内容，写入/替换内容时同步维护，删除 `clip_contents` 时由触发器清理。
- 查询 ≥ 3 个字符走 FTS5 phrase 查询（用户输入作为整体短语，不解释 FTS 运算符）；1–2 个字符退回大小写不敏感的 `instr` 子串匹配，索引范围与 FTS 一致（text/html 且非敏感）。
- `localstore.HistoryQuery` 及桌面 API 新增：`kind`、`origin`（32 位设备 id）、`since_ms` / `until_ms`、`exclude_sensitive`。
- 桌面历史页的「剪贴板历史」视图新增类型、时间、来源设备、排除敏感筛选；原有全文搜索与仅置顶可叠加。由其他收件人过滤（`GetHistorySentTo`）仍沿用原路径。
- 桌面筛选控件使用应用内 `Select`（不再使用原生下拉框）；来源设备选项保留已见过的全部设备并以设备名展示，列表和详情按实际 `origin` 区分「本机」与远端设备，不再固定写成「仅本机」。
- 筛选区参考同一历史页的「文件历史」视图布局：搜索框与类型/时间/来源设备选择器在同一行，仅看置顶、排除敏感、清除筛选和清空未置顶等操作在下方一栏。
- 「清空未置顶」的二次确认通过 body portal 渲染为全局弹窗；打开期间锁定当前可滚动容器，关闭后恢复。
- HTML 详情预览限制最大高度并在超出时滚动；「查看 HTML 源码」展示缩进格式化后的源码（不改变实际预览内容）。

## 敏感内容与黑名单

- 系统敏感标记（macOS `ConcealedType` / Windows `ExcludeClipboardContentFromMonitorProcessing` / Android `EXTRA_IS_SENSITIVE`）仍然在读取前丢弃：不入库、不发送、不显示。
- 本地启发式（`core/clipboard.DetectSensitive`）已接入桌面捕获：密码字段、私钥块、token 前缀和高熵串命中时以 `sensitive=true`、规则名写入本地历史，**不自动发布**；历史列表与详情显示「敏感 · 仅本机」徽标。
- 敏感条目的详情提供「确认发送」一次性操作，调用 `DesktopApp.ShareEvent → Service.RepublishEvent`；该决定不会持久化为永久允许。
- 收到 `ClipPut.sensitive=true` 时只入库（`apply_state=skipped`，不写剪贴板）并回 `ClipAck(skipped)`；用户可在历史里手动「放回剪贴板」。
- `clipboard.blocked_apps` 已接入：桌面 watcher 通过平台 `ForegroundAppNames()` 获取前台应用名（Windows 进程可执行名、macOS localizedName/可执行名/bundle id），大小写不敏感匹配；命中与系统敏感标记一样跳过，`CaptureResult.Reason = "blocked"`。拿不到前台应用名时不阻止。`.exe` 后缀在 macOS 上也会按无后缀名匹配。

## 置顶与删除的跨端同步

- `MsgClipPin` / `MsgClipDelete` 现在有 Go 编解码（`core/clipboard/control.go`）和签名信封处理（`core/service/clipcontrol.go`）。
- 桌面置顶/取消置顶广播 `ClipPin {event_id, pinned}`；显式删除广播 `ClipDelete {event_id}`。清空未置顶和自动清理仍只作用于本机。
- 收到 control 后仅在本地事件存在时应用，未知 event_id 幂等忽略；通过 `Service.OnClipControl` 通知桌面刷新历史。
- 桌面快捷键：在非输入框中按 `Ctrl/⌘ + 1…9`，把最多 9 条置顶条目按当前置顶列表顺序放回系统剪贴板（固定槽位，不做全局 OS 热键注册）。

## 降级可见

- `ClipPut.degraded_from` 持久化到内容行的 `degraded_from`，历史列表与详情显示「已降级」徽标与原格式。
- 接收端没有富 HTML 写入器时，`handleRichClip` 会调用 `htmlToPlainText`（忽略 script/style）提取可见文本，经 `ApplyText` 写入系统剪贴板；成功后标记 `apply_state=applied`、`degraded_from=HTML`，回 `ClipAck(applied, "degraded to text")`。PNG/RTF 与 blob 路径仍按原语义 skipped/unsupported，不伪装成成功。

## Windows 剪贴板事件监听

- `core/platform/clipboard_windows_watch.go` 在独立锁定线程上创建 `HWND_MESSAGE` 隐藏窗口并调用 `AddClipboardFormatListener`，收到 `WM_CLIPBOARDUPDATE` 后立即唤醒桌面 watcher。
- 原有轮询 ticker 保留为兜底；macOS 仍按 changeCount 轮询。`ClipboardNotifier` 是可选的平台接口，其他平台不实现也不会退化。

## 移动端历史

- Android 原生新增 `HistoryStore`（SQLiteOpenHelper，`necto-history.db`，表 `clip_history(id, entry_json, at_ms, pinned)`）与 `historyLoad` / `historyReplaceAll` 桥接；运行时优先使用 SQLite，首次从旧 AsyncStorage 数据迁移，仍保留 AsyncStorage 镜像作为旧版本回退。
- 历史条目持久化 `clipKind`、富内容 `payloadBase64`、`pinned`、`sensitive`、`degradedFrom`；文本/HTML/RTF/PNG 历史都可再次写回系统剪贴板。
- 移动历史新增置顶/取消置顶；未置顶剪贴板条目保留 30 天，最多 2000 条（文件历史不参与清理），清空操作只删除未置顶剪贴板条目。
- `core-ts` 的 `DeviceSession` 已支持 `ClipPin` / `ClipDelete` 编解码、收发与 `onClipPin` / `onClipDelete` 回调；手机置顶/删除会广播控制消息，收到桌面端置顶变化时会更新本地历史。文件夹同步仍不包含移动端。

## 验证

```sh
go test ./core/localstore ./core/service ./apps/desktop -count=1
go test ./... -count=1
pnpm --filter @necto/desktop-frontend test
pnpm --filter @necto/desktop-frontend exec tsc --noEmit
pnpm --dir apps/mobile test
pnpm --dir apps/mobile typecheck
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build ./core/... ./cmd/necto
```
