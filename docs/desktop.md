# 桌面端（Wails 2）· 当前实现

> 状态：2026-12-19（P0 实现完成，真实双机手工验收待做）。`apps/desktop` 可在设备页粘贴 `necto://pair` 配对码加入 hub，也可生成带二维码与 SAS 的 5 分钟一次性邀请；配对成功后原地启动 `core/service`，无需重启。同步优先 QUIC，失败时回退 WSS；启动时会加载派生设备身份，并用设备 ID 的 `_necto._udp` mDNS 记录补齐旧的 binding。

## 1. 已实现

- **Wails 2.11 桌面应用**：Go 后端 + 内嵌 React 19 / TypeScript / Vite 前端，单个 `necto-desktop.exe`。
- **五个页面**：总览、剪贴板历史、文件历史、设备、设置；界面与 NAS 管理台共享 `packages/web-shared` 的暖纸/松绿/朱砂设计 token。所有下拉框由 Tailwind + Headless UI Listbox 实现（`components/Select.tsx`），含键盘导航、选中态与焦点态。
- **真实的本机剪贴板历史**：
  - Windows 文本剪贴板读取/写入（`core/platform/clipboard_windows.go`，Win32 `OpenClipboard` 等）；macOS 新增 `clipboard_darwin.go/.m`（cgo + AppKit `NSPasteboard`，主线程 `changeCount`/读写，先检查 `org.nspasteboard.ConcealedType`），文本以外/其他平台仍跳过或返回 `ErrClipboardUnsupported`；
  - `GetClipboardSequenceNumber` 轮询：同一文本再次复制会产生新的 event；
  - 系统 `ExcludeClipboardContentFromMonitorProcessing` 标记存在时丢弃内容，不写历史、不写日志；
  - 历史保存在用户目录的 `necto.db`（SQLite，WAL + `synchronous=FULL`）；
  - 支持搜索、只看置顶、查看全文、放回系统剪贴板、置顶/取消置顶、删除、清空未置顶、加载更早记录；
  - 放回剪贴板与 watcher 串行化，不会把自己的写入循环记成新捕获。
- **暂停/恢复**：手动暂停、暂停 60 分钟（到期自动恢复）；暂停状态写入 `meta`，重启后仍有效。暂停/恢复期间仍跟踪剪贴板序号，恢复后不会回放暂停期间的旧内容。
- **托盘与窗口**：Windows 使用 `Frameless` 窗口，但没有单独的标题栏行：侧栏顶部空出拖动区，主区顶栏本身可拖动并在右端嵌入最小化/最大化/关闭按钮（双击可最大化/还原）；macOS 使用 `TitleBarHiddenInset`，保留系统交通灯。关闭窗口只隐藏到托盘；托盘提供打开、暂停/恢复、暂停 60 分钟、退出；单实例锁，再次启动会唤出已有窗口；`--autostart` 启动时只进托盘。
- **开机自启动**：Windows HKCU Run 键 / macOS LaunchAgent / Linux XDG autostart，可在设置页开关（当前平台不支持时禁用）。
- **设置写入**：设备名称、剪贴板监听开关、轮询间隔（300–2000 ms）和接收文件下载目录写回本机 `necto.toml`；定向更新，保留注释、键顺序和其他配置。改名后运行中的同步服务会立即发送 `MemberProfile`，NAS 管理页与其他设备随之显示新名称。`file.download_dir` 留空时的默认值为系统“下载”目录（Windows Known Folder、macOS `~/Downloads`、Linux XDG `user-dirs`），不追加应用子目录；设置页可通过原生目录选择器修改，保存后调用 `Service.SetDownloadDir` 立即生效，无需重启。
- **配对与设备页**：`NewDesktopApp` 先创建/加载设备身份并把派生 DeviceId 绑定到 `necto.db`（不会先写随机 id 导致之后配对失败）。未配对时，`GetDevices`/JoinHub 背后调用 `core/service.Join`；成功持久化 keys.db、HubBinding、inviter peer 后立即 `initSync` + `startSync`。已配对设备可调用 `CreatePairingInvitation`（返回 URI、二维码 data URL、过期时间）并在页面轮询 `PendingPairings` 展示 SAS；`GetDevices` 合并本机与 peer 表，在线状态只取当前已认证 DevList 的结果，不根据 last-seen 猜测。同步服务在每次连接建立时发送 `MemberProfile`（设备名、平台、能力位），NAS 成员表与其他端据此显示相同名称。设备页显示当前密钥 epoch；已连接并同步成员列表后，可经 `RotateKey` 手动轮换密钥，或经 `RevokeDevice` 移除远端设备（确认后调用 `service.Rotate`，写入 KeyGrant/KeyRotate/Revoke 并刷新设备列表）。
- **可选设备同步**：`NewDesktopApp` 读取 `localstore` 的 `hub.binding`（WSS URL、可选 QUICURL、Hub DeviceId、Ed25519 公钥、KnotId）；有绑定且 `hub.enabled` 时，用 `<root>/master.key` 打开 `keys.db`，加载设备身份/knot keys，启动 `core/service.Run`。没有显式 QUICURL 但启用了 mDNS 时，启动阶段用 hub DeviceId 查找 `_necto._udp` 并补写 binding。`GetStatus.Transport` 报告实际使用的 `quic`/`wss`。本机捕获经 `captureText` 先写历史再进 outbox；远端 ClipPut 经 `ApplyText` 用与 `ApplyEvent` 相同的 `clipMu` + revision 基线写入，不产生回环；文件 offer 在 `file.auto_accept=true` 时自动接受到 `file.download_dir`（默认系统下载目录），chunk cache 在 `<root>/chunks`；进行中的文件传输存 `transfers` 表，重启后会从 CAS 续传。
- **主动文件投递与文件历史**：文件历史页统一提供 Wails 原生文件选择器、拖放区和文件历史（`OnFileDrop`，带 `--wails-drop-target` 限制范围）。`SendFiles` 调用 `core/service.SendFile`：FastCDC + 收敛加密 + 上传 hub CAS + 签名 FileOffer；返回 transfer_id 并触发 `transfer:changed` 事件。接收端完成文件、续传和落盘后，发送端收到 FileDone 才会把 transfer 标记 done。`Service` 在每次成功的 transfer 状态写入后调用 `OnTransferChanged`，桌面端广播 `transfer:changed`。文件历史页通过 `GetFileHistory` 读取本机 `transfers` 表的双向记录，支持按文件名/路径/失败原因搜索、方向（全部/发送/收到）、状态（进行中/完成/失败/取消）和时间范围筛选；收到且完成的记录显示落盘路径，失败记录显示对端返回的错误。保存目录卡片不放在文件历史页，修改入口留在设置页。
- **Wails 绑定**：`GetStatus` / `GetHistory` / `GetEvent` / `GetFileHistory` / `SetPinned` / `DeleteEvent` / `ClearHistory` / `ApplyEvent` / `CaptureCurrentClipboard` / `SetPaused` / `PauseFor` / `GetSettings` / `UpdateSettings` / `ChooseDownloadDirectory`。前端只通过生成的 `window.go` 调用，不伪造设备/在线状态。
- **前端错误与空态**：没有 Wails 后端、没有历史、没有设备时都显示诚实的空态/错误，不展示虚构数据。

## 2. 明确尚未实现

| 项 | 现状 |
|---|---|
| 跨端同步 | 有 `hub.binding` 时已接入 `core/service`；QUIC 优先（2 s 尝试）、WSS 回退，outbox、ClipPut 收发、应用回调、DevList 在线状态均已接入。没有 binding 时仍为 `paired=false`、`online=false`、`sync_available=false` |
| 配对 / 设备发现 / 密钥 | 设备页支持粘贴配对码 JoinHub、生成二维码/SAS 邀请、显示真实设备与在线状态；启动时可按 hub DeviceId 做 mDNS 发现。`onStartup` 会周期 browse `_necto._udp`，`GetDevices` 的 `lan_address` 给设备行显示 LAN 候选，成功的握手/LAN 直投记录为 `lan_last_success_ms`（持久化于 localstore meta）；点击候选会调 `ProbeLanPeer`，按存储的 peer 公钥做 QUIC 握手并 Ping/Pong。hub 离线时 `captureText` / `captureRich` 会把待发 outbox 信封经 LAN 直投给候选收件人（保留 hub outbox pending 供恢复补发）；已接入常驻 LAN/relay listener 与 hub 离线时的文件 LAN→relay 回退。桌面 KEK 当前使用 `<root>/master.key` 的 KeyfileProvider（待 OS keystore adapters 替换） |
| 文件投递 / 拖放 | 文件历史页提供拖放区、原生多选文件、主动发送以及文件历史；接收自动落到 `file.download_dir`（默认系统下载目录，可改）。文件历史支持双向记录、搜索与方向/状态/时间筛选。`localstore.transfers` v0006 与 CAS 让进行中的传输跨重启续传；接收端逐块进度会写入文件历史，发送/接收中的传输可在文件历史行内取消（本地持久化 `TransferCancelled` 并发送 `FileCancel`）；仍没有按收件人筛选，发送端上传阶段也只有排队/等待状态 |
| 富格式剪贴板 | 内联 HTML / RTF / PNG（≤256 KiB）已接入：macOS NSPasteboard 与 Windows `HTML Format` / `Rich Text Format` / 注册 `PNG` 采集、写回；HTML 会剥离 CF_HTML 后同步，PNG 在 macOS 可从 TIFF 转码；Windows 可读注册 PNG 或 CF_DIB/CF_DIBV5（24/32 位、BI_RGB/BI_BITFIELDS）并转成 PNG；写 PNG 时同时提供 CF_DIBV5 和注册 PNG。历史详情展示逐收件人 ClipAck/deliveries 状态；详情按需取 `content_base64`，显示 PNG 图片、带 CSP/无脚本 sandbox 的 HTML iframe 与源码、RTF 源码，并通过 `RichClipboard` 回写。已支持文件列表（macOS file-url / Windows CF_HDROP / Linux URI-list）与 >256 KiB 的 HTML/RTF/PNG/文本 blob（manifest+CAS ChunkFetch）；UI 已渲染 PNG/沙箱 HTML/RTF 与文件列表 |
| Windows 事件驱动监听 | 当前使用剪贴板序号轮询（300–2000 ms），没有 `AddClipboardFormatListener` 隐藏窗口 |
| macOS / Linux 剪贴板后端 | macOS NSPasteboard（cgo + Objective-C，主线程队列访问、ConcealedType 跳过、changeCount 修订号）已支持文本、HTML、RTF、PNG，PNG 可从 TIFF 转码；Windows 已支持 CF_HTML/RTF/注册 PNG，仍为序号轮询。Linux 后端使用 `wl-paste`/`wl-copy` 或 `xclip`/`xsel`（工具缺失时返回 `ErrClipboardUnsupported`），富格式尚无真机手工验收记录 |
| 桌面本地 IPC server（`necto` CLI 的 `status`/`clip`…） | 未实现；CLI 目前有 `admin`、`pair`、`send`、`key rotate`、`revoke`，均直接访问本地库 |
| 通知 / 托盘气泡 | 未实现 |

没有 `hub.binding` 时，当前只在本机采集并保存剪贴板历史，不会把历史发送到任何地方；有 binding 时会经已配置的 Hub 发送加密信封。

## 3. 代码边界

```
apps/desktop/
  main.go         Wails options、单实例、生命周期、窗口显示/隐藏、CLI flags
  service.go      DesktopApp：Wails Bind 的唯一门面、设置/历史/暂停操作
  file_history.go GetFileHistory 过滤/分页与发送方名称解析
  hub.go          JoinHub / 配对邀请与二维码 / GetDevices / SendFiles / 原生文件选择器
  watcher.go      剪贴板轮询、基线、序号、敏感跳过、入库/清理
  tray.go          fyne.io/systray 托盘（Wails 2 无内置托盘 API）
  types.go         前后端 JSON 类型（snake_case）
  frontend/        React + TS + Vite；wailsjs/ 为生成的绑定
  frontend/src/components/WindowChrome.tsx  嵌入现有头部的拖拽区/窗口按钮
core/localstore/   necto.db schema 与历史存取
core/platform/     ClipboardBackend、开机自启动（build tags）
core/config/       DesktopRoot / LoadDesktop / 保留注释的 UpdateFile / 系统下载目录探测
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
- 设置页只改 `[device] name`、`[clipboard] enabled`、`[clipboard] poll_interval_ms`、`[file] download_dir`；其余键/注释不动。
- 历史文本**以明文存于本机用户目录**（与设计中的本地 `inline` 一致），权限依赖当前用户目录 ACL；尚未做本地加密。
- `core/localstore` 当前 schema 到 v0006：`meta` / `clip_contents` / `clip_events` / `applied_fingerprints` / `seen_messages` / `peers` / `outbox` / `transfers`；仍缺 `deliveries`。v0006 的 transfers 保存 FileOffer、manifest、方向/状态、落盘路径与错误，重启后 `Service.resumeTransfers` 用 CAS 重建 Receiver 并只拉缺失块。
- 本机 `content_id` 已切到协议 necto/1 BLAKE3 派生（`TextContentID`）；v0004 迁移会把旧 `SHA-256(kind ‖ 0x00 ‖ inline)` 内容地址连同事件引用一并重写，清理基于旧 content_id 的 `applied_fingerprints`，不改变 `seen_messages`。
- 保留策略：捕获时按 `[retention] clip_max_age_days` / `clip_max_items` 清理**未置顶**条目；置顶条目保留。

## 6. 测试覆盖

- Go：`core/localstore`（插入、原文保留、重复复制、搜索、置顶、删除、清理、schema 版本）、`apps/desktop`（基线、重复复制、敏感跳过、暂停不回放、定时暂停持久化、apply 防回环、设置校验/写入/保留注释）、`core/config`。
- 前端 Vitest：格式化工具、Wails bridge（缺失后端时明确报错、默认参数、事件取消）、设置页（保存/错误/平台禁用/下载目录选择与恢复默认）、App 流程（文件历史与改下载目录）、文件历史页（发送/接收/路径/错误与搜索、方向、状态、时间筛选、选择文件与 Wails 拖放回调）、内嵌窗口控件、设备页（粘贴配对码、真实设备/在线状态、邀请）。
- Go 文件历史：`localstore.QueryTransfers` 过滤/分页/搜索/统计、`GetFileHistory` 方向/状态/时间过滤、`DownloadDir` 默认值/校验/热切换；管理台队列测试覆盖“文件投递”单行与逐设备受理/完成操作。
- Go 新增：桌面首次启动使用派生 DeviceId、JoinHub 在 WSS/QUIC hub 上完成配对并原地启动同步、文件发送/接收/重启续传、QUIC 优先/WSS 回退实际 Transport。
- 实机（Windows 11，`wails build` 后）检查过：总览、历史空态、设备页、设置保存（写临时配置）、暂停/恢复按钮、真实 Wails 绑定；把 exe 放到普通用户目录后，托盘初始化成功、关闭窗口只隐藏且进程继续存活。

```sh
go test ./...
pnpm test:admin
pnpm test:desktop
```

## 7. 下一步

下一步是真实 Windows + macOS 双机验收（含拖放、系统敏感标记、内联 HTML/RTF/PNG、文件列表与大 blob 往返），然后补 OS keystore、IPC 等增强；移动端内联富格式已完成。P0 的自动验收与验证命令见 [testing.md](./testing.md)。


> 2026-12-19：桌面 `SendFiles` 在 hub 断开且存在 mDNS 候选时回退 `sendFilesViaLAN` → `service.SendFileToLAN`，直连 QUIC 完成 FileOffer/FileAccept/ChunkFrame/FileDone；`SendFileToLAN` 会写 `transfers` 发送历史并按块更新 `bytes_done`；桌面 `CancelTransfer` 也能取消 LAN 直投（删除 active 跟踪、关闭连接并写 cancelled 终态），尚未做续传。
