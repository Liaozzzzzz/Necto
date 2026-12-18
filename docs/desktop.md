# 桌面端（Wails 2）· 当前实现

> 状态：2026-12-18。`apps/desktop` 已可启动：默认是**本机剪贴板历史桌面壳**；当本地库中有 `hub.binding` 且 hub 启用时，会打开 `keys.db` 并启动 `core/service` 的 WSS 文本同步链路。配对入口尚未接线，因此普通桌面用户还无法从界面建立 binding。本文只描述已经实现并验证过的行为，避免把路线当成现状。

## 1. 已实现

- **Wails 2.11 桌面应用**：Go 后端 + 内嵌 React 19 / TypeScript / Vite 前端，单个 `necto-desktop.exe`。
- **四个页面**：总览、剪贴板历史、设备、设置；界面与 NAS 管理台共享 `packages/web-shared` 的暖纸/松绿/朱砂设计 token。
- **真实的本机剪贴板历史**：
  - Windows 文本剪贴板读取/写入（`core/platform/clipboard_windows.go`，Win32 `OpenClipboard` 等）；macOS 新增 `clipboard_darwin.go/.m`（cgo + AppKit `NSPasteboard`，主线程 `changeCount`/读写，先检查 `org.nspasteboard.ConcealedType`），文本以外/其他平台仍跳过或返回 `ErrClipboardUnsupported`；
  - `GetClipboardSequenceNumber` 轮询：同一文本再次复制会产生新的 event；
  - 系统 `ExcludeClipboardContentFromMonitorProcessing` 标记存在时丢弃内容，不写历史、不写日志；
  - 历史保存在用户目录的 `necto.db`（SQLite，WAL + `synchronous=FULL`）；
  - 支持搜索、只看置顶、查看全文、放回系统剪贴板、置顶/取消置顶、删除、清空未置顶、加载更早记录；
  - 放回剪贴板与 watcher 串行化，不会把自己的写入循环记成新捕获。
- **暂停/恢复**：手动暂停、暂停 60 分钟（到期自动恢复）；暂停状态写入 `meta`，重启后仍有效。暂停/恢复期间仍跟踪剪贴板序号，恢复后不会回放暂停期间的旧内容。
- **托盘与窗口**：关闭窗口只隐藏到托盘；托盘提供打开、暂停/恢复、暂停 60 分钟、退出；单实例锁，再次启动会唤出已有窗口；`--autostart` 启动时只进托盘。
- **开机自启动**：Windows HKCU Run 键 / macOS LaunchAgent / Linux XDG autostart，可在设置页开关（当前平台不支持时禁用）。
- **设置写入**：设备名称、剪贴板监听开关、轮询间隔（300–2000 ms）写回本机 `necto.toml`；定向更新，保留注释、键顺序和其他配置。
- **可选设备同步**：`NewDesktopApp` 读取 `localstore` 的 `hub.binding`（URL、Hub DeviceId、Ed25519 公钥、KnotId）；有绑定且 `hub.enabled` 时，用 `<root>/master.key` 打开 `keys.db`，加载设备身份/knot keys，绑定派生 device_id 并启动 `core/service.Run`。本机捕获经 `captureText` 先写历史再进 outbox；远端 ClipPut 经 `ApplyText` 用与 `ApplyEvent` 相同的 `clipMu` + revision 基线写入，不产生回环；文件 offer 在 `file.auto_accept=true` 时自动接受到 `file.download_dir`（默认 ~/Downloads/necto），chunk cache 在 `<root>/chunks`。`GetStatus` 的 `paired/online/sync_available`、`hub_url`、`sync_note` 来自真实 service 状态，而非假数据。
- **Wails 绑定**：`GetStatus` / `GetHistory` / `GetEvent` / `SetPinned` / `DeleteEvent` / `ClearHistory` / `ApplyEvent` / `CaptureCurrentClipboard` / `SetPaused` / `PauseFor` / `GetSettings` / `UpdateSettings`。前端只通过生成的 `window.go` 调用，不伪造设备/在线状态。
- **前端错误与空态**：没有 Wails 后端、没有历史、没有设备时都显示诚实的空态/错误，不展示虚构数据。

## 2. 明确尚未实现

| 项 | 现状 |
|---|---|
| 跨端同步 | 有 `hub.binding` 时已接入 `core/service`（WSS、outbox、ClipPut 收发、应用回调）；没有 binding 时仍为 `paired=false`、`online=false`、`sync_available=false`。尚未接真实 pair 流程，故普通用户无法通过 UI 生成 binding |
| 配对 / 设备发现 / 密钥 | 配对 UI/CLI 与自动写入 binding 未实现；设备页只显示当前本机，远端设备列表为空。桌面 KEK 当前使用 `<root>/master.key` 的 KeyfileProvider（待 OS keystore adapters 替换） |
| 文件投递 / 拖放 | 在有 hub binding 且启用文件待收时，FileOffer 自动接受/ChunkFetch/校验并收到 `file.download_dir`（默认 `~/Downloads/necto`）；没有主动发送文件的 UI、拖放区与进度界面，`DragAndDrop` 仍禁用 WebView 默认 drop |
| 图片、HTML、RTF、文件列表剪贴板 | 当前只处理文本；非文本剪贴板会被当作空/跳过 |
| Windows 事件驱动监听 | 当前使用剪贴板序号轮询（300–2000 ms），没有 `AddClipboardFormatListener` 隐藏窗口 |
| macOS / Linux 剪贴板后端 | macOS 已有 NSPasteboard 文本后端（cgo + Objective-C，主线程队列访问、ConcealedType 跳过、changeCount 修订号）；Linux 仍返回 `ErrClipboardUnsupported`。macOS 侧本次仅完成编译验证，尚无真机手工验收记录 |
| 桌面本地 IPC server（`necto` CLI 的 `status`/`clip`…） | 未实现；CLI 目前只有 `admin` 命令 |
| 通知 / 托盘气泡 | 未实现 |

没有 `hub.binding` 时，当前只在本机采集并保存剪贴板历史，不会把历史发送到任何地方；有 binding 时会经已配置的 Hub 发送加密信封。

## 3. 代码边界

```
apps/desktop/
  main.go         Wails options、单实例、生命周期、窗口显示/隐藏、CLI flags
  service.go      DesktopApp：Wails Bind 的唯一门面、设置/历史/暂停操作
  watcher.go      剪贴板轮询、基线、序号、敏感跳过、入库/清理
  tray.go          fyne.io/systray 托盘（Wails 2 无内置托盘 API）
  types.go         前后端 JSON 类型（snake_case）
  frontend/        React + TS + Vite；wailsjs/ 为生成的绑定
core/localstore/   necto.db schema 与历史存取
core/platform/     ClipboardBackend、开机自启动（build tags）
core/config/       DesktopRoot / LoadDesktop / 保留注释的 UpdateFile
```

`apps/desktop` 的 Go 源文件带 `windows || darwin` build tag；Linux/BSD 上只有一个打印“不支持”的占位 main，这样 `go test ./...` 不会被迫安装 Wails 的 GTK/webkit 系统依赖。Linux 桌面不是本阶段目标。

Wails 2 本身没有跨平台托盘 API，所以托盘使用依赖白名单允许的 `fyne.io/systray`（API 与 `getlantern/systray` 同源）。窗口关闭拦截由 Wails 的 `OnBeforeClose` 完成。

托盘在进入 `wails.Run` 前的主线程初始化（fyne 的 Windows 后端要求注册窗口类/创建窗口与消息循环在同一线程）。初始化最多等待 2 秒；若 Windows 拒绝 `Shell_NotifyIcon`（例如直接从低完整性目录运行构建产物时 UIPI 会返回 `ERROR_ACCESS_DENIED`），应用会**回退到无托盘模式**并记录日志，此时关闭主窗口会正常退出，不会留下一个没有入口可唤回的隐藏进程。安装到用户目录（如 `%LOCALAPPDATA%\Programs\Necto`）后以正常用户完整性运行，托盘初始化成功。

## 4. 启动与构建

前置：Go 1.23+、Node 22+、pnpm 11、Wails CLI v2.11、WebView2 Runtime（Windows）。

```sh
pnpm install --frozen-lockfile

# 前端单独构建 / 测试
pnpm build:desktop
pnpm test:desktop

# 开发（Wails 会启动 Vite dev server）
cd apps/desktop
wails dev

# 生产构建（Windows）
wails build -platform windows/amd64
```

Wails 配置在 `apps/desktop/wails.json`；`frontend:build` 为 `pnpm run build`，Vite 固定端口 `127.0.0.1:34115`。生产构建产物位于 `apps/desktop/build/bin/`（不入库）。

命令行 flags：

- `--config <path>`：指定配置文件（显式指定但文件不存在 → 启动失败）；
- `--autostart`：登录自启用，窗口不显示、只进托盘；
- `--no-tray`：不做托盘（开发/排错用；关闭窗口即退出）；
- `--version`：打印版本。

## 5. 本地数据

| 平台 | 默认根目录 |
|---|---|
| Windows | `%LOCALAPPDATA%\necto` |
| macOS | `~/Library/Application Support/necto` |
| Linux | `${XDG_DATA_HOME:-~/.local/share}/necto` |

- 配置：`<root>/necto.toml`（`NECTO_CONFIG` 可改位置；`NECTO_ROOT` 覆盖数据根）
- 本地库：`<root>/necto.db`
- 设置页只改 `[device] name`、`[clipboard] enabled`、`[clipboard] poll_interval_ms`；其余键/注释不动。
- 历史文本**以明文存于本机用户目录**（与设计中的本地 `inline` 一致），权限依赖当前用户目录 ACL；尚未做本地加密。
- `core/localstore` 当前 schema 到 v0005：`meta` / `clip_contents` / `clip_events` / `applied_fingerprints` / `seen_messages` / `peers` / `outbox`；仍缺 `deliveries`、`transfers`，等同步引擎接入时用后续迁移补齐，不改 hub schema。
- 本机 `content_id` 已切到协议 necto/1 BLAKE3 派生（`TextContentID`）；v0004 迁移会把旧 `SHA-256(kind ‖ 0x00 ‖ inline)` 内容地址连同事件引用一并重写，清理基于旧 content_id 的 `applied_fingerprints`，不改变 `seen_messages`。
- 保留策略：捕获时按 `[retention] clip_max_age_days` / `clip_max_items` 清理**未置顶**条目；置顶条目保留。

## 6. 测试覆盖

- Go：`core/localstore`（插入、原文保留、重复复制、搜索、置顶、删除、清理、schema 版本）、`apps/desktop`（基线、重复复制、敏感跳过、暂停不回放、定时暂停持久化、apply 防回环、设置校验/写入/保留注释）、`core/config`。
- 前端 Vitest：格式化工具、Wails bridge（缺失后端时明确报错、默认参数、事件取消）、设置页（保存/错误/平台禁用）、App 流程（加载/暂停/历史/放回/搜索/设置）。
- 实机（Windows 11，`wails build` 后）检查过：总览、历史空态、设备页、设置保存（写临时配置）、暂停/恢复按钮、真实 Wails 绑定；把 exe 放到普通用户目录后，托盘初始化成功、关闭窗口只隐藏且进程继续存活。

```sh
go test ./...
pnpm test:admin
pnpm test:desktop
```

## 7. 下一步

桌面壳已经就位；下一步仍是共享 Go 核心：`core.Service`、设备身份/配对、QUIC 传输与同步引擎。接入后 Wails Bind 与本地 IPC 调同一组 Service 方法，再把设备页/发送/拖放接到真实数据上，不改变现在“未接入就不显示假状态”的约定。
