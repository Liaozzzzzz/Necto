# 在绿联 UGOS Pro 上部署 Necto NAS（P0 交付包）

本文对应 P0 交付包里的 `necto-nectod-0.1.0-dev-linux-{amd64,arm64}.tar`（Docker 镜像），不是源码构建。它适用于装有 Docker 应用的绿联 UGOS Pro 机型；DH2300 等不支持 Docker 的机型请看文末的裸二进制备选方案。官方说明：Docker 应用在「应用中心」安装，Compose 项目从 **Docker → 项目（Project）→ 创建** 导入；本地镜像可从「镜像 → 本地镜像 → 导入」导入。参考：[UGREEN: Docker / Compose](https://ai.ugreen.com/blogs/knowledge/docker-docker-compose-ugreen-nas)、[镜像管理](https://support.ugnas.com/knowledgecenter/detail/article/zh-CN/290)、[Project 指南](https://support.ugnas.com/knowledgecenter/detail/article/en-US/411)。SSH 可在「控制面板 → 终端」开启（[UGREEN SSH 说明](https://ai.ugreen.com/blogs/how-to/connect-nas-ssh-root-access)）。

> **先注意：不要使用 UGOS Docker 应用里容器的「终端」按钮。** 该功能会固定尝试启动 `/bin/bash`，而本镜像基于 `scratch`，只包含 `/nectod`、`/necto` 与健康检查程序，没有 `bash`/`sh`；因此会报 `failed to create terminal 'necto-nectod' in container /bin/bash ... Invalid terminal command!`。这不是容器或 Necto 的故障，也不代表部署失败。请改用「控制面板 → 终端」开启 SSH，在 NAS 宿主机的 SSH 会话里执行下文所有 `docker exec` 命令；宿主机侧仍使用 `/bin/bash`，容器内直接执行 `/necto`，不需要也不存在 shell。

## 1. 先选对架构

DXP 系列常见 x86_64；ARM 机型选 arm64。无法确定时，SSH 登录 NAS 后执行：

```sh
uname -m
# x86_64  -> 用 necto-nectod-0.1.0-dev-linux-amd64.tar
# aarch64 -> 用 necto-nectod-0.1.0-dev-linux-arm64.tar
```

## 2. 安装 Docker 应用

在 UGOS Pro 桌面打开 **应用中心**，搜索并安装 **Docker**。安装后打开一次 Docker 应用，确认出现「项目 / 容器 / 镜像」页面。

> 交付包里的 `nas/necto-0.1.0-dev-linux-*.tar.gz` 是裸二进制包，**不能**在 Docker 里直接当镜像导入；请用下面新增的 `necto-nectod-...tar` 镜像包。

## 3. 导入 Necto 镜像

1. 在电脑上解压 `necto-p0-acceptance-20261218.zip`，找到 `nas/necto-nectod-0.1.0-dev-linux-<架构>.tar`。
2. UGOS Pro 打开 **Docker → 镜像 → 本地镜像 → 导入 / 添加镜像 → 从本地文件导入**，选择该 tar 文件。
3. 导入完成后应看到镜像名 `necto-nectod`、标签 `0.1.0-dev`。这一步不需要在 NAS 上联网拉镜像。

> 这个镜像基于 `scratch`，只有 `/nectod`、`/necto`、配置和一个健康检查程序，没有 shell/`ls`/`sh`。所以后面在终端里要直接执行 `/necto ...`，不要执行 `docker exec ... sh`。

## 4. 创建 Compose 项目

UGOS Pro 打开 **Docker → 项目 → 创建**，项目名填 `necto`，项目目录可选 `docker/necto`（保证在数据卷上）。把下面内容粘贴进 Compose 编辑框，部署启动：

```yaml
services:
  nectod:
    image: necto-nectod:0.1.0-dev
    container_name: necto-nectod
    restart: unless-stopped
    ports:
      - "8080:8080/tcp"      # admin 页面 + WSS /ws/v1（配对与回退）
      - "4433:4433/udp"      # QUIC（优先传输）
    volumes:
      - necto-data:/var/lib/necto

volumes:
  necto-data:
```

同一份文件也放在交付包 `ugreen/compose.yaml` 和仓库 `deploy/ugreen/compose.yaml`。

部署后：

- 在 UGOS Pro 防火墙/路由器中放行 **TCP 8080** 和 **UDP 4433** 到 NAS 的 LAN 地址（或按实际改端口）。
- 如果 `8080` 已被 NAS 上其他服务占用，把宿主机端口改成例如 `18080:8080/tcp`；后续 `--hub` 也要用 `ws://<NAS_IP>:18080/ws/v1`。不建议随意改容器内端口；若必须改 QUIC 端口，需同时改 `/etc/necto/necto.toml` 里的 `[network] listen_port`、端口映射和配对二维码里的 QUIC 端口。
- 默认使用 Docker **命名卷 `necto-data`**（持久、不会随 `docker compose down` 删除，除非加 `-v`）。若希望数据出现在 UGOS 文件管理器的共享目录里，见 §7 的绑定目录改法。

## 5. 创建管理员账号并做第一台设备 bootstrap

需要在 NAS 上执行两条命令（**只做一次**）：

1. 开启 SSH：UGOS Pro **控制面板 → 终端 → 启用 SSH**；用管理员账号登录（默认端口以控制面板实际显示为准）：

```sh
ssh <UGOS管理员>@<NAS_IP>
```

2. 创建 admin web 管理员（会提示输入两遍口令，至少 10 位；密码不回显）：

```sh
sudo docker exec -it necto-nectod /necto --config /etc/necto/necto.toml admin add admin
```

3. 引导空 hub 的第一台设备（命令会等待新设备加入；另开一个终端或保持该终端）：

```sh
sudo docker exec -it necto-nectod /necto --config /etc/necto/necto.toml pair bootstrap \
  --hub ws://<NAS_IP>:8080/ws/v1 --sas
```

4. 复制打印出的完整 `necto://pair?...` URI，在 Windows 或 macOS 桌面端 **设备 → 粘贴配对码 → 配对并连接**。等待候选设备完成，设备页应显示已配对并在线，`transport` 为 QUIC。
5. 第一台设备加入后，在桌面设备页点 **生成配对码**，让另一台设备扫码/粘贴加入。之后按验收计划测试 A1–A4。

> bootstrap 使用临时成员/临时 knot_key 引导第一台设备，结束时会自动从 NAS 删除；常驻 NAS 不持有 knot_key。若端口不是 8080，务必同步替换 `--hub` 里的 URL。

## 6. 验收前的最小检查

```sh
# 在 NAS 或同局域网电脑上
curl -fsS http://<NAS_IP>:8080/healthz
# 预期: {"ok":true,"version":"0.1.0-dev"}

sudo docker logs --tail 30 necto-nectod
# 预期有 "QUIC listener ready" 和 "admin web listening"
```

Docker 容器本身有 healthcheck（镜像里带 `/usr/local/bin/necto-health`），启动几秒后应为 `healthy`。UGOS Web 管理页面：`http://<NAS_IP>:8080`。

> 镜像内故意设置了 `[network] mdns = false`：Docker bridge 网络里的 mDNS 广告到不了 LAN，打开会让日志显示成功但实际无效。当前用配对码里的 `q`（UDP 4433）和显式 hub 地址即可；桌面端启动时若已有 binding 但仍缺 QUIC 地址，mDNS 发现只在**非容器**部署上可用。

## 7. 数据持久化、备份与升级

默认命名卷 `necto-data`（Compose 会自动加上项目名前缀，例如 `necto_necto-data`）保存 `/var/lib/necto`（`hub.db`、`keys.db`、`master.key`、`chunks/`）。停止或升级容器不删除它。

若想让数据出现在 UGOS 文件管理器里，可在 Docker 创建项目前先建目录（SSH）：

```sh
sudo mkdir -p /volume1/docker/necto/data
sudo chown -R 1000:1000 /volume1/docker/necto/data
```

然后把 Compose 里的 `- necto-data:/var/lib/necto` 改为：

```yaml
    volumes:
      - /volume1/docker/necto/data:/var/lib/necto
```

并删除尾部 `volumes: necto-data:` 段落（或保留也不影响）。`/volume1` 按实际卷名调整。目录必须对容器内的 UID/GID `1000:1000` 可写。

**升级：**先备份卷/数据目录，再导入新的镜像 tar（同名标签会覆盖旧镜像），在 Docker 项目里重新创建容器；数据卷保留。**不要把 `master.key` 和 `keys.db` 公开上传或发给他人。**

## 8. 常见问题

| 现象 | 处理 |
|---|---|
| Docker 应用不可用 | 机型不支持或内存过小；DH2300 不支持 Docker。改用文末裸二进制方案。 |
| 导入镜像失败/版本不识别 | 确认选的是对应架构的 `necto-nectod-*.tar`，不是 `necto-*.tar.gz` 裸机包；镜像标签必须对应 Compose 里的 `necto-nectod:0.1.0-dev`。 |
| 页面打不开 | 检查 Compose 端口、UGOS 防火墙、`curl http://127.0.0.1:8080/healthz`，`docker logs necto-nectod`。 |
| `docker exec` 找不到 sh/ls | 镜像基于 scratch，属正常；直接执行 `/necto --config /etc/necto/necto.toml ...`。 |
| Docker 应用的「终端」报 `failed to create terminal ... /bin/bash ... Invalid terminal command!` | 该按钮固定调用 `/bin/bash`，而本镜像没有 shell。不要用它；改用 SSH 到 NAS 后执行 `sudo docker exec -it necto-nectod /necto ...`。容器本身可正常运行，用 `docker ps` / `/healthz` 验证。 |
| 设置密码后登录提示“账号密码错误” | 先确认登录的是同一个容器（`sudo docker ps`），用 `sudo docker exec necto-nectod /necto --config /etc/necto/necto.toml admin list` 看账户是否存在、是否 `disabled`。`admin add` **不会修改**已存在账户的口令，重置要用 `admin passwd admin`；用户名按创建时原样输入。可再用 `curl -H 'Content-Type: application/json' -d '{"username":"admin","password":"..."}' http://127.0.0.1:8080/api/auth/login` 直接验证：200 说明服务端已接受（清浏览器自动填充/用隐私窗口），401 说明仍是账号或口令不匹配。 |
| 配对成功但设备显示 WSS 回退 | 放行 UDP 4433，检查是否有其他进程占用；配对 URI 里必须带正确的 `q`（bootstrap `--hub` 的主机名/IP 是 LAN 地址时才会生成正确地址）。 |
| 8080 被占用 | 改宿主机端口并在 `pair bootstrap --hub` 中使用同样的端口；容器内配置保持 8080。 |

## 9. 备用：不用 Docker，直接运行 NAS tar

仅建议在没有 Docker 的机型或测试时使用。UGOS Pro 基于 Debian，支持 systemd/SSH，但系统升级是否保留自定义 unit 需自行确认。核心步骤：把 `necto-0.1.0-dev-linux-<架构>.tar.gz` 解压到 `/volume1/docker/necto/bin`，复制 `necto.example.toml` 到 `/volume1/docker/necto/necto.toml`，把 `[storage] root` 改为可写的 `/volume1/docker/necto/data`、`[web] bind` 改为 `0.0.0.0:8080`、`[network] listen_port = 4433`；确保该数据目录对运行用户可写，再加入一个 `systemd` unit 启动：

```ini
[Unit]
Description=Necto NAS daemon
Wants=network-online.target
After=network-online.target
RequiresMountsFor=/volume1/docker/necto

[Service]
Type=simple
User=<有权限运行的管理员用户>
Group=<对应用户组>
WorkingDirectory=/volume1/docker/necto
ExecStart=/volume1/docker/necto/bin/nectod --config /volume1/docker/necto/necto.toml
Restart=on-failure
RestartSec=5
Environment=NECTO_CONFIG=/volume1/docker/necto/necto.toml

[Install]
WantedBy=multi-user.target
```

`sudo systemctl daemon-reload && sudo systemctl enable --now necto`，然后执行 `sudo systemctl status necto`、`curl http://127.0.0.1:8080/healthz`；管理员与 bootstrap 命令与 §5 相同，只是把 `/necto` 换为 `/volume1/docker/necto/bin/necto`、去掉 `docker exec` 前缀。本文推荐的 Docker 路线更不容易被固件升级影响。
