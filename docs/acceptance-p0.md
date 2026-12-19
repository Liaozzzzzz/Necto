# Necto P0 真机验收计划

> 适用代码：`main` 上的 P0 交付提交（版本串 `0.1.0-dev`，具体提交与产物哈希见交付包的 `manifest.json` / `SHA256SUMS`）。
> 对应设计：[design.md](../design.md) §12 的 P0 范围与四条验收标准；自动测试映射见 [testing.md](./testing.md) §1。

## 0. 验收目标与通过口径

本计划验证一台 **NAS + Windows 桌面 + macOS 桌面** 的真实 P0 闭环：

- **A1**：Windows 复制文本，3 秒内出现在 macOS 剪贴板；反向也通过。
- **A2**：从 Windows 向 macOS 投递 100 MiB 文件，落地文件 SHA-256 一致。
- **A3**：接收端断开网络 30 秒后恢复，离线期间产生的文本不丢、不重复；文件也能补传。
- **A4**：系统标记为敏感的剪贴板内容不跨端、不入本机历史、不进入日志。
- **基础项**：首台设备用 NAS bootstrap 配对；第二台设备用桌面二维码/配对码加入；重启后仍配对并自动重连；QUIC 优先、WSS 回退可达。

**P0 通过条件**：A1–A4 全部通过，配对与重启项通过，没有阻塞数据丢失、重复应用或密钥信任的 P0 缺陷。证据保存在同一个验收目录，至少包括每项的时间、结果、截图/录屏和相关哈希。

**范围说明**：图片/HTML/RTF 剪贴板、移动端、直接设备间（不经 NAS）QUIC、OS keystore、CLI IPC、自动轮换与富格式属于 P0 之后范围，本计划不把它们算作 P0 阻塞项；Windows 仍是剪贴板轮询（不是 `WM_CLIPBOARDUPDATE` 事件）。

## 1. 环境与拓扑

| 节点 | 要求 | 建议验收机 | 作用 |
|---|---|---|---|
| NAS | Linux x86_64 或 arm64；可写数据目录；UDP 4433（可改）与 TCP 8080（可改）能从桌面对端访问 | 一台常在线 Linux/NAS | `nectod`、`necto`、CAS、存储转发 |
| Windows 桌面 | Windows 10/11 x64；WebView2 Runtime；普通用户可启动 GUI | 真机或虚拟机 | A1–A4 的发送/接收端 |
| macOS 桌面 | macOS 13+，推荐 Apple Silicon（本包为 arm64）；允许本地网络 | 与 Windows 同一 Wi‑Fi/局域网 | A1–A4 的另一端 |

> 验收网络应是可信局域网。为从另一台机器完成 WSS 配对，NAS 的 `web.bind` 需要监听 LAN 地址（例如 `0.0.0.0:8080`）或前面有同源 TLS 反向代理；只监听 `127.0.0.1` 只适合 NAS 本机测试。QUIC 走 UDP，必须另行放行/映射 `network.listen_port`（默认 4433/udp）。如果只测 QUIC、不需要 WSS 回退，可临时不开放 8080，但这样无法验证 P0-REG-02 的回退。

拓扑：

```
Windows 桌面 ──(LAN: UDP 4433 QUIC 优先；TCP 8080 /ws/v1 回退)──┐
                                                              ├──> NAS nectod :4433/udp + :8080/tcp
macOS 桌面   ──(LAN: UDP 4433 QUIC 优先；TCP 8080 /ws/v1 回退)──┘
```

## 2. 交付包

交付包位于 `dist/necto-p0-acceptance-20261218/`，并整体压缩为 `dist/necto-p0-acceptance-20261218.zip`：

| 文件 | 内容 | 安装方式 |
|---|---|---|
| `windows/necto-desktop-0.1.0-dev-windows-amd64.zip` | `necto-desktop.exe`、`necto.exe` | 解压到普通用户目录，运行桌面 exe |
| `macos/necto-desktop-0.1.0-dev-macos-arm64.zip` | `Necto.app`、可选 `necto` CLI | 解压后右键打开 `Necto.app` |
| `nas/necto-0.1.0-dev-linux-amd64.tar.gz` | `nectod`、`necto`、配置样例 | 解压到 `/opt/necto` 或任意可执行目录 |
| `nas/necto-0.1.0-dev-linux-arm64.tar.gz` | 同上，arm64 | 同上 |
| `nas/necto-nectod-0.1.0-dev-linux-amd64.tar` | 可导入的 Docker 镜像（x86_64） | UGOS Pro：Docker → 镜像 → 本地镜像 → 导入 |
| `nas/necto-nectod-0.1.0-dev-linux-arm64.tar` | 可导入的 Docker 镜像（arm64） | 同上 |
| `ugreen/compose.yaml` | UGOS Pro 的 Docker Compose 配置 | Docker → 项目 → 创建，粘贴/导入 |
| `UGREEN-UGOS-PRO.md` | 绿联 UGOS Pro 从导入镜像到首次配对的逐步说明 | 阅读 |
| `tools/set-concealed-clipboard.ps1` | 写入 Windows 系统敏感标记的剪贴板 | A4 用 |
| `tools/set-concealed-clipboard.swift` | 写入 macOS `org.nspasteboard.ConcealedType` | A4 用 |
| `P0-ACCEPTANCE.md` | 本计划 | 阅读 |
| `SHA256SUMS`、`manifest.json` | 校验和、来源提交、生成时间与平台 | 先校验 |

**先校验包。** macOS/Linux：

```sh
cd necto-p0-acceptance-20261218
shasum -a 256 -c SHA256SUMS
```

Windows PowerShell：

```powershell
Get-FileHash .\windows\necto-desktop-0.1.0-dev-windows-amd64.zip -Algorithm SHA256
Get-FileHash .\nas\necto-0.1.0-dev-linux-amd64.tar.gz -Algorithm SHA256
# 与 SHA256SUMS / manifest.json 对照
```

当前包是未公证/未签名的验收构建：Windows SmartScreen 可能提示，选择“更多信息 → 仍要运行”；macOS 首次需在 Finder 右键 `Necto.app → 打开`。macOS 15 会询问“查找本地网络设备”，必须允许；Windows 防火墙首次询问 UDP 时允许私有网络（或手动放行 4433/udp）。

## 3. 安装与基线

> **绿联 UGOS Pro 用户**：建议用上面的 Docker 镜像与 Compose 项目部署，直接照 [UGREEN-UGOS-PRO.md](./ugreen-ugos-pro.md) 的步骤操作。下文的 systemd 方式适用于普通 Linux；UGOS Pro 也支持在开启 SSH 后手动使用裸二进制包。

### 3.1 NAS（裸机 / systemd）

1. 解压对应架构的 NAS 包到 `/opt/necto`（不要覆盖已有生产数据），准备一个仅服务用户可写的 `/var/lib/necto`。
2. 从 `necto.example.toml` 复制配置到 `/etc/necto/necto.toml`；至少修改：
   - `[storage] root = "/var/lib/necto"`
   - `[network] mdns = true`、`listen_port = 4433`
   - `[web] enabled = true`、`bind = "0.0.0.0:8080"`、`admin = "embed"`
   - `[file] auto_accept = true`
3. 首次启动前创建管理员并设置好权限：

```sh
sudo install -d -m 700 -o necto -g necto /var/lib/necto
sudo -u necto /opt/necto/necto --config /etc/necto/necto.toml admin add admin
```

4. 启动（前台验收可直接运行；生产用 systemd unit）：

```sh
sudo -u necto /opt/necto/nectod --config /etc/necto/necto.toml
```

5. 基线检查（`healthz` 应返回 `{"ok":true,"version":"0.1.0-dev"}`）：

```sh
curl -fsS http://<NAS-IP>:8080/healthz
# 日志应包含 "QUIC listener ready"、mDNS advertised（若启用）和 admin web listening
```

6. 检查 UDP 4433 已监听（`ss -lunp | grep 4433`；按实际端口）。同一 LAN 的 macOS 上可运行 `dns-sd -B _necto._udp` 观察广播；找不到不一定阻塞（配对码里的 `q`/显式地址仍可工作），但请记录。

### 3.2 Windows 桌面

1. 解压 `necto-desktop-0.1.0-dev-windows-amd64.zip` 到 `%LOCALAPPDATA%\Programs\Necto` 之类的普通用户目录。
2. 运行 `necto-desktop.exe`；确认托盘图标、窗口“总览/历史/设备/设置”都可打开。
3. 首次运行允许防火墙私有网络访问（UDP）；若弹出 SmartScreen，按上文验收提示放行。
4. 记录默认数据位置：`%LOCALAPPDATA%\necto\`（`necto.db`、`keys.db`、`master.key`、`chunks/`）。

### 3.3 macOS 桌面

1. 解压 zip；右键 `Necto.app → 打开`。如果是 Apple Silicon 包，确认是 arm64 机器；Intel 机器不能直接用此包。
2. 允许“查找本地网络设备”；在“系统设置 → 隐私与安全性 → 本地网络”确认 Necto 已开启。
3. 确认菜单栏/窗口能打开，数据位置为 `~/Library/Application Support/necto/`。
4. 记录 `lipo -archs Necto.app/Contents/MacOS/necto-desktop`（应为 `arm64`，用于环境记录）。

## 4. 配对与在线状态

### P0-PAIR-01 空 hub 的首次配对（bootstrap）

1. 在 NAS 上执行（`--hub` 用桌面对端可访问的 LAN 地址；默认 `web.bind` 若是 `127.0.0.1`，其他人无法连）：

```sh
/opt/necto/necto --config /etc/necto/necto.toml pair bootstrap \
  --hub ws://<NAS-IP>:8080/ws/v1 --sas
```

2. 终端会输出一次性 `necto://pair?...` URI（含 `w`/可选的 `q`），把它完整交给 Windows 桌面。
3. 在 Windows 的 **设备** 页（未配对状态）粘贴 URI，点击“配对并连接”。预期：页面提示配对成功并原地进入已配对；状态显示“已连接”；设备列表有 NAS/本机；再次启动仍有效。
4. 如果开启 `--sas`，在候选设备的成功提示/终端输出与 NAS 终端打印的 6 位 SAS 对照；二维码路径的安全锚是一性 `join_token` + 握手确认签名，SAS 是附加人工视觉核对。记录是否一致。
5. 记录 Windows 页面显示的 transport（应为 `QUIC` 或 `WSS 回退`，配合日志中的实际连接）。

### P0-PAIR-02 从已配对桌面邀请第二台设备

1. Windows 设备页点击“生成配对码”，等待出现二维码、URI 与 5 分钟倒计时。
2. macOS 设备页粘贴同一 URI，点击“配对并连接”。预期：Windows 的设备列表出现 macOS 且显示在线；macOS 设备列表出现 Windows 且显示在线。
3. 在 Windows 上点“重新生成”，旧码不应再可用；新码在过期后应不能配对（可用 `time.sleep`/等待或改系统时间做辅助观察，非阻塞）。
4. 关闭并重启两台桌面应用（以及 NAS 可选重启），等待自动重连；配对关系与设备列表应保留，不应重新要求配对。

## 5. 四条 P0 验收

每项都要记录结果、耗时、截图和根因（失败时）。

### P0-A1 文本跨端（A1）

**前置**：Windows、macOS 在线，设备页 transport 为 QUIC（若当前环境只能 WSS，记为环境限制但仍测功能）。

1. 在 Windows 记事本/浏览器复制唯一字符串，如 `NECTO-P0-A1-<时间戳>-中文-😀`，同时开始计时。
2. 在 macOS 的任意文本输入框 `pbpaste`，记录是否出现、内容是否逐字一致。
3. 反向：macOS 复制唯一字符串，在 Windows 用 `Get-Clipboard` 确认；再各重复至少 20 次（可在终端用脚本记录时间）。
4. **通过标准**：每次 ≤3 s（局域网目标 P95 ≤1 s）；首尾空格/换行/Unicode 完全一致；没有循环回环产生的重复条目；同一文本连续复制两次应形成两条事件（同内容可去重内容表）。记录最大/中位延迟。
5. 额外检查：双方历史搜索能看到远端来源条目；重启后历史仍在。

### P0-A2 100 MiB 文件拖放（A2）

1. 在 Windows 生成固定大小的 100 MiB 随机文件并记下 SHA-256（PowerShell）：

```powershell
$path = "$env:USERPROFILE\Desktop\necto-p0-100m.bin"
$bytes = New-Object byte[] (100MB)
(New-Object System.Random 20261218).NextBytes($bytes)
[IO.File]::WriteAllBytes($path, $bytes)
Get-FileHash $path -Algorithm SHA256
```

2. 在 Windows 的“文件历史”页，把该文件从 Explorer 拖到“把文件拖到这里，或者直接选择”区域（不是拖进浏览器页面其他位置）。
3. 在 macOS 等待完成，检查系统“下载”目录（默认 `~/Downloads`）下的 `necto-p0-100m.bin`。用 `shasum -a 256` 对比两端哈希；同时检查文件大小 104857600 字节。
4. 额外测一次“选择文件”按钮和一次同名文件（应生成 `... (1).bin`，不得覆盖）；额外发送一个 0 字节文件，应正常落地。
5. **通过标准**：100 MiB 完整落地且 SHA-256 一致；发送端最终显示已发送/完成；接收端没有多份重复文件；同名不覆盖。

### P0-A3 断网 30 秒、重连补发、去重（A3）

1. 先让两端各同步一次并确认稳定。
2. 断网 macOS（关闭 Wi‑Fi 30 秒；或禁用网卡）。期间 Windows 连续复制 3 条不同文本，并拖 1 个 1–10 MiB 文件。
3. 30 秒后恢复 macOS 网络，等自动重连（无需重启）；观察两边设备页在线状态与传输完成提示。
4. 可选：在断网期间重启 macOS 应用，再恢复网络，验证 outbox/transfers 持久化；再在 NAS 重启后验证重连。
5. **通过标准**：3 条文本都只在 macOS 各出现一次；文件落地一次且哈希一致；恢复后发送端 outbox 最终清空；没有重复粘贴/重复条目；稍后新复制的内容仍能同步。
6. 记录断网时长、恢复耗时、是否使用 QUIC、是否发生回退。

### P0-A4 系统敏感标记（A4）

1. 在 Windows 用随包脚本把唯一秘密写入剪贴板（会带 `ExcludeClipboardContentFromMonitorProcessing` 标记）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\set-concealed-clipboard.ps1 "NECTO-P0-A4-WIN-<时间戳>"
```

2. 等 10 秒，确认 macOS 剪贴板/历史没有该字符串，Windows 历史搜索也没有。Windows 总览的“敏感内容跳过”应增加。
3. 在 macOS 用脚本写入 `org.nspasteboard.ConcealedType` 标记的秘密，确认 Windows 同样不接收、不进入历史。可在两边日志目录检索该字符串，必须查不到。
4. **通过标准**：两个方向的秘密都不跨端、不入历史、不出现在日志/截图（不要把秘密值写进证据文件）。
5. 注意：本项验证的是 **OS 系统标记**；启发式敏感判断（如高熵/密码样文本）在 P0 的默认路径仍以本地/普通文本处理，不在本项通过条件内。

## 6. 回归与稳定性检查

| 用例 | 操作 | 通过标准 |
|---|---|---|
| P0-REG-01 重启 | 依次重启 Windows/macOS 应用；再重启 NAS；观察自动重连与历史/设备 | 不需重新配对；设备状态恢复；历史不丢；无重复条目 |
| P0-REG-02 WSS 回退 | 临时阻断 Windows 出站 UDP 4433（例如创建防火墙规则后重启应用；测完删除规则），保留 TCP 8080 | 2 s QUIC 尝试后自动显示 `WSS 回退 · 同步中`，A1 仍通过；恢复 UDP 后重启应回到 `QUIC` |
| P0-REG-03 大/空文件 | 100 MiB（A2）、0 字节、同名文件 | 全部落地；哈希/大小正确；同名不覆盖 |
| P0-REG-04 Admin Web（可选回归） | `admin add` 后浏览器登录 `http://<NAS-IP>:8080`；未解锁不能发送；用 `pair invite --sas` 解锁后可发文本/文件 | 页面登录、SAS 解锁、发送、退出正常；管理员凭据不能绕过成员密钥 |
| P0-REG-05 撤销（可选，若使用） | 在可信设备执行 `necto ... revoke <device_id>` 后重启旧设备 | 旧设备被拒绝握手；其余设备换成新 epoch 继续同步；旧设备的离线队列不残留 |

WSS 回退的 Windows 阻断示例（管理员 PowerShell；**测完删除规则**）：

```powershell
New-NetFirewallRule -DisplayName "Necto-P0-Block-QUIC" -Direction Outbound -Protocol UDP -RemotePort 4433 -Action Block
# 重启 necto-desktop 后观察设备页，验收完：
Remove-NetFirewallRule -DisplayName "Necto-P0-Block-QUIC"
```

## 7. 证据与判定

建议建立 `acceptance-evidence-<日期>/`，每项保存：

- `env.md`：三台机器的 OS/版本/架构、NAS IP、端口、包 SHA-256、Git 提交（`manifest.json` 中）。
- `A1/`：计时记录或脚本输出、两端的截图（含唯一字符串）、20 次的汇总。
- `A2/`：原文件/落地文件 SHA-256、`stat`/`Get-Item` 大小、拖放 UI 截图。
- `A3/`：断网时间、恢复时间、重复检查结果、文件哈希。
- `A4/`：敏感跳过计数截图、日志 grep 结果（用占位符、不保存秘密本身）。
- `result.md`：逐项 PASS/FAIL、缺陷列表（含复现步骤和严重级别）。

**判定规则**：A1–A4 与 P0-PAIR/BASE 均 PASS，且没有数据丢失、未授权跨端或重复应用类 P0 缺陷，方可签字为 P0 真机验收通过。失败先记录并保留日志、数据目录（必要时先备份），不要通过删除数据目录“修复”后重测。

## 8. 不阻塞 P0 的已知限制

- 文件列表剪贴板、>256 KiB 富内容 blob、Linux 富剪贴板、移动端与 LAN/relay 直通已实现（真机验收仍待执行）；OS keystore、SQLite 本地加密、CLI IPC 仍未实现；KeyAck 跟踪、`ClipAck`/投递账本、内联 HTML/RTF/PNG 剪贴板已实现，真机验收仍需执行。
- 当前 QUIC 每条连接用一条双向流承载所有帧；BLOB_CHUNK 未拆到独立块流（功能验收不受影响，吞吐优化另测）。
- 无签名/无公证：SmartScreen/Gatekeeper 提示属于预期，不是验收失败。
- NAS 的 CAS 清理是“最后上传/读取后 `file_ttl_hours`”的 TTL 清扫，不是按每份 drop 的引用计数。

## 9. 参考命令与文档

- 自动测试：`go test ./...`、`pnpm test:admin`、`pnpm test:desktop`、`pnpm test:core-ts`、`pnpm typecheck:core-ts`。
- 协议/实现： [protocol.md](./protocol.md)、[transfer.md](./transfer.md)、[desktop.md](./desktop.md)、[storage.md](./storage.md)、[testing.md](./testing.md)。
- 日志位置：NAS 由 `nectod` 日志配置/系统日志决定；桌面日志由 Wails 启动终端输出；不要在日志或证据中记录剪贴板秘密。
