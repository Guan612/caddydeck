#!/usr/bin/env bash
set -euo pipefail

APP_NAME="ddns-proxy-dashboard"
APP_DIR="/opt/${APP_NAME}"
DATA_DIR="/var/lib/${APP_NAME}"
ETC_DIR="/etc/${APP_NAME}"
CADDY_BIN="/usr/local/bin/caddy"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "请使用 root 权限运行卸载脚本: sudo bash uninstall.sh"
  exit 1
fi

echo "==> 停止并移除 systemd 服务..."
systemctl disable --now "${APP_NAME}.service" 2>/dev/null || true
systemctl disable --now caddy-dashboard.service 2>/dev/null || true
rm -f /etc/systemd/system/${APP_NAME}.service
rm -f /etc/systemd/system/caddy-dashboard.service
systemctl daemon-reload

echo "==> 清理程序、CLI 工具与 Caddy 二进制..."
rm -rf "$APP_DIR"
rm -f "$CADDY_BIN" /usr/local/bin/caddydeck

echo ""
echo "卸载完成。"
echo "数据目录 ${DATA_DIR} 与配置目录 ${ETC_DIR} 已保留（含数据库与证书）。"
echo "如需彻底清除，请手动执行:"
echo "  sudo rm -rf ${DATA_DIR} ${ETC_DIR}"
