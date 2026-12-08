# CaddyDeck

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](./LICENSE)

集 **DDNS 动态域名解析**、**Caddy 反向代理管理** 与 **ACME 自动证书签发/续签** 于一体的轻量级 Linux 控制面板。

针对公网 VPS 与家庭宽带（动态公网 IPv4 / 公网 IPv6 / 封锁 80 & 443 端口）场景设计：只需配置一次 DNS 服务商凭据，即可同时用于 **DDNS 定时解析** 与 **DNS-01 泛域名证书 (`*.example.com`) 自动续签**，支持单文件二进制零依赖一键安装（无需 Node.js、pnpm 或 Docker）。

---

## 一键安装（推荐 · Linux x86_64 / arm64）

直接复制到 Linux 服务器终端执行（自动下载面板单文件二进制 + 官方 Caddy 2 静态二进制，并注册开机自启 systemd 服务）：

**使用 curl：**

```bash
curl -fsSL https://raw.githubusercontent.com/Guan612/caddydeck/main/deploy/install.sh | sudo bash
```

**极简系统仅有 wget 时：**

```bash
wget -qO- https://raw.githubusercontent.com/Guan612/caddydeck/main/deploy/install.sh | sudo bash
```

**常用可选参数：**

```bash
# 自定义面板端口（默认 9659）
curl -fsSL https://raw.githubusercontent.com/Guan612/caddydeck/main/deploy/install.sh | sudo PORT=9659 bash

# 国内服务器通过 GitHub 镜像加速下载
curl -fsSL https://gh-proxy.com/https://raw.githubusercontent.com/Guan612/caddydeck/main/deploy/install.sh | sudo GH_PROXY=https://gh-proxy.com/ bash

# 安装指定版本
curl -fsSL https://raw.githubusercontent.com/Guan612/caddydeck/main/deploy/install.sh | sudo VERSION=v1.0.0 bash
```

安装完成后，浏览器打开 **`http://<服务器IP>:9659`** 进入首次初始化向导创建管理员账号。

**平滑升级**（重新运行上方安装命令即可，自动保留 `/var/lib/ddns-proxy-dashboard` 中的数据库、证书与配置）。

**一键卸载**（默认保留数据库与证书目录）：

```bash
curl -fsSL https://raw.githubusercontent.com/Guan612/caddydeck/main/deploy/uninstall.sh | sudo bash
```

---

## 命令行工具（`caddydeck`）

安装脚本会自动注册系统命令 `/usr/local/bin/caddydeck`（类似 `1pctl`），直接输入 **`caddydeck`** 即可打开交互式管理菜单，也支持快捷子命令：

```bash
caddydeck                             # 打开交互式管理菜单
caddydeck status                      # 查看面板与 Caddy 服务状态、端口与业务统计
caddydeck user-info                   # 查看管理员用户名、活跃会话数与面板地址
caddydeck reset-password              # 重置管理员密码（回车可自动生成强密码，并吊销旧会话）
caddydeck reset-password --random     # 直接重置为 16 位随机强密码
caddydeck update username <新用户名>   # 修改管理员用户名
caddydeck update port <新端口>         # 修改面板监听端口并自动重启
caddydeck start|stop|restart          # 启停或重启服务
caddydeck logs [dashboard|caddy]      # 查看面板或 Caddy 实时日志
caddydeck backup                      # 备份数据库、证书与配置（0600 权限）
caddydeck upgrade                     # 一键平滑升级到最新版本
caddydeck uninstall                   # 卸载 CaddyDeck
```

> Docker 部署同样支持通过容器执行内置命令，例如：`docker exec -it ddns-proxy-dashboard caddydeck reset-password --random`。

---

## 核心特性

- **统一 DNS 服务商凭据**：原生支持 **Cloudflare**、**阿里云 DNS (AliDNS)**、**腾讯云 / DNSPod**，API 密钥经 AES-256-GCM 加密入库，前端脱敏展示并支持一键连通性测试。
- **DDNS 动态解析**：支持 `A` (IPv4) / `AAAA` (IPv6)，支持公网多源并行探测（各探测源返回不同出口 IP 时判定为代理/多线路出口，拒绝随机采纳其中一个）与本机网卡地址直读（自动过滤 ULA 与 link-local；网卡存在多个地址时优先采用系统默认出口地址所在前缀，自动跳过 IPv6 旧前缀的废弃地址），IP 未变更时自动跳过远端更新，完整记录历史变更日志。
- **ACME 自动证书签发与续签**：
  - 支持 **Let's Encrypt**（正式 / Staging 测试）与 **ZeroSSL**（EAB）。
  - 支持 **DNS-01**（含 `*.domain.com` 泛域名，内置 DNS TXT 传播轮询与自动清理）、**HTTP-01** 以及 **手动 PEM 导入**（自动校验证书与私钥配对关系）。
  - 定时自动检查即将到期证书并原子替换落盘，同时通过 Caddy Admin API 实现零停机 TLS 热加载。
- **Caddy 反向代理与访问安全**：
  - 通过 Caddy Admin API (`127.0.0.1:2019`) 动态编译并热重载路由配置，支持实时预览 Caddy JSON。
  - 支持全局默认端口与单站点自定义监听端口（如 `:8443`），强制 HTTPS `308` 跳转自动携带自定义端口号。
  - 原生下发 **Basic Auth**（bcrypt 哈希）、**IP 黑白名单**（IPv4/IPv6 CIDR）、多上游负载均衡、WebSocket/SSE 流式转发、上游自签 HTTPS 跳过校验与自定义请求/响应头。
- **单管理员安全认证**：基于 **Better Auth** + **Drizzle ORM**，提供首次部署初始化向导；初始化完成后自动锁定公开注册接口，支持密码修改（同步吊销其他设备会话）与完整操作审计日志。
- **轻量与双栈支持**：控制面板默认 IPv4 + IPv6 双栈监听，在 512MB 内存的 Proxmox LXC / 轻量 VPS 上即可流畅运行，前端基于 daisyUI v5 支持 `Night` / `Dim` / `Nord` / `Light` 多主题切换。

---

## 技术栈

- **全栈框架**：TanStack Start (Vite 8 + TanStack Router + TanStack Query + TanStack Form + React 19 + Tailwind CSS v4 + daisyUI v5)
- **后端与运行时**：Hono (`@hono/node-server`)，单进程生产入口 / Node 24 SEA 单文件二进制（默认端口 **`9659`**）
- **数据层与认证**：Drizzle ORM + Node.js 内置 `node:sqlite`（零原生 C++ 编译依赖）+ Better Auth
- **反代引擎**：官方原版 Caddy 2（无需自定义编译 `xcaddy` 插件）

---

## 其他部署方式

### Docker Compose

```bash
git clone https://github.com/Guan612/caddydeck.git
cd caddydeck
docker compose up -d --build
```

> `docker-compose.yml` 默认使用 `network_mode: host`，以直接识别宿主机 IPv6 网卡、支持任意自定义反代端口，并通过 `127.0.0.1:2019` 安全访问 Caddy Admin API。

### 本地构建单文件二进制并离线安装

```bash
# 构建 Linux x86_64 单文件二进制 -> dist/release/ddns-proxy-dashboard-linux-x64
pnpm build:binary

# 或构建 ARM64 二进制 -> dist/release/ddns-proxy-dashboard-linux-arm64
pnpm build:binary:arm64

# 将产物与 deploy/install.sh 拷到目标服务器离线安装
sudo bash deploy/install.sh ./ddns-proxy-dashboard-linux-x64
```

### 发布新版本（GitHub Releases）

项目已内置 [.github/workflows/release.yml](./.github/workflows/release.yml)，推送 `v*` 标签即可自动构建并发布双架构单文件二进制：

```bash
git tag v1.0.0
git push origin v1.0.0
```

---

## 家庭宽带（封 80/443 端口）使用建议

1. 在 **DNS 服务商** 页面添加 Cloudflare / 阿里云 / 腾讯云凭据并测试连通性。
2. 在 **系统设置** 中将「默认 HTTPS 端口」修改为非标端口（如 `8443`），若 80 端口不可用可关闭「启用 HTTP 监听」。
3. 在 **DDNS 动态解析** 中添加 IPv4 或 IPv6（可选择本机网卡接口）规则。
4. 在 **SSL 证书** 中选择 **DNS-01** 验证方式，一次申请 `example.com` + `*.example.com` 泛域名证书（无需开放 80 端口）。
5. 在 **反向代理** 中新建站点（域名填 `nas.example.com`），证书留空即可自动匹配泛域名证书，并可按需开启 Basic Auth 与 IP 白名单。

---

## 本地开发与测试

```bash
# 安装依赖
pnpm install

# 启动开发服务器（端口 9659，已自动挂载 Hono /api/* 委托路由）
pnpm dev

# 类型检查
pnpm typecheck

# 修改 src/server/db/schema.ts 后自动生成 Drizzle 迁移并内联打包
pnpm db:generate

# 运行单元测试与端到端集成测试
pnpm test

# 生产构建并启动（端口 9659）
pnpm build
pnpm start
```

---

## 环境变量说明

详见 [`.env.example`](./.env.example)：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | 控制面板监听地址（`0.0.0.0` 时自动优先启用 IPv4/IPv6 双栈） |
| `PORT` | `9659` | 控制面板监听端口 |
| `DATA_DIR` | `./data` | SQLite 数据库、加密密钥与证书存储目录 |
| `CADDY_ADMIN_URL` | `http://127.0.0.1:2019` | Caddy Admin API 地址 |
| `CADDY_CERTS_DIR` | 同 `DATA_DIR/certs` | 当 Caddy 运行在独立容器且证书挂载路径不同时指定 |
| `ACME_CHALLENGE_UPSTREAM` | `127.0.0.1:9659` | Caddy 转发 `/.well-known/acme-challenge/*` 的目标地址 |
| `APP_SECRET` | 自动生成 | 32 位以上主密钥，经 HKDF 派生用于加密凭据与签名会话 |
| `COOKIE_SECURE` | `false` | 控制面板本身经 HTTPS 访问时设为 `true` |
| `TRUST_PROXY` | `false` | 仅当面板位于可信反向代理后且代理覆写 `X-Forwarded-*` 头时设为 `true` |
| `ALLOW_REMOTE_CADDY_ADMIN` | `false` | 允许连接非回环地址的 Caddy Admin API（始终禁止 `0.0.0.0` / `::`） |
| `SETUP_TOKEN` | 留空 | 可选：首次部署初始化 `/api/auth/setup` 时要求校验的一次性令牌 |
| `TRUSTED_ORIGINS` | 留空 | 可选：额外允许的 Origin 列表（逗号分隔，如 `https://panel.example.com`） |
| `DDNS_IP_ENDPOINTS_V4` | 内置 3 个 | 可选：自定义 IPv4 公网探测源（逗号分隔）。路由器透明代理导致探测到代理节点 IP 时，指向一个走直连的地址回显服务 |
| `DDNS_IP_ENDPOINTS_V6` | 内置 3 个 | 可选：自定义 IPv6 公网探测源，同上 |

---

## 开源协议

本项目基于 [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE) 开源。
