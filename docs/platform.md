# 平台集成细节

> 配套：[design.md](../design.md) §5、[stack.md](./stack.md)、[clipboard.md](./clipboard.md)、[runtime.md](./runtime.md)。
> 每一节写清：**入口点、常驻方式、权限、自启动、崩溃后的行为**。这是"薄壳"的厚度。
> **v0.3 栈**：桌面 = Go + Wails 2（WebView2 / WKWebView）；移动 = React Native（Android 实现，iOS 留壳）；NAS = Go + Vite/React Web。

---

## 0. 共同约定

- 每个平台都有一个**平台适配层**，只实现三个 Go 接口（`core/platform`）：

```go
type ClipboardBackend interface {   // 读/写系统剪贴板
    Snapshot() (*RawClip, error)    // nil, nil = 没有内容
    Write(c *ClipContent) error
    Watch(cb func()) (Watcher, error)
}
type SecretStore interface {        // 主密钥 KEK 的保存
    Seal(plain, aad []byte) ([]byte, error)
    Open(sealed, aad []byte) ([]byte, error)
}
type NetInfo interface {            // 当前可达的网络、局域网地址
    LANAddrs() []netip.Addr
    IsMetered() bool
}
```

- 平台差异用 **Go build tags**（`clipboard_windows.go` / `clipboard_darwin.go` / `clipboard_linux.go`），**不做运行时 switch**；core 里只认上面的接口。**接口与带 build tag 的实现都在 `core/platform/` 同一个 package 里**（不再另有顶层 `platform/`）。**这些 Go 平台实现只服务桌面与 NAS。**
- **移动端没有 Go 协议 core**（ADR-0019）：Android 的协议/加密在 TypeScript 的 `core-ts`（React Native 的 JS 线程），系统集成在 Kotlin 原生模块（`apps/mobile/android/...`）。但**传输层有一个 Go 的薄 QUIC 桥**（`cmd/quicbridge`，c-shared + JNI 封 `quic-go`，ADR-0020）——它只搬字节，不含 necto 协议。`core/platform/` 里没有 Android 的 Go 协议实现，也没有 gomobile。
- 桌面壳（Wails）在同一个 Go 二进制里直接 import `core`；移动端 `core-ts` 的主传输是 **QUIC**（经 `quicbridge`，`lan`/`direct`/`relay` 三态），UDP 被封时回退 `wss://<nas>:<web-port>/ws/v1`（[protocol.md](./protocol.md) §2.5）。
- 每个平台的"读剪贴板上限"：单条内容读入后超过 `clipboard.max_capture_bytes`（默认 64 MiB）→ 丢弃并提示"内容过大"。
- 崩溃恢复：`nectod` 启动先扫 `transfers.state=active`、`outbox.state=pending`、`.part` 文件（[storage.md](./storage.md) §3）。

---

## 1. Windows

### 1.1 进程与窗口

- **不做 Windows 服务**（Session 0 读不到剪贴板，design §5.2）。做成**登录后自启的托盘程序**。
- 一个隐藏的 message-only 窗口（`HWND_MESSAGE`）承载 `WM_CLIPBOARDUPDATE`；托盘图标与菜单在同一个进程（**Wails 2 的托盘 API / `github.com/getlantern/systray`**）。
- 自启：`HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 写 `Necto.exe --autostart`；或在设置里用 `Shell_NotifyIcon` + 计划任务（任务计划更稳，可延迟 30 s 启动）。**P0 用 Run 键**，加 `--autostart` 时窗口不显示（只在托盘）。
- 单实例：命名 mutex `Global\necto-single-instance`（或 `nectod.lock`）；第二个实例把已有窗口唤出来并退出（`WM_USER` + 找窗口）。
- 退出菜单：`Pause 60m / Pause / Resume / Open Necto / Quit`。

### 1.2 剪贴板监听

```text
WM_CLIPBOARDUPDATE (hwnd, message)
  → 立即 OpenClipboard(hwnd) with retry (5 × 20ms)
  → GetClipboardData 依序：CF_UNICODETEXT → HTML Format → Rich Text Format → CF_DIBV5/CF_DIB → CF_HDROP → PNG
  → CloseClipboard
  → 交给 worker 线程做转换/敏感判定，不阻塞消息循环
```

- `OpenClipboard` 失败：**不是错误**（用户可能正拖选）；重试后放弃这一次，下个事件再来。
- `ChangeWindowMessageFilterEx` **必须**（UIPI）：低完整性进程（如浏览器）复制也要能收到。`WM_CLIPBOARDUPDATE` 属于 `WM_USER` 以上消息，未注册会被 UIPI 挡。
- **不要**在 message loop 里做 `Sleep`。

### 1.3 写剪贴板

- `OpenClipboard → EmptyClipboard → SetClipboardData(CF_UNICODETEXT, …) → CloseClipboard`。
- `SetClipboardData` 之后内存归系统，**不能**再 free。`GlobalAlloc(GMEM_MOVEABLE)` → memcpy → `GlobalLock/Unlock`。
- 写 HTML：同时写 `HTML Format`（`CF_HTML` header 重算，[clipboard.md](./clipboard.md) §4.3）和 `CF_UNICODETEXT`（降级版本）。
- 写 PNG：同时写 `CF_DIBV5` 与 `PNG`（注册格式 `"PNG"`）。DIB 要 32bpp BGRA + `biHeight` 为负（top-down）。**P0 用 `CF_DIBV5` + 位域掩码**（`red_mask=0x00FF0000, green=0x0000FF00, blue=0x000000FF, alpha=0xFF000000`）——`CF_DIB`（`BI_RGB`）的 32bpp 没有 alpha，带透明度的图会坏；Explorer 认 `CF_DIBV5` 的掩码写法。路径：Go `image.NRGBA`（`image/png` 解码）→ 写 `CF_DIBV5`。
- 写完**立刻**登记指纹（[clipboard.md](./clipboard.md) §5.1），因为 `WM_CLIPBOARDUPDATE` 可能在 `CloseClipboard` 之后马上到。

### 1.4 大文件复制（P2 的惰性粘贴；`IDataObject`）

（详见 [transfer.md](./transfer.md) §7，以及 [decisions.md](./decisions.md) ADR-0016 的 spike）

**spike 必须验证的技术点**：

1. `OleInitialize` + `OleSetClipboard`（不要 `SetClipboardData(HGLOBAL)`——`IDataObject` 不能那样塞）。
2. `IDataObject::EnumFormatEtc` 返回 `CFSTR_FILEDESCRIPTORW`、`CFSTR_FILECONTENTS`，以及 `CF_HDROP` 作为降级（如果给得了路径）。
3. `GetData` 对 `FORMATETC.lindex` 返回对应文件的 `IStream`；`Tymed = TYMED_ISTREAM`。
4. `IStream::Read(pv, cb, &pulRead)` 是 Explorer 拉数据的地方 → 从 `chunk` 读（本地或 NAS 拉）；要能返回部分读。**别用 `E_PENDING`**——Explorer 不轮询；用阻塞读。
5. 取消：Explorer 会 `IStream::Release` + `IDataObject::Release`；如果我们的 `Read` 正在阻塞，要用 `cooperative cancel`（另一个线程看到 release 计数 → `CancelIo`）。
6. **COM 的线程模型**：`IDataObject` 的调用来自任意 STA/MTA 线程；`Read` 里不能 `SendMessage` 到 UI 线程（死锁）。
7. 进程退出后剪贴板仍能粘贴：`OleSetClipboard` 的 `IDataObject` 在源进程退出后失效（延迟渲染的宿命）。→ 需要 `OleFlushClipboard`（会把数据实体化，但会把所有文件读进内存/临时盘 → 就不是惰性了）。**决定**：退出时若剪贴板里有我们的 promise → 提示"退出会中断正在粘贴的文件"，或只在有活跃粘贴时延迟退出。**这是 UX 要讲的**。
8. **P0 不做**；P0 复制文件就是"立刻复制路径/元数据"（`CF_HDROP` 之类的正常格式，字节走网络）。P0 的文件投递是从拖放区/托盘拖放 → 走 `FileOffer`。

### 1.5 文件拖放目标

- 托盘图标 / 主窗口的 drop target：`WM_DROPFILES`（`DragAcceptFiles`）或 `IDropTarget`（`OleRegisterDragDrop`）+ `IDropTarget::Drop` → `IDataObject` 里 `CF_HDROP` → 路径列表。
- 只要 `CF_HDROP`；粘到托盘 → 走 `FileOffer`。
- 多文件：`DragQueryFileW` 循环。

### 1.6 自启动与安装

- 安装器：NSIS 或 MSI。P0 用 **NSIS per-user**（无需管理员）——装到 `%LOCALAPPDATA%\Programs\Necto`，写 Run 键。
- 自启**自己写 Run 键**（不依赖框架插件）；Wails 产物是一个 `necto-desktop.exe`，WebView 资源由 Wails 打包进二进制。
- **WebView2 运行时**：Win11 自带；Win10（1809+）可能没有 → 安装器检测/引导安装 Evergreen WebView2 Runtime（Wails 文档的标准做法）。缺它 = 白窗。
- 前端构建：`apps/desktop/frontend`（React+TS+Vite）→ `wails build` 把 `dist` 打进 exe；开发用 `wails dev`。
- 卸载：删 Run 键、删 `%LOCALAPPDATA%\necto`（问用户是否保留历史）。
- 签名：未签 → SmartScreen。文档写明"更多信息 → 仍要运行"；不要试图绕过（会伤害用户信任）。

### 1.7 Windows 端口相关

- Windows Firewall：首次监听 UDP（mDNS）与 QUIC 端口 → 弹窗。**不要在安装时静默加防火墙规则**（需要管理员，且显得可疑）。P0 让用户点"允许访问"。
- 设备名：`SystemParametersInfo(SPI_GETCOMPUTERNAME)` 或 `GetComputerNameExW`。

---

## 2. macOS

### 2.1 形态

- **菜单栏 agent**（LSUIElement = true），没有 Dock 图标；点击菜单栏图标出 popover（**Wails 2 的托盘 API / `systray`** + 一个窗口）。
- 同时提供完整的设置窗口（从菜单栏打开）。
- 自启：`SMAppService.mainApp`（macOS 13+）/ `LaunchAgent` plist（`~/Library/LaunchAgents/com.necto.agent.plist`，12 及以下）。P0 用 LaunchAgent（兼容面大）。
- 单实例：`NSApplication` 本身 + 命名 `NSDistributedLock` 或 unix socket 存在性。
- **Wails 在 macOS 上用 WKWebView** 承载 `apps/desktop/frontend` 前端；后端 Go 与 core 同进程。
- **Go 没有 AppKit 绑定**：`NSPasteboard` / `NSWorkspace` / 睡眠通知这些走 **cgo + 一小段 Objective-C**（`core/platform/clipboard_darwin.go` + `clipboard_darwin.m`，只做剪贴板和前台应用名），不把 ObjC 扩散到 core。

> 实现现状：`clipboard_darwin.go/.m` 已提供文本 + HTML/RTF/PNG/文件 URL 的 `ClipboardBackend` + `ClipboardRevisioner`：通过 `NSPasteboard generalPasteboard` 读各类型，先检查 `org.nspasteboard.ConcealedType`；写入使用 `clearContents` + 对应类型/`writeObjects:`；`changeCount` 作为轮询修订号。NSPasteboard 调用经 `dispatch_sync` 留在主线程（在 Go 测试进程里没有 pumping 的 NSApplication 主循环，因此不做改动真实用户剪贴板的自动测试；需要 Wails 进程做手工验收）。前台应用名与系统级文件惰性粘贴（P2）尚未实现。`build/darwin/Info.plist` 已声明 `NSLocalNetworkUsageDescription` 与 `NSBonjourServices[_necto._udp]`；QUIC/mDNS 实现在 `core/quic` 与 `core/discovery`。

### 2.2 剪贴板监听（轮询）

```
Timer 750ms（后台）/ 500ms（前台窗口有焦点）
  → n = NSPasteboard.general.changeCount
  → n == last ? 继续等 : 读
  → 读 types → 敏感标记 → 取内容 → 归一化
  → last = n
```

- **必须在主线程**（`NSPasteboard` 不是线程安全的一概而论，且 `changeCount` 读很轻）。读大内容也放主线程会有 50–200 ms 卡顿 → **只读类型列表与 changeCount 在主线程，取 `data(forType:)` 放后台**（NSPasteboard 的 data 获取可跨线程，文档允许）。
- 首次启动基线：`last = current changeCount`，不发。
- **不要监听 `NSApplicationDidBecomeActiveNotification` 代替轮询**（后台没有它）。
- 内存：`NSImage` 转 PNG 用 `CGImage` + `NSBitmapImageRep`，别用 `TIFFRepresentation` 走 TIFF（体积）。

### 2.3 写剪贴板

```swift
// 语义示意（Swift 写法）；Go 实现用 cgo + Objective-C 调同一组 NSPasteboard API
let pb = NSPasteboard.general
pb.clearContents()
let item = NSPasteboardItem()
item.setString(text, forType: .string)
// html 时再 item.setData(htmlData, forType: .html)
pb.writeObjects([item])
```
- 写完立刻更新 `last = pb.changeCount`（自己写导致的增加了 1–2），并登记指纹。
- **不要 `declareTypes`**（那是 `setData` 用，不是 `writeObjects`）；`writeObjects` 自己会变更 changeCount。
- 图片：`NSImage` 加 `NSPasteboard.PasteboardType.png`。

### 2.4 权限

| 权限 | 什么时候要 | P0？ |
|---|---|---|
| 读剪贴板 | **不需要**（`NSPasteboard.general.changeCount` 免 TCC） | — |
| 辅助功能（Accessibility） | 自动粘贴（`CGEvent` ⌘V） | ❌ 不做，design §5.2 |
| 完全磁盘访问 | 同步 `~/Documents` 等（P2 sync） | ❌ |
| 通知 | 收到剪贴板时提示（`UNUserNotificationCenter`） | 可选 |
| 网络 | — | 不需要特殊权限 |
| 本地网络（macOS 15+） | 访问 LAN 设备（mDNS + QUIC 到局域网地址） | **需要**（`NSLocalNetworkUsageDescription` + `NSBonjourServices`）——**这是 macOS 15 的新要求，容易漏** |

> macOS 15（Sequoia）起，访问本地网络要弹"允许 Necto 查找本地网络设备"；`Info.plist` 必须有 `NSLocalNetworkUsageDescription`，且 mDNS 浏览要列 `NSBonjourServices = ["_necto._udp"]`。没有这两项，局域网发现会静默失败（不弹窗）。**P0 的"局域网发现"在 macOS 15 上依赖这个。**

### 2.5 自启动与后台

- LaunchAgent plist：`RunAtLoad=true`、`KeepAlive=true`（或 `SuccessfulExit=false` 避免崩溃重启雪崩）。
- 菜单栏 agent 用 `LSUIElement`。
- 睡眠：监听 `NSWorkspace.willSleepNotification` → 停轮询、断开连接；`didWakeNotification` → 重连、**重置基线** `last = changeCount`（不把醒来后已变化的内容当成一次新复制；用户在睡眠前刚复制的内容已在睡眠前被捕获）。
- App Nap：`NSProcessInfo.beginActivity(options: .userInitiated, reason: "necto sync")` 防止被挂起——但要克制（仅在有活跃传输时）。

### 2.6 分发

- `.dmg` + `.app`（`app` bundle id `com.necto.app`）。
- 未公证：用户**右键 → 打开**（或 `xattr -dr com.apple.quarantine`——文档给右键法，不给命令）。
- 公证需要 Apple Developer（$99/年）；P0 不做（ADR-0004）。
- 签名：ad-hoc（`codesign --sign -`）足够本机运行；不签名会 Gatekeeper 直接拦。

---

## 3. Android

> **v0.5**：UI 是 **React Native（TypeScript）**，协议/加密是同为 TS 的 **`core-ts`**（在 RN 的 JS 线程里跑，ADR-0019）；**传输是 QUIC**——经薄 QUIC 桥（c-shared + JNI 封 `quic-go`，ADR-0020）接入与桌面相同的绑定，恢复 `lan`/`direct`/`relay` 与 mDNS（`NsdManager`）；WSS 只作回退。没有 gomobile。
> 工程在 `apps/mobile`（裸 React Native CLI，不用 Expo）；同一工程保留 `ios/` 目录，**iOS 可编译但无业务**（§3.8）。

### 3.1 组件

| 组件 | 作用 |
|---|---|
| React Native 界面（TS） | 配对、设备列表、历史、设置、暂停 |
| **`core-ts`（TS，`packages/core-ts/` 包）** | 移动端协议核心：帧、握手、Envelope、`ClipPut`/`ClipAck`、`ChunkFetch`、队列/去重、敏感判定；传输适配：`transport/quic`（调 `QuicBridge`）+ `transport/ws`（WSS 回退） |
| **`QuicBridge`（Kotlin）+ `quicbridge`（Go，c-shared）** | 薄 QUIC 桥：dial/listen、流、`ExportKeyingMaterial`；**只包 `quic-go`**，不含 necto 协议 |
| **`NsdManager`** | Android 的 mDNS 发现：register + browse `_necto._udp`（需 `CHANGE_WIFI_MULTICAST_STATE`；部分 ROM 需 `MulticastLock`） |
| Kotlin 原生模块 `NectoModule` | React Native TurboModule：剪贴板（前台）、分享 intent 的流、Android Keystore、前台服务/通知；**不含协议逻辑** |
| `NectoService` | 前台服务（`connectedDevice` 或 `dataSync`）：让进程与 RN 的 JS 线程保持存活；不持有 Go core |
| `ShareActivity` | `ACTION_SEND` / `ACTION_SEND_MULTIPLE` 的 share target |
| `QuickTileService` | 快捷设置磁贴："把剪贴板发到电脑" |
| `NectoNotificationListener` | 通知镜像（P1） |
| `BootReceiver` | 开机自启（`RECEIVE_BOOT_COMPLETED`）→ 启动前台服务 |

### 3.2 生命周期

- 前台服务通知（固定的一条）：`Necto 正在运行` / `已暂停` / `离线（点击重连）`。
- 启动：`BootReceiver` / 应用前台 → `startForegroundService`。
- 停止：用户点"暂停"只停同步不停服务（否则磁贴没法用）；"退出"才 `stopSelf`。
- **厂商后台杀**：引导（首启 + 设置页）：电池优化白名单（`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`，需声明 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`）；MIUI/EMUI/ColorOS 的自启动设置深链（`package:` intent）；**不保证**，文档说明"国产 ROM 上可能还需要手动允许后台"。
- 网络：`ConnectivityManager` 的 `NetworkCallback` → 网络变化时重连。Doze 期间用 `setExactAndAllowWhileIdle` 心跳（省电），但**不**为了保活牺牲电池（design §5.2）。
- 传输大文件：用 `foregroundServiceType="dataSync"`（Android 14+ 需声明 + `FOREGROUND_SERVICE_DATA_SYNC` 权限）。Android 15 对 `dataSync` 有 6 小时/24h 限制。**P0 的 Android 只做剪贴板 + 小文件**；大文件放到 P1，用带进度的前台服务 + 用户可见的传输队列（不依赖 `WorkManager` 的小配额）。

### 3.3 分享入口

```xml
<activity android:name=".ShareActivity" android:exported="true">
  <intent-filter>
    <action android:name="android.intent.action.SEND"/>
    <category android:name="android.intent.category.DEFAULT"/>
    <data android:mimeType="text/plain"/>
    <data android:mimeType="image/*"/>
    <data android:mimeType="*/*"/>
  </intent-filter>
  <intent-filter>
    <action android:name="android.intent.action.SEND_MULTIPLE"/>
    ...
  </intent-filter>
</activity>
```

- `ShareActivity` 是**透明 Activity**（`Theme.Translucent.NoTitleBar`）：读 intent → 通过 `NectoModule` 的回调把内容交给 JS 侧的 `core-ts`（同一个 `ClipPut` 管道）→ 立刻 `finish()` + toast。JS 线程还没起时先拉起 RN 运行时。
- 大文件（`EXTRA_STREAM` 是 `content://` URI）：`contentResolver.openInputStream(uri)` 直接读，**先看 `OpenableColumns.SIZE`**；超阈值走 chunk 上传——流式分块，边读边切，不先复制到 cache。
- `Intent.EXTRA_TEXT`：文本。
- **不读剪贴板**（share 给的是内容本身）。

### 3.4 快捷设置磁贴

```kotlin
class ClipTileService : TileService() {
  override fun onClick() {
    // 磁贴不在前台：读剪贴板要交给一个透明的前台 Activity
    val i = Intent(this, ClipActivity::class.java)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
    startActivityAndCollapse(
      PendingIntent.getActivity(this, 0, i, PendingIntent.FLAG_IMMUTABLE))
  }
  override fun onStartListening() { tile.label = bridge.statusLabel() }
}
```

- 磁贴 `onStartListening` 时更新状态："已连接 / 离线 / 已暂停"。
- **API 33+ 前台读剪贴板也会弹系统 toast**（"Necto 已读取剪贴板"）——这是系统行为，不要试图绕过。
- **`TileService.onClick` 里不要直接读剪贴板**：Android 10+ 后台读剪贴板会被拒（`getPrimaryClip()` 返回 null 或抛 `SecurityException`）。磁贴不是前台窗口。
  **实现**：磁贴 → `startActivityAndCollapse` 启动透明 Activity `ClipActivity` → 在里面 `getPrimaryClip()`、检查 `EXTRA_IS_SENSITIVE`、经 `NectoModule` 把内容交给 JS 的 `core-ts`（同一个 `ClipPut` 管道）→ toast → `finish()`。这是 Android 10+ 的标准做法。
- 反馈：标签 + toast（"没有内容" / "已跳过（敏感）" / "已发送"）。
- 本条的**待验证项**已列 [testing.md](./testing.md) §6 的 P1 清单。

### 3.5 FileProvider / content URI（P2 惰性粘贴）

- 分享文件 → `FileProvider.getUriForFile`，`FLAG_GRANT_READ_URI_PERMISSION`。
- Android 上**不做**惰性剪贴板（design §7.5 表里写"支持"是方向，实操是"物化后分享"）。

### 3.6 权限清单（P0）

```xml
<uses-permission android:name="android.permission.INTERNET"/>
<uses-permission android:name="android.permission.ACCESS_NETWORK_STATE"/>
<uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>
<uses-permission android:name="android.permission.POST_NOTIFICATIONS"/>     <!-- API 33+ 运行时 -->
<uses-permission android:name="android.permission.RECEIVE_BOOT_COMPLETED"/>
<uses-permission android:name="android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"/>
<uses-permission android:name="android.permission.CHANGE_WIFI_MULTICAST_STATE"/>  <!-- mDNS 组播（NsdManager）+ MulticastLock -->
<uses-permission android:name="android.permission.ACCESS_WIFI_STATE"/>              <!-- WifiManager.MulticastLock -->
<!-- P1: BIND_NOTIFICATION_LISTENER_SERVICE（在自己的 service 上） -->
```
- **不要**申请 `READ_EXTERNAL_STORAGE`（用 SAF / content URI）。
- **mDNS（ADR-0020）**：`NsdManager` 的 register/browse 不需要运行时弹窗，但要 `CHANGE_WIFI_MULTICAST_STATE`；部分机型不持 `MulticastLock` 收不到组播。找不到时退回用 NAS rendezvous 给的候选地址。

### 3.7 移动端核心 `core-ts` 与原生模块边界

移动端没有 Go **协议** core（ADR-0019）：`packages/core-ts/` 是独立的 TypeScript 包，React Native 的 JS 线程直接 import（协议上不跨进程 / IPC）；**传输**经一个薄 QUIC 桥（`cmd/quicbridge`，c-shared + JNI 封 `quic-go`，ADR-0020）。

```
packages/core-ts/
  src/codec/ crypto/ frame/ envelope/ clipboard/ transfer/ store/
  src/transport/quic/   # 调 QuicBridge：dial/listen/stream/帧
  src/transport/ws/     # 回退：wss://<nas>/ws/v1（RN 内置 WebSocket）
  src/discovery/        # mDNS（NsdManager 回调）
  src/types.ts          # 与 IPC JSON 同形的 TS 类型
  test/                 # Vitest + golden
```

**QUIC 桥（`cmd/quicbridge` + `QuicBridge.kt`）**

- API ≤ 10 个函数：`startListener` / `stopListener` / `dial` / `accept` / `openStream` / `acceptStream` / `read` / `write` / `close` / `exportKeyingMaterial` + 连接/流事件回调。
- **只包 `quic-go` 的原语**（QUIC/TLS、流、ALPN `necto/1`、`ConnectionState().ExportKeyingMaterial`），**不含任何 necto 协议**：帧、握手、签名、加密都在 `core-ts`。
- JNI 是手写薄层（c-shared 导出 C ABI + `QuicBridge.kt` 的 `external fun`）。构建：`GOOS=android go build -buildmode=c-shared -o libquicbridge.so ./cmd/quicbridge`（NDK；arm64-v8a / armeabi-v7a / x86_64 / x86）。`.so` 是产物，不入库。
- **与桌面同一 QUIC 绑定**：`binding_method=0x01` + TLS exporter（桥把 exporter 传回 JS）；**WSS（0x02 + eph X25519）只是回退**。
- **入站**：移动端也跑 QUIC server（`quicbridge` 监听，前台服务期间），桌面能凭 mDNS 找到的地址直连过来；**relay** 仍经 NAS（`lan → direct → relay`）。
- **mDNS**：Android `NsdManager` register + browse `_necto._udp`（`CHANGE_WIFI_MULTICAST_STATE`；部分机型需 `WifiManager.MulticastLock` 才收到组播）。地址也可来自 NAS rendezvous。

- **对外 API 与 `core.Service` 同名同义**（`status`、`devices`、`sendText`、`pause`…）；返回形状与 IPC `status` / `devices.list` 的 JSON 一致，TS 类型放 `packages/core-ts/src/types.ts`。
- **密码学只用白名单库**（`@noble/*` 等，ADR-0019）；**不**在 RN 侧引入自研 crypto，也不用 Node 专属 API（Hermes 没有 WebCrypto，靠纯 JS 的 `@noble/*`）。
- **传输（主）**：QUIC（`quicbridge`）→ 与桌面同一绑定、三态寻址、mDNS；**（回退）**：RN 内置 `WebSocket` → `wss://<nas>:<web-port>/ws/v1`（UDP 被封 / 只能走反代时）。地址来自 mDNS / NAS rendezvous，或配对二维码的 `h=` / `w=` / 配置。
- **Kotlin 原生模块（TurboModule）`NectoModule` 不含协议**：`readClipboard()` / `writeClipboard(text)`（前台）、`openStream(uri)`（分享的 `content://`）、`sealKey(...)`（Android Keystore）、`startService()`/`notify()`。协议方法一个都没有。
- 本地 SQLite：用 RN SQLite 库（如 `@op-engineering/op-sqlite`）；可只实现设备库需要的子集（[storage.md](./storage.md) §3）。
- **JS 线程存活**：`NectoService` 前台服务保进程；`AppState` 进入 background 后 JS 仍在同进程运行（可配 `HeadlessJsTaskService` 定时兜底）；部分 ROM 会杀 —— P1 真机验证。
- 队列 / 存储转发服务在 NAS 侧，移动端与桌面设备用同一套 `nectod` 逻辑。
- **没有 gomobile**：`package.json` / Gradle 里没有 gomobile；只有 `libquicbridge.so`（c-shared）与 `QuicBridge.kt`。

### 3.8 iOS 预留壳（**暂不实现**）

- `apps/mobile/ios/`：React Native 的 Xcode 工程 + 一个 Swift 原生模块占位（`NectoModule.swift`），方法名与 Kotlin 侧对齐，**直接返回 "not implemented"**。
- 将来接入路径：**同一份 `core-ts`**（TS 在 RN 上跨平台）+ iOS 原生模块（剪贴板 / Keystore / 后台）+ **iOS 版 QUIC 桥**（与 Android 同构，待实现）。**不需要 gomobile**。现在不实现。
- 不做 iOS 专属系统集成（分享扩展、后台模式、`UIPasteboard` 监听）；界面上显示"iOS 尚未实现"或隐藏 iOS 入口。
- **CI**：只保证 iOS 壳能过编译（可选，P1 之后）；**不进 P0/P1 验收**。

> 实现现状（2026-12-19）：`cmd/quicbridge` 的 Go `c-shared` QUIC 原语桥已落地（十个 C ABI 导出函数、loopback 流/exporter 测试、四个 Android ABI 的 16 KB 页对齐交叉编译）；`core-ts` 已新增 `QuicClient` / `QuicBridgePort`、`nativeQuicBridge` 与 `DeviceSession`；`apps/mobile/` 的 React Native 0.77 Android 应用已接入 Keystore 密封身份、扫码/粘贴配对码 + SAS 确认、QUIC 优先/WSS 回退（含 NsdManager mDNS 地址发现）、断线重连、文本收发、分享文本/文件、手机接收文件并落盘、剪贴板磁贴、前台服务、Headless JS 后台、通知镜像（Android NotificationListener → core-ts → Go service → 桌面应用内卡片与回复）与 `assembleDebug` 构建（newArch=false），详见 [mobile.md](./mobile.md)。已接入手机 QUIC server、LAN 直连、NAS relay（`RELAY_OPEN/OPENED/DATA`）、常驻 relay listener、直连续传/取消和三态寻址 helper；仍未完成：通知撤回/点击跳转等增强、真机/模拟器验收；iOS 只有空壳。桌面端已实现 `core/quic` + `_necto._udp` mDNS + 桌面配对/设备/文件拖放（落在主窗口设备页，不是托盘图标）；Windows 仍为剪贴板序号轮询而非 `WM_CLIPBOARDUPDATE`；macOS/Windows/Linux 的富格式与文件列表剪贴板后端已实现（Linux 通过 wl-clipboard/xclip）。

---

## 4. NAS（Linux 无头）

### 4.1 进程

- `nectod` + systemd unit（`/lib/systemd/system/nectod.service`）：`User=necto`、`Group=necto`、`Restart=always`、`RestartSec=3`、`ProtectSystem=strict`、`ReadWritePaths=/var/lib/necto`、`PrivateTmp=true`、`NoNewPrivileges=true`。
- 数据目录 `/var/lib/necto`（`StateDirectory=necto`），配置 `/etc/necto/necto.toml`。
- Docker 镜像：`ghcr.io/<org>/necto:<version>`，`VOLUME /var/lib/necto`，`EXPOSE 4433/udp`（QUIC）+ `8080/tcp`（管理页）。用 `docker compose up -d`。
  - 镜像用非 root 用户 `necto`（uid 1000）；**卷的权限**是 Docker 部署最常见的失败点：`docker compose` 里
    ```yaml
    volumes:
      - ./necto-data:/var/lib/necto
    ```
    若宿主机目录是 root 所有（Docker 自动创建的），容器内 uid 1000 写不了 → 文档给 `chown -R 1000:1000 ./necto-data` 或 `user: "${UID}:${GID}"`。
  - **不要**在镜像里 `chmod 777`。
- 配置文件里的密钥不写明文；`keys.db` 的 KEK 在 Linux 上来自 `--keyfile /run/secrets/necto_kek`（Docker secret）或 `systemd-creds`。
  - `nectod --keyfile <path>` 已接入 `core/keystore.KeyfileProvider`；未指定时默认 `<storage.root>/master.key`（0600；Linux 默认即 `/var/lib/necto/master.key`，root 可读的 0600 文件就是 NAS 管理员的可信边界）。首次打开 `keys.db` 会生成设备身份并持久化 knot_id/epoch；已有文件不会被覆盖。
- 时间：用 `CLOCK_REALTIME` 只做展示与 TTL（`expires_at = received_at + ttl`，用本地时钟算，不信任发送方的时间）。

### 4.2 端口与发现

| 用途 | 端口 | 协议 |
|---|---|---|
| QUIC（设备连接 / relay / 文件块） | `4433`（可配） | UDP |
| mDNS 广播 | `5353` | UDP（组播） |
| Web 管理页 | `8080`（可配） | TCP（默认**只监听 127.0.0.1**，反向代理由用户自定；或 `web.bind=0.0.0.0` 显式打开） |
| WebDAV（P2） | 同上 `/dav` | TCP |

- Web 管理页（`apps/admin`）：**读面板**用 admin **账号 + 密码**登录（设备、队列、存储、审计）；**发送**（P1，ADR-0021）需要先在页面里把浏览器解锁成一个 `platform=web` 的 knot 成员（用已信任设备的 SAS 配对）。登录只能读，不能发送。**不**提供"浏览历史剪贴板内容"的界面（虽然解锁后浏览器在密码学上是能解的成员）。
- 反向代理：用户用 Caddy/Nginx 终结 TLS 时，注意 QUIC 是 UDP（大部分反代不管 UDP）——**QUIC 端口要直接暴露**，别只反代 8080。

### 4.3 权限与路径

- 所有落在 `/var/lib/necto` 下的文件 0600/0700，owner 是服务用户。
- **不**挂载用户的 SMB/NFS 共享到 `/var/lib/necto`（那是存储后端争论，v1 不做；design §5.2 已提 SMB/NFS 边界）。
- 备份：`sqlite3 /var/lib/necto/hub.db ".backup /backup/hub.db"` + `rsync chunks/`（先停服务或接受不一致）。文档给脚本。

### 4.4 健康检查

- `GET /healthz`（无认证，只返回 `{"ok":true,"version":"…"}`）——给 Docker healthcheck。
- `necto status` 经 IPC 看：监听地址、在线设备数、队列深度、存储用量、最后错误。
- systemd 的 `WatchdogSec=30`：`nectod` 每 15 s `sd_notify(WATCHDOG=1)`（或简化：不启用 watchdog，用 restart=always）。

### 4.5 Web 管理页（Vite + React + TS）

- 源码在 `apps/admin`（**Vite + React + TypeScript + Tailwind CSS**）；根目录执行 `pnpm build:admin` 产出 `dist/`。`apps/admin/embed.go` 用 `//go:embed dist` 导出 `embed.FS`，`cmd/nectod` import 它把管理页打进二进制（**生产不需要 Node**）。开发时 `go run ./cmd/nectod --web-dir apps/admin/dist` 或 `pnpm dev:admin` 后配合 `:8080` 的 `nectod`。
- Go 侧只用标准库 `net/http`：静态文件（SPA fallback 到 `index.html`）+ JSON API + 一个 WebSocket 端点（Go WebSocket 库，如 `github.com/coder/websocket`）。**不**引入 Node 服务、不 SSR。
- 路由（P0）：

| 路由 | 用途 |
|---|---|
| `GET /healthz` | 无认证，`{"ok":true,"version":"…"}`（Docker healthcheck） |
| `GET /api/status` | 版本、队列深度、存储用量、在线设备数 |
| `GET /api/devices` | 成员与在线状态（同 `DevList`，已解码部分） |
| `GET /api/queue` | 队列摘要（匿名计数，不含正文） |
| `GET /api/queue/{envelope_id}` | 该信封所在逻辑队列行（文件 thread 含投递/受理/完成步骤）的逐设备进度与投递日志（成员名/平台/状态/时间戳，不含正文） |
| `GET /api/audit?limit=` | 审计日志（不含正文） |
| `GET /api/events` | SSE：队列/设备变化推送（P0 可选轮询） |
| `POST /api/auth/login` | `{username, password}` → JSON `{token, expires_at_ms, username}`；失败统一 401（ADR-0023） |
| `POST /api/auth/logout` | 吊销当前 Bearer token |
| `GET /ws/v1`（Upgrade: websocket） | **WSS 绑定**（[protocol.md](./protocol.md) §2.5）：移动端 UDP 回退 + **admin web 发送**。TLS 必须、二进制消息；用 necto 握手认证（设备身份 + 成员表），与 admin 登录凭据无关 |

- **认证分两层（ADR-0021 / ADR-0023）**：
  - **面板登录（账号 + 密码）**：NAS 上用 `necto admin add <username>` 创建管理员账号（Argon2id 存哈希；**没有默认账号**）。`POST /api/auth/login` 成功返回 **JSON Bearer token**（不是 cookie）；前端存 `sessionStorage`，之后每个 `/api/*` 请求带 `Authorization: Bearer <token>`。**服务端从不发 `Set-Cookie`**。TTL 30 min 滑动 / 绝对 12 h；`POST /api/auth/logout` 吊销；`necto admin passwd` / 禁用账号会吊销该用户全部会话。它只让浏览器读只读面板（设备、队列、存储、审计）。
  - **发送解锁**：要让浏览器能发送，必须先把它配对成 **web 成员**（`platform=5`）。操作员在已信任设备上运行 `necto pair --sas` 得 6 位码 → 在 admin 页「解锁 / 配对」输入 → 走 [protocol.md](./protocol.md) §4.6 的配对帧（经 `/ws/v1`）→ 浏览器生成自己的 Ed25519 / X25519 身份（私钥 IndexedDB）→ 收到 `KeyGrant`（里面封着 `knot_key[epoch]`）。**登录凭据（账号密码 / Bearer token）不能发送**。`knot_key` 只留内存；但 `KeyGrant` 密文存 IndexedDB → 页面加载时用浏览器 X25519 私钥解封，**刷新 / 重启浏览器不用重新配对**（ADR-0022）。可选「口令门」或「仅本次会话」。
  - 解锁后浏览器就是正规成员：见 [security.md](./security.md) §8.4 与 [decisions.md](./decisions.md) ADR-0021。
- 不引入 React 的 SSR 框架（Next 等）：它是嵌在 Go 二进制的静态 SPA，不是独立 Node 应用。
- `/ws/v1` 有两个用途：**移动端的 UDP 回退**（QUIC 被封锁时）+ **admin web 的发送通道**（始终）。两者都走同一 Web 端口；`web.bind` 默认只监听 127.0.0.1 → 要用就得显式放开或反代转发 Upgrade（路径 `/ws/v1`，HTTP/1.1）。**移动端主路径是 QUIC**（UDP，默认 `4433/udp`）。
- `apps/admin` 与 `apps/desktop/frontend` 共享 `packages/web-shared` 的 TS 类型与设计 token（`devices`、`queue`、`status` 数据结构）；数据来源是 Go 生成/手写镜像的类型（见 [stack.md](./stack.md) §4）。

#### 发送（P1 追加，ADR-0021：「主动输入剪贴板」+「文件下发」）

| 功能 | 页面操作 | 走什么 |
|---|---|---|
| **发剪贴板** | 文本框输入 → 选「全部设备」（默认）或多选 → 提交 | 标准 **`ClipPut`**（`kind=0`；`recipients=[]` = knot 全员，不含 sender）。浏览器用 `core-ts` 自己加密 + 签名 → `Envelope` → `SEALED` 经 **WSS `/ws/v1`** 发给 NAS → NAS 按 recipients 入队 |
| **发文件** | 拖拽 / 选择文件 → 提交 | 浏览器 FastCDC 分块 → 每块收敛加密 → `BLOB_CHUNK` 经 WSS 上传 NAS → **`FileOffer`**（`mode=drop`，eager 上传已完成）；接收方从 NAS `ChunkFetch` 取块 |

- 与桌面 / 移动发出的消息**完全一样**，设备端不需要区分来源。
- 浏览器端复用 `packages/core-ts`（CBOR / 签名 / XChaCha20 / 分块）——和 RN 同一份 TS 协议实现；`packages/web-shared` 仍只放 web 类型与设计 token。
- 走 **WSS `/ws/v1`**（`binding_method=0x02` + eph X25519；浏览器只有 WebSocket，**没有 QUIC**）。对 admin web 这是主通道，不是回退。
- `seq`：浏览器 IndexedDB 里的单调计数（origin = web 成员的 `device_id`）。
- 审计：`web.unlock` / `web.clip_put` / `web.file_offer`（不记正文）。

---

#### 部署形态：内嵌（默认）与单独 Docker（可选，ADR-0024）

| 形态 | 前端谁提供 | `nectod` 的 `[web] admin` | 场景 |
|---|---|---|---|
| **内嵌（默认）** | `apps/admin/embed.go` 的 `//go:embed dist` → 打进 `nectod` 单二进制 | `"embed"` | 单机 / 小部署：一个二进制 + 一处 TLS |
| **单独 Docker** | `ghcr.io/<org>/necto-admin:<version>`：node 构建 → nginx/Caddy 只发静态文件 | `"off"`（只出 `/api/*`、`/ws/v1`、`/healthz`） | 已有反代 / 想把管理台独立发布 / 换前端节奏 |

单独部署时推荐**同一个反向代理、同一个 origin 按路径分流**：

```
https://nas.example.com
├── /                     → admin 容器（静态 dist）
├── /api/*                → nectod:8080
├── /ws/v1  (WebSocket)   → nectod:8080
└── /healthz              → nectod:8080
```

- 这样前端继续用相对路径，**不用配 CORS**；`Authorization: Bearer` 照旧，无 cookie。
- 反代要转发 `/ws/v1` 的 **Upgrade**（Nginx 要 `proxy_set_header Upgrade $http_upgrade; Connection "upgrade"`；Caddy 天然支持）。
- **不同 origin** 的 admin：配 `[web] allowed_origins = ["https://admin.example.com"]` 做精确 CORS（不要 `*`；不 `Allow-Credentials`；预检允许 `Authorization, Content-Type`）；WS 另校验 `Origin`。两端都要 HTTPS。
- `nectod` 的 8080 **只在 compose 内网暴露**（`web.bind = "0.0.0.0:8080"` 是容器内），不要把 8080 直接映到公网；由反代终结 TLS。
- 镜像/编排：`deploy/docker/Dockerfile.admin` + `admin.nginx.conf` + `compose.yaml`；admin 与 nectod **同 release tag**，`/api/status.version` 不匹配时 UI 提示。
- 新配置：`[web] admin = "embed" | "off" | "<dir>"`、`[web] allowed_origins = []`（见 [runtime.md](./runtime.md) §2.1）。

---

## 5. 平台能力与 P0 范围对照

| 能力 | Win | macOS | Android | NAS |
|---|---|---|---|---|
| 读剪贴板 | 监听事件 | 轮询 | 前台/分享 | — |
| 写剪贴板 | ✅ | ✅ | ✅ | — |
| 文件投递 | 拖到托盘 | 拖到菜单栏 | 分享 | 收 |
| 自启动 | Run 键 | LaunchAgent | BootReceiver | systemd |
| mDNS 广播 | ✅（防火墙放行） | ✅（macOS 15 需 plist） | 系统 NsdManager | ✅ |
| 后台常驻 | 托盘 | 菜单栏 | 前台服务 | 常驻 |
| 通知 | 托盘气泡 | `UNUserNotification` | 前台上常驻通知 | — |

---

## 6. 未决

| 项 | 说明 | 何时 |
|---|---|---|
| Windows 托盘与 Wails 的集成方式（用 Wails 的托盘 API / systray 还是自己 `Shell_NotifyIcon`） | Wails 2 优先；底层就是 `Shell_NotifyIcon`，注意 callback 线程 | 实现时 |
| Wails 2 vs Wails 3 | v2 稳定线起步；v3 正式后评估 | v1 之后 |
| `core-ts` 与 Go 的 golden 向量是否逐字节一致、TS 密码学在真机上的性能 | P0 前的互操作测试（[decisions.md](./decisions.md) ADR-0019） | 立即 |
| Android QUIC 桥（`cmd/quicbridge` 的 c-shared + JNI） | NDK 交叉编译 4 ABI、JNI 线程/内存/生命周期、`ExportKeyingMaterial` 透传、16 KB page size | P1 前 spike |
| Android mDNS（`NsdManager` + `MulticastLock`） | 不同 ROM 的组播/注册行为；不可靠时用 NAS 候选地址兜底 | P1 前真机 |
| 移动端 WSS 回退的 NAT / 反代配置（`web.bind`、`/ws/v1` 的 Upgrade） | 只有 UDP 走不通时才需要；首次配对引导要验证可达性 | P1 前 |
| macOS 15 本地网络授权的用户体验 | 首次弹窗必须解释清楚"用于发现同一 Wi-Fi 下的设备" | 首启引导 |
| Android 厂商保活指导页 | 先做通用电池优化 + 深链；逐家 ROM 是耗时间的活 | P1 后期 |
| 是否给 macOS 做公证 / Windows 买证书 | 见 ADR-0004；先看用户反馈 | v1 之后 |
| NAS 的 WebDAV 出口 | P2；设计为只读挂载 `/dav/<drop_id>/<name>` | P2 |
