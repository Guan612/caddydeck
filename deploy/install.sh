#!/usr/bin/env bash
# DDNS Proxy Dashboard — Linux 零依赖一键安装 / 升级脚本
# 适用: Debian / Ubuntu / CentOS / Rocky / openEuler 等主流发行版 (x86_64 / arm64)
# 仅需系统自带 curl 或 wget + tar + systemd；无需预装 Node.js / pnpm / Docker / Caddy。
#
# 一键安装示例:
#   curl -fsSL https://raw.githubusercontent.com/Guan612/caddydeck/main/deploy/install.sh | sudo bash
#   wget -qO-  https://raw.githubusercontent.com/Guan612/caddydeck/main/deploy/install.sh | sudo bash
#
# 常用环境变量:
#   GITHUB_REPO   GitHub 仓库 (默认: Guan612/caddydeck)
#   VERSION       指定发布版本，如 v1.0.0 (默认: latest)
#   PORT          面板监听端口 (默认: 9659)
#   GH_PROXY      GitHub 下载加速前缀，如 https://gh-proxy.com/ (默认留空)
#   CADDY_VERSION 指定 Caddy 版本 (默认: 2.10.2)
set -euo pipefail

APP_NAME="ddns-proxy-dashboard"
APP_DIR="/opt/${APP_NAME}"
DATA_DIR="/var/lib/${APP_NAME}"
ETC_DIR="/etc/${APP_NAME}"
BIN_PATH="${APP_DIR}/bin/${APP_NAME}"
CADDY_BIN="/usr/local/bin/caddy"

GITHUB_REPO="${GITHUB_REPO:-Guan612/caddydeck}"
VERSION="${VERSION:-latest}"
GH_PROXY="${GH_PROXY:-}"
CADDY_VERSION="${CADDY_VERSION:-2.10.2}"
DASHBOARD_PORT="${PORT:-9659}"

log() { echo "==> $*"; }
die() { echo "错误: $*" >&2; exit 1; }

if [[ "$(id -u)" -ne 0 ]]; then
  die "请使用 root 权限运行: curl -fsSL <脚本地址> | sudo bash"
fi

command -v tar >/dev/null 2>&1 || die "缺少 tar，请先安装 tar"
command -v systemctl >/dev/null 2>&1 || die "缺少 systemd，不支持当前系统"

if command -v curl >/dev/null 2>&1; then
  DOWNLOADER="curl"
elif command -v wget >/dev/null 2>&1; then
  DOWNLOADER="wget"
else
  die "缺少 curl 或 wget，请先安装其中之一"
fi

download_file() {
  local url="$1"
  local output="$2"
  if [[ "$DOWNLOADER" == "curl" ]]; then
    curl -fL --retry 3 --connect-timeout 15 -o "$output" "$url"
  else
    wget -q --tries=3 --timeout=15 -O "$output" "$url"
  fi
}

with_gh_proxy() {
  local url="$1"
  if [[ -n "$GH_PROXY" ]]; then
    printf '%s%s' "${GH_PROXY%/}/" "$url"
  else
    printf '%s' "$url"
  fi
}

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64)   DASHBOARD_ARCH="linux-x64";   CADDY_ARCH="amd64" ;;
  aarch64|arm64)  DASHBOARD_ARCH="linux-arm64"; CADDY_ARCH="arm64" ;;
  *) die "不支持的 CPU 架构: $ARCH（仅支持 x86_64 / arm64）" ;;
esac

SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

mkdir -p "${APP_DIR}/bin" "$DATA_DIR/certs" "$DATA_DIR/acme" "$ETC_DIR"

# ---------- 1. 安装 / 升级面板单文件二进制 ----------
LOCAL_BINARY="${1:-}"
if [[ -z "$LOCAL_BINARY" && -n "$SCRIPT_DIR" ]]; then
  for candidate in \
    "${SCRIPT_DIR}/${APP_NAME}-${DASHBOARD_ARCH}" \
    "${SCRIPT_DIR}/../dist/release/${APP_NAME}-${DASHBOARD_ARCH}" \
    "${SCRIPT_DIR}/dist/release/${APP_NAME}-${DASHBOARD_ARCH}"; do
    [[ -f "$candidate" ]] && LOCAL_BINARY="$candidate" && break
  done
fi

TMP_BIN="$(mktemp "${APP_DIR}/bin/.${APP_NAME}.tmp.XXXXXX")"
trap 'rm -f "$TMP_BIN" "${CADDY_BIN}.tgz"' EXIT

if [[ -n "$LOCAL_BINARY" && -f "$LOCAL_BINARY" ]]; then
  log "使用本地二进制安装 (${DASHBOARD_ARCH}): ${LOCAL_BINARY}"
  cp "$LOCAL_BINARY" "$TMP_BIN"
else
  if [[ -n "${DASHBOARD_DOWNLOAD_URL:-}" ]]; then
    BIN_URL="$DASHBOARD_DOWNLOAD_URL"
  else
    if [[ "$VERSION" == "latest" ]]; then
      RAW_URL="https://github.com/${GITHUB_REPO}/releases/latest/download/${APP_NAME}-${DASHBOARD_ARCH}"
    else
      RAW_URL="https://github.com/${GITHUB_REPO}/releases/download/${VERSION}/${APP_NAME}-${DASHBOARD_ARCH}"
    fi
    BIN_URL="$(with_gh_proxy "$RAW_URL")"
  fi

  log "下载面板二进制 (${DASHBOARD_ARCH}): ${BIN_URL}"
  download_file "$BIN_URL" "$TMP_BIN" || die "下载面板二进制失败，请检查网络或配置 GH_PROXY 加速地址"
fi

chmod 0755 "$TMP_BIN"
# 若为升级安装，先停止旧进程再原子替换二进制（完整保留数据库与证书）
if systemctl is-active --quiet "${APP_NAME}.service" 2>/dev/null; then
  log "检测到旧版本正在运行，执行平滑升级..."
  systemctl stop "${APP_NAME}.service" || true
fi
mv -f "$TMP_BIN" "$BIN_PATH"

# ---------- 2. 安装官方 Caddy 静态二进制 ----------
if [[ -x "$CADDY_BIN" ]] && "$CADDY_BIN" version >/dev/null 2>&1; then
  log "检测到已安装 Caddy: $("$CADDY_BIN" version | head -n 1)"
else
  log "下载官方 Caddy v${CADDY_VERSION} (${CADDY_ARCH}) 静态二进制..."
  TARBALL="${CADDY_BIN}.tgz"
  CADDY_OK="no"

  CADDY_GH_URL="$(with_gh_proxy "https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_linux_${CADDY_ARCH}.tar.gz")"
  if download_file "$CADDY_GH_URL" "$TARBALL" 2>/dev/null; then
    if tar -xzf "$TARBALL" -C "$(dirname "$CADDY_BIN")" caddy 2>/dev/null; then
      CADDY_OK="yes"
    fi
  fi

  if [[ "$CADDY_OK" != "yes" ]]; then
    log "GitHub 下载失败，回退 caddyserver.com 官方直链..."
    if download_file \
      "https://caddyserver.com/api/download?os=linux&arch=${CADDY_ARCH}&p=github.com%2Fcaddyserver%2Fcaddy%2Fv2@v${CADDY_VERSION}" \
      "$CADDY_BIN" 2>/dev/null; then
      CADDY_OK="yes"
    fi
  fi

  rm -f "$TARBALL"
  [[ "$CADDY_OK" == "yes" ]] || die "Caddy 下载失败，请检查服务器网络或设置 GH_PROXY 后重试"
  chmod 0755 "$CADDY_BIN"
  log "Caddy 安装完成: $("$CADDY_BIN" version | head -n 1)"
fi

# ---------- 3. 写入 Caddy 初始配置 ----------
if [[ ! -f "$ETC_DIR/caddy-init.json" ]]; then
  cat > "$ETC_DIR/caddy-init.json" <<'EOF'
{
  "admin": {
    "listen": "127.0.0.1:2019"
  },
  "apps": {
    "http": {
      "servers": {}
    }
  }
}
EOF
fi

# ---------- 4. 写入面板环境配置 ----------
if [[ ! -f "$ETC_DIR/dashboard.env" ]]; then
  cat > "$ETC_DIR/dashboard.env" <<EOF
HOST=0.0.0.0
PORT=${DASHBOARD_PORT}
DATA_DIR=${DATA_DIR}
CADDY_ADMIN_URL=http://127.0.0.1:2019
ACME_CHALLENGE_UPSTREAM=127.0.0.1:${DASHBOARD_PORT}
COOKIE_SECURE=false
NODE_OPTIONS=--max-old-space-size=256
EOF
  chmod 600 "$ETC_DIR/dashboard.env"
else
  log "保留已有环境配置: ${ETC_DIR}/dashboard.env"
  ACTUAL_PORT="$(grep -E '^PORT=' "$ETC_DIR/dashboard.env" | tail -n 1 | cut -d= -f2 || true)"
  [[ -n "$ACTUAL_PORT" ]] && DASHBOARD_PORT="$ACTUAL_PORT"
fi

# ---------- 5. 安装 systemd 服务 ----------
log "注册并启动 systemd 服务..."
cat > /etc/systemd/system/caddy-dashboard.service <<EOF
[Unit]
Description=Caddy Reverse Proxy (Managed by DDNS Proxy Dashboard)
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${CADDY_BIN} run --config ${ETC_DIR}/caddy-init.json --resume
ExecReload=${CADDY_BIN} reload --config ${ETC_DIR}/caddy-init.json --force
TimeoutStopSec=5s
LimitNOFILE=1048576
AmbientCapabilities=CAP_NET_BIND_SERVICE
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

cat > /etc/systemd/system/${APP_NAME}.service <<EOF
[Unit]
Description=DDNS Proxy Dashboard Control Plane
After=network-online.target caddy-dashboard.service
Wants=network-online.target caddy-dashboard.service

[Service]
Type=simple
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ETC_DIR}/dashboard.env
ExecStart=${BIN_PATH}
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

# 避免与系统默认 caddy.service 端口冲突
if systemctl list-unit-files caddy.service >/dev/null 2>&1 && systemctl is-active --quiet caddy.service 2>/dev/null; then
  log "检测到系统默认 caddy.service 正在运行，已停止并禁用以避免端口冲突..."
  systemctl stop caddy.service || true
  systemctl disable caddy.service || true
fi

systemctl daemon-reload
systemctl enable --now caddy-dashboard.service
systemctl enable --now "${APP_NAME}.service"

# ---------- 6. 健康检查 ----------
log "等待服务就绪..."
HEALTH_OK="no"
for _ in $(seq 1 20); do
  sleep 1
  if [[ "$DOWNLOADER" == "curl" ]]; then
    if curl -fsS "http://127.0.0.1:${DASHBOARD_PORT}/api/health" 2>/dev/null | grep -q '"ok":true'; then
      HEALTH_OK="yes"
      break
    fi
  else
    if wget -qO- "http://127.0.0.1:${DASHBOARD_PORT}/api/health" 2>/dev/null | grep -q '"ok":true'; then
      HEALTH_OK="yes"
      break
    fi
  fi
done

PRIMARY_IP="$(ip -4 addr show scope global 2>/dev/null | awk '/inet /{print $2; exit}' | cut -d/ -f1 || echo 127.0.0.1)"

echo ""
echo "=========================================="
if [[ "$HEALTH_OK" == "yes" ]]; then
  echo "✓ DDNS Proxy Dashboard 安装成功并已启动！"
else
  echo "⚠ 服务已注册但健康检查超时，请查看日志排查:"
  echo "  journalctl -u ${APP_NAME} -n 50 --no-pager"
fi
echo ""
echo "面板地址:    http://${PRIMARY_IP}:${DASHBOARD_PORT}"
echo "数据目录:    ${DATA_DIR}"
echo "环境配置:    ${ETC_DIR}/dashboard.env"
echo "面板日志:    journalctl -u ${APP_NAME} -f"
echo "Caddy 日志:  journalctl -u caddy-dashboard -f"
echo "=========================================="
