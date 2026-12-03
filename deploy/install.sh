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
APP_USER="caddydeck"
APP_DIR="/opt/${APP_NAME}"
DATA_DIR="/var/lib/${APP_NAME}"
ETC_DIR="/etc/${APP_NAME}"
BIN_PATH="${APP_DIR}/bin/${APP_NAME}"
CADDY_BIN="/usr/local/bin/caddy"
CLI_BIN="/usr/local/bin/caddydeck"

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
command -v sha256sum >/dev/null 2>&1 || die "缺少 sha256sum，无法验证二进制完整性"
command -v sha512sum >/dev/null 2>&1 || die "缺少 sha512sum，无法验证二进制完整性"

if command -v curl >/dev/null 2>&1; then
  DOWNLOADER="curl"
elif command -v wget >/dev/null 2>&1; then
  DOWNLOADER="wget"
else
  die "缺少 curl 或 wget，请先安装其中之一"
fi

if [[ -n "$GH_PROXY" && ! "$GH_PROXY" =~ ^https://[^[:space:]?#]+$ ]]; then
  die "GH_PROXY 必须是合法的 https:// 地址且不包含查询参数或锚点"
fi

download_file() {
  local url="$1"
  local output="$2"
  local mode="${3:-quiet}"
  if [[ "$DOWNLOADER" == "curl" ]]; then
    if [[ "$mode" == "progress" ]]; then
      curl -fL --proto '=https' --tlsv1.2 --retry 3 --connect-timeout 15 -o "$output" "$url"
    else
      curl -fsSL --proto '=https' --tlsv1.2 --retry 3 --connect-timeout 15 -o "$output" "$url"
    fi
  else
    if [[ "$mode" == "progress" ]]; then
      if wget --help 2>&1 | grep -q -- '--show-progress'; then
        wget -q --show-progress --progress=bar:force:noscroll --https-only --tries=3 --timeout=15 -O "$output" "$url"
      else
        wget --https-only --tries=3 --timeout=15 -O "$output" "$url"
      fi
    else
      wget -q --https-only --tries=3 --timeout=15 -O "$output" "$url"
    fi
  fi
}

verify_checksum() {
  local file_path="$1"
  local sums_file="$2"
  local asset_name="$3"
  local expected
  expected="$(awk -v name="$asset_name" '{ f=$2; sub(/^\*/, "", f); sub(/\r$/, "", f); if (f == name) { print $1; exit } }' "$sums_file" | tr 'A-Z' 'a-z')"
  local algo actual
  if [[ "$expected" =~ ^[0-9a-f]{64}$ ]]; then
    algo="SHA256"
    actual="$(sha256sum "$file_path" | awk '{print $1}' | tr 'A-Z' 'a-z')"
  elif [[ "$expected" =~ ^[0-9a-f]{128}$ ]]; then
    algo="SHA512"
    actual="$(sha512sum "$file_path" | awk '{print $1}' | tr 'A-Z' 'a-z')"
  else
    die "校验文件中未找到 ${asset_name} 的有效 SHA256/SHA512 摘要，已中止安装"
  fi
  if [[ "$actual" != "$expected" ]]; then
    die "${asset_name} ${algo} 校验失败 (期望 ${expected}，实际 ${actual})，已中止安装"
  fi
  log "${algo} 完整性校验通过: ${asset_name}"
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

# 创建低权限系统运行用户（面板控制面不以 root 运行）
if ! id -u "$APP_USER" >/dev/null 2>&1; then
  log "创建系统运行用户: ${APP_USER}"
  useradd --system --no-create-home --shell /usr/sbin/nologin "$APP_USER" 2>/dev/null \
    || useradd -r -M -s /sbin/nologin "$APP_USER"
fi

SCRIPT_DIR=""
if [[ -n "${BASH_SOURCE[0]:-}" && -f "${BASH_SOURCE[0]}" ]]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

mkdir -p "${APP_DIR}/bin" "$DATA_DIR/certs" "$DATA_DIR/acme" "$ETC_DIR"
chown -R "${APP_USER}:${APP_USER}" "$APP_DIR" "$DATA_DIR"
chmod 0700 "$DATA_DIR" "$DATA_DIR/certs" "$DATA_DIR/acme"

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
TMP_CLI="$(mktemp "/tmp/.caddydeck-cli.tmp.XXXXXX")"
TMP_SUMS="$(mktemp "/tmp/.${APP_NAME}.sha256.XXXXXX")"
TMP_CADDY_SUMS="$(mktemp "/tmp/.caddy.sha256.XXXXXX")"
trap 'rm -f "$TMP_BIN" "$TMP_CLI" "$TMP_SUMS" "$TMP_CADDY_SUMS" "${CADDY_BIN}.tgz"' EXIT

if [[ -n "$LOCAL_BINARY" && -f "$LOCAL_BINARY" ]]; then
  log "使用本地二进制安装 (${DASHBOARD_ARCH}): ${LOCAL_BINARY}"
  cp "$LOCAL_BINARY" "$TMP_BIN"
else
  ASSET_NAME="${APP_NAME}-${DASHBOARD_ARCH}"
  if [[ -n "${DASHBOARD_DOWNLOAD_URL:-}" ]]; then
    BIN_URL="$DASHBOARD_DOWNLOAD_URL"
    SHA_URL="${DASHBOARD_SHA256_URL:-}"
  else
    if [[ "$VERSION" == "latest" ]]; then
      RAW_URL="https://github.com/${GITHUB_REPO}/releases/latest/download/${ASSET_NAME}"
      SHA_URL="https://github.com/${GITHUB_REPO}/releases/latest/download/SHA256SUMS.txt"
    else
      RAW_URL="https://github.com/${GITHUB_REPO}/releases/download/${VERSION}/${ASSET_NAME}"
      SHA_URL="https://github.com/${GITHUB_REPO}/releases/download/${VERSION}/SHA256SUMS.txt"
    fi
    BIN_URL="$(with_gh_proxy "$RAW_URL")"
  fi

  log "下载面板二进制 (${DASHBOARD_ARCH}): ${BIN_URL}"
  download_file "$BIN_URL" "$TMP_BIN" "progress" || die "下载面板二进制失败，请检查网络或配置 GH_PROXY 加速地址"

  if [[ -n "$SHA_URL" ]]; then
    log "从 GitHub 官方获取 SHA256SUMS.txt 并校验完整性..."
    download_file "$SHA_URL" "$TMP_SUMS" || die "无法从 GitHub 官方获取 SHA256SUMS.txt，为防止镜像投毒已中止安装"
    verify_checksum "$TMP_BIN" "$TMP_SUMS" "$ASSET_NAME"
  fi
fi

chmod 0755 "$TMP_BIN"
chown "${APP_USER}:${APP_USER}" "$TMP_BIN"
# 若为升级安装，先停止旧进程再原子替换二进制（完整保留数据库与证书）
if systemctl is-active --quiet "${APP_NAME}.service" 2>/dev/null; then
  log "检测到旧版本正在运行，执行平滑升级..."
  systemctl stop "${APP_NAME}.service" || true
fi
mv -f "$TMP_BIN" "$BIN_PATH"

# ---------- 1.5 安装 caddydeck 命令行管理工具 ----------
if [[ -n "$SCRIPT_DIR" && -f "${SCRIPT_DIR}/caddydeck.sh" ]]; then
  cp "${SCRIPT_DIR}/caddydeck.sh" "$TMP_CLI"
else
  if [[ "$VERSION" == "latest" ]]; then
    CLI_RELEASE_URL="$(with_gh_proxy "https://github.com/${GITHUB_REPO}/releases/latest/download/caddydeck.sh")"
  else
    CLI_RELEASE_URL="$(with_gh_proxy "https://github.com/${GITHUB_REPO}/releases/download/${VERSION}/caddydeck.sh")"
  fi
  CLI_RAW_URL="$(with_gh_proxy "https://raw.githubusercontent.com/${GITHUB_REPO}/main/deploy/caddydeck.sh")"

  if download_file "$CLI_RELEASE_URL" "$TMP_CLI" 2>/dev/null; then
    if [[ -s "$TMP_SUMS" ]] && grep -q 'caddydeck\.sh' "$TMP_SUMS"; then
      verify_checksum "$TMP_CLI" "$TMP_SUMS" "caddydeck.sh"
    fi
  elif ! download_file "$CLI_RAW_URL" "$TMP_CLI" 2>/dev/null; then
    log "警告: 未能下载 caddydeck CLI 工具，可稍后手动安装 deploy/caddydeck.sh"
    rm -f "$TMP_CLI"
  fi
fi

if [[ -s "$TMP_CLI" ]]; then
  sed -i 's/\r$//' "$TMP_CLI"
  chmod 0755 "$TMP_CLI"
  chown root:root "$TMP_CLI"
  mv -f "$TMP_CLI" "$CLI_BIN"
  log "已安装命令行管理工具: ${CLI_BIN}（直接运行 caddydeck 打开管理菜单）"
fi

# ---------- 2. 安装官方 Caddy 静态二进制 ----------
if [[ -x "$CADDY_BIN" ]] && "$CADDY_BIN" version >/dev/null 2>&1; then
  log "检测到已安装 Caddy: $("$CADDY_BIN" version | head -n 1)"
else
  log "下载官方 Caddy v${CADDY_VERSION} (${CADDY_ARCH}) 静态二进制..."
  TARBALL="${CADDY_BIN}.tgz"
  CADDY_ASSET="caddy_${CADDY_VERSION}_linux_${CADDY_ARCH}.tar.gz"
  CADDY_GH_URL="$(with_gh_proxy "https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/${CADDY_ASSET}")"
  CADDY_SUMS_URL="https://github.com/caddyserver/caddy/releases/download/v${CADDY_VERSION}/caddy_${CADDY_VERSION}_checksums.txt"

  download_file "$CADDY_GH_URL" "$TARBALL" "progress" || die "Caddy 下载失败，请检查服务器网络或设置 GH_PROXY 后重试"
  download_file "$CADDY_SUMS_URL" "$TMP_CADDY_SUMS" || die "无法从官方获取 Caddy 校验文件，已中止安装"
  verify_checksum "$TARBALL" "$TMP_CADDY_SUMS" "$CADDY_ASSET"
  tar -xzf "$TARBALL" -C "$(dirname "$CADDY_BIN")" caddy || die "Caddy 解压失败"
  rm -f "$TARBALL"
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
TRUST_PROXY=false
NODE_OPTIONS=--max-old-space-size=256
EOF
  chown "root:${APP_USER}" "$ETC_DIR/dashboard.env"
  chmod 640 "$ETC_DIR/dashboard.env"
else
  log "保留已有环境配置: ${ETC_DIR}/dashboard.env"
  chown "root:${APP_USER}" "$ETC_DIR/dashboard.env"
  chmod 640 "$ETC_DIR/dashboard.env"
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
User=${APP_USER}
Group=${APP_USER}
WorkingDirectory=${APP_DIR}
EnvironmentFile=${ETC_DIR}/dashboard.env
ExecStart=${BIN_PATH}
Restart=always
RestartSec=3
LimitNOFILE=65535
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=${DATA_DIR} ${APP_DIR}/bin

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
echo "管理命令:    caddydeck (支持菜单/重置密码/查看状态/日志/升级)"
echo "数据目录:    ${DATA_DIR}"
echo "环境配置:    ${ETC_DIR}/dashboard.env"
echo "面板日志:    journalctl -u ${APP_NAME} -f"
echo "Caddy 日志:  journalctl -u caddy-dashboard -f"
echo "=========================================="
