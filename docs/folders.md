# 文件夹同步与备份

> 适用版本：`0.1.0-dev.1`。范围仅包含当前 Go 的文件夹同步实现；参与的客户端为桌面端与 `necto folder` CLI，`nectod`、Android、管理台均不运行该接收器。

## 1. 配置与参与范围

每个 `[[folders]]` 条目：

```toml
[[folders]]
name = "Notes"          # 同一同步域的标识；FolderID 由名称派生
path = "/home/me/Notes"
mode = "sync"           # sync | backup
# role = "source"       # backup 必填：source | target
# peers = ["<32位hex device_id>", ...]  # 可选，限定参与设备
```

- `mode="sync"`：双向同步，`role` 必须为空或 `sync`。
- `mode="backup"`：单向版本化复制，必须指定 `role="source"` 或 `role="target"`；目标目录不会被反向传播。
- 默认在**共享组**内工作，不经过 local-pair 组，也不通过局域网本地组。默认只选择 active 且声明 `CapSync` 的成员；若显式配置了 `peers`，当前实现不再检查 capability。Android 不声明 `CapSync`，管理台与 `nectod` 不参与；被显式列入 `peers` 的 Android 可能把文件夹 FileOffer 当普通文件接收，这是当前边界。
- `backup` 的 source 只负责发送，target 只负责接收。target 忽略 FolderDelete；source 本地删除只进本地回收站，不会作为单向删除传播到 target。

## 2. 扫描与调度

- 扫描以 BLAKE3 对文件做全量内容哈希，和本地 `folder_files` 中保存的路径状态/向量比较；不是只看 mtime/size。每轮扫描会跳过符号链接和不符合安全规范的路径名。
- 默认间隔 `FolderInterval = 5s`；周期性文件夹同步只在共享组已连接且已收到 DevList 之后运行。桌面 UI 的 `SyncFoldersNow` 只触发一次本地扫描/排队，不等待；`necto folder --once` 会等待活动传输归零后退出。
- `necto folder` 需要已配对设备、打开配置中的文件夹，并建立共享组连接；`nectod` 不承担该接收器角色。
- 同步同时受一般 group、item、CAS 与加密规则约束；文件夹块使用位置无关的 `SealContent`，同组、同 epoch 内可按内容去重。

## 3. 因果与冲突

- 每个路径维护独立的向量时钟。本地变更通过 `Next(self)` 递增，远端变更按向量比较判断 clean / 冲突 / 过期。
- 因本地未跟踪、内容不同或尚未完成本地编辑发送而无法安全覆盖时，按冲突处理，不静默覆盖。冲突文件命名为：
  `name (conflicted copy from <device> <YYYY-MM-DD>).ext`
  （UTC 日期；同一日期多个冲突追加 ` 2` 等序号，设备名经过过滤/截断）。
- 下载过程中若用户又修改了目标文件，会重新按冲突处理，避免覆盖用户刚做的修改。

## 4. 传输与删除

- 文件内容通过 FileOffer/分块传输；清单携带文件夹模式与相对路径，普通文件投递的加密 AAD 与文件夹同步的内容寻址路径不同。文件夹版本的本地库状态写入 `folder_files` 与 `file_versions`。
- 覆盖/发送/接收前先归档旧版本；归档版本存放在本地 `versions/<uuid前2位>/<uuid>.bin` 并记录在 `file_versions`。恢复版本会复制回原路径，再由扫描传播；彻底删除只删除本地版本记录与归档文件。
- **同步删除**：发送 `FolderDelete` 信封。接收端若本地有更新，不直接删除，而是把本地内容回传；否则归档旧版本后删除目标文件。
- **备份**：source 只单向发送/更新；target 忽略删除墓碑，保持只接收；target 目录受保护，不反向传播。备份目标不会因为另一端删除而删除本机文件。
- `retention.trash_days` 默认 7 天，`retention.version_days` 默认 30 天；扫描时清理过期的回收站/版本记录，并只清理版本目录中的实体文件。当前配置禁止负数；这两个字段传 `0` 时服务层会回退为默认 7 天 / 30 天，不能用 `0` 关闭清理。

## 5. 路径安全

`manifest.ValidateRelPath` 逐段拒绝：

- 空段、`.`、`..`；
- `/`、`\`、NUL；
- 尾部空格/点；
- Windows 保留名、冒号；
- `.necto`、`.necto-*`、`.necto-part` 等内部控制路径。

接收先写入 `.necto/incoming` 临时目录，再 move 到安全的目标路径。文件内容经块校验、长度与 BLAKE3 校验，不能只信远端文件名。符号链接不会被扫描为普通文件。

## 6. 界面与 CLI

- 桌面端「文件夹同步」页提供状态、手动扫描、版本历史与回收站、恢复/彻底删除。该页与内容页分离。
- CLI：`necto folder [--once] [--timeout]`。`--once` 扫描一次并等待传输结束；不传则常驻运行。
- 版本库保存在执行同步的设备本地，不在服务器；`nectod` 和管理台不能浏览这些版本。

## 7. 当前边界

- 仅 Go 桌面端/CLI 参与；Android、管理台、`nectod` 均无文件夹同步接收器。
- 只使用共享组；本地配对组不会同步文件夹。没有服务器的环境不能进行文件夹同步（但本地组的剪贴板/文件投递仍可用）。
- 路由依赖共享组连接和 DevList；没有服务器在线时不会扫描/传输。
- `peers` 的显式列表会绕过 `CapSync` 检查；移动端 core-ts 不解析文件夹模式，可能在显式列入时误当普通文件接收。不要把 `peers` 当作跨端文件夹同步开关。
- 备份目标忽略删除、源删除不传播，这是单向备份语义，不是双向镜像；需要删除同步时使用 `sync`。

## 8. 实现索引

- 配置：`core/config/config.go`（`FolderConfig`）、`core/service/folderconfig.go`
- 扫描/向量/冲突：`core/foldersync/`
- 服务与传输：`core/service/folders.go`、`core/service/folder*.go`
- 本地状态/版本：`core/localstore/foldersync.go`、`core/localstore/migrations/v0001_init.sql`
- 桌面 UI：`apps/desktop/frontend/src/pages/folders/`、`apps/desktop/folders.go`
- CLI：`cmd/necto/folder.go`
