#!/usr/bin/env bash
# CaddyDeck 命令行管理工具 (类似 1pctl)
# 安装路径: /usr/local/bin/caddydeck
set -euo pipefail

APP_NAME="ddns-proxy-dashboard"
APP_USER="caddydeck"
APP_DIR="/opt/${APP_NAME}"
DATA_DIR="/var/lib/${APP_NAME}"
ETC_DIR="/etc/${APP_NAME}"
ENV_FILE="${ETC_DIR}/dashboard.env"
BIN_PATH="${APP_DIR}/bin/${APP_NAME}"
CADDY_SERVICE="caddy-dashboard.service"
DASHBOARD_SERVICE="${APP_NAME}.service"
GITHUB_REPO="${GITHUB_REPO:-Guan612/caddydeck}"

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

info()  { echo -e "${CYAN}==>${NC} $*"; }
ok()    { echo -e "${GREEN}✓${NC} $*"; }
warn()  { echo -e "${YELLOW}!${NC} $*"; }
error() { echo -e "${RED}✗ 错误:${NC} $*" >&2; }
die()   { error "$*"; exit 1; }

require_root() {
  if [[ "$(id -u)" -ne 0 ]]; then
    die "请使用 root 权限运行: sudo caddydeck $*"
  fi
}

load_env_value() {
  local key="$1"
  local default_val="${2:-}"
  if [[ -f "$ENV_FILE" ]]; then
    local val
    val="$(grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | tail -n 1 | cut -d= -f2- || true)"
    if [[ -n "$val" ]]; then
      printf '%s' "$val"
      return
    fi
  fi
  printf '%s' "$default_val"
}

get_primary_ip() {
  ip -4 addr show scope global 2>/dev/null | awk '/inet /{print $2; exit}' | cut -d/ -f1 || echo "127.0.0.1"
}

# Run the panel binary as the dedicated low-privilege caddydeck user with dashboard.env variables
run_app_cli() {
  [[ -x "$BIN_PATH" ]] || die "未找到 CaddyDeck 主程序: ${BIN_PATH}"

  local env_args=()
  if [[ -f "$ENV_FILE" ]]; then
    while IFS= read -r line || [[ -n "$line" ]]; do
      [[ -z "$line" || "$line" == \#* ]] && continue
      if [[ "$line" =~ ^[A-Za-z_][A-Za-z0-9_]*= ]]; then
        env_args+=("$line")
      fi
    done < "$ENV_FILE"
  fi
  env_args+=("DISABLE_SCHEDULERS=true")

  if id -u "$APP_USER" >/dev/null 2>&1; then
    if command -v runuser >/dev/null 2>&1; then
      runuser -u "$APP_USER" -- env "${env_args[@]}" "$BIN_PATH" "$@"
    else
      local quoted_cmd=""
      local arg
      for arg in env "${env_args[@]}" "$BIN_PATH" "$@"; do
        quoted_cmd+="$(printf '%q ' "$arg")"
      done
      su -s /bin/sh "$APP_USER" -c "$quoted_cmd"
    fi
  else
    env "${env_args[@]}" "$BIN_PATH" "$@"
  fi
}

service_badge() {
  local svc="$1"
  if systemctl is-active --quiet "$svc" 2>/dev/null; then
    echo -e "${GREEN}运行中 (active)${NC}"
  else
    local st
    st="$(systemctl is-active "$svc" 2>/dev/null || echo "inactive")"
    echo -e "${RED}未运行 (${st})${NC}"
  fi
}

cmd_version() {
  if [[ -x "$BIN_PATH" ]]; then
    "$BIN_PATH" version
  else
    echo "CaddyDeck 未安装 (${BIN_PATH} 不存在)"
  fi
  if command -v caddy >/dev/null 2>&1; then
    echo "Caddy: $(caddy version | head -n 1)"
  elif [[ -x /usr/local/bin/caddy ]]; then
    echo "Caddy: $(/usr/local/bin/caddy version | head -n 1)"
  fi
}

cmd_status() {
  local port ip health_text
  port="$(load_env_value PORT 9659)"
  ip="$(get_primary_ip)"

  if command -v curl >/dev/null 2>&1 && curl -fsS --max-time 2 "http://127.0.0.1:${port}/api/health" 2>/dev/null | grep -q '"ok":true'; then
    health_text="${GREEN}健康 (HTTP 200)${NC}"
  elif command -v wget >/dev/null 2>&1 && wget -qO- --timeout=2 "http://127.0.0.1:${port}/api/health" 2>/dev/null | grep -q '"ok":true'; then
    health_text="${GREEN}健康 (HTTP 200)${NC}"
  else
    health_text="${RED}不可达${NC}"
  fi

  echo -e "${BOLD}================ CaddyDeck 运行状态 ================${NC}"
  echo -e "面板服务 (${DASHBOARD_SERVICE}): $(service_badge "$DASHBOARD_SERVICE")"
  echo -e "反代服务 (${CADDY_SERVICE}):      $(service_badge "$CADDY_SERVICE")"
  echo -e "健康检查 (127.0.0.1:${port}):      ${health_text}"
  echo -e "面板地址:                          http://${ip}:${port}"
  echo -e "环境配置:                          ${ENV_FILE}"
  if [[ -x "$BIN_PATH" ]]; then
    echo "----------------------------------------------------"
    run_app_cli status-summary || true
  fi
  echo -e "${BOLD}====================================================${NC}"
}

cmd_user_info() {
  local port ip
  port="$(load_env_value PORT 9659)"
  ip="$(get_primary_ip)"
  echo -e "${BOLD}================ CaddyDeck 账号信息 ================${NC}"
  run_app_cli user-info
  echo "面板访问地址: http://${ip}:${port}"
  echo -e "${BOLD}====================================================${NC}"
}

cmd_reset_password() {
  local mode="${1:-}"
  if [[ "$mode" == "--random" ]]; then
    run_app_cli reset-password --random
    return
  fi

  local pass1 pass2
  echo "提示: 输入新密码（至少 8 位），直接回车将自动生成 16 位随机强密码。"
  read -rsp "请输入新管理员密码: " pass1
  echo ""
  if [[ -z "$pass1" ]]; then
    run_app_cli reset-password --random
    return
  fi
  if [[ "${#pass1}" -lt 8 || "${#pass1}" -gt 128 ]]; then
    die "密码长度必须在 8 到 128 个字符之间"
  fi
  read -rsp "请再次输入以确认: " pass2
  echo ""
  if [[ "$pass1" != "$pass2" ]]; then
    die "两次输入的密码不一致，已取消操作"
  fi

  # Pass password via stdin so it never appears in process argument lists (ps)
  printf '%s\n' "$pass1" | run_app_cli reset-password --stdin
}

cmd_update_username() {
  local new_user="${1:-}"
  if [[ -z "$new_user" ]]; then
    read -rp "请输入新的管理员用户名 (3-40位字母/数字/._-): " new_user
  fi
  [[ -n "$new_user" ]] || die "用户名不能为空"
  printf '%s\n' "$new_user" | run_app_cli reset-username
}

cmd_update_port() {
  local new_port="${1:-}"
  if [[ -z "$new_port" ]]; then
    local cur_port
    cur_port="$(load_env_value PORT 9659)"
    read -rp "请输入新的面板监听端口 (当前 ${cur_port}，范围 1-65535): " new_port
  fi
  if [[ ! "$new_port" =~ ^[0-9]+$ ]] || (( new_port < 1 || new_port > 65535 )); then
    die "端口号无效，请输入 1-65535 之间的整数"
  fi
  [[ -f "$ENV_FILE" ]] || die "未找到环境配置文件: ${ENV_FILE}"

  local tmp_env
  tmp_env="$(mktemp "${ETC_DIR}/.dashboard.env.tmp.XXXXXX")"
  trap 'rm -f "$tmp_env"' RETURN

  awk -v p="$new_port" '
    BEGIN { found_port=0; found_acme=0 }
    /^PORT=/ { print "PORT=" p; found_port=1; next }
    /^ACME_CHALLENGE_UPSTREAM=/ { print "ACME_CHALLENGE_UPSTREAM=127.0.0.1:" p; found_acme=1; next }
    { print }
    END {
      if (!found_port) print "PORT=" p
      if (!found_acme) print "ACME_CHALLENGE_UPSTREAM=127.0.0.1:" p
    }
  ' "$ENV_FILE" > "$tmp_env"

  if id -u "$APP_USER" >/dev/null 2>&1; then
    chown "root:${APP_USER}" "$tmp_env"
    chmod 640 "$tmp_env"
  else
    chmod 600 "$tmp_env"
  fi
  mv -f "$tmp_env" "$ENV_FILE"

  info "端口已修改为 ${new_port}，正在重启面板服务..."
  systemctl restart "$DASHBOARD_SERVICE"
  sleep 1
  local ip
  ip="$(get_primary_ip)"
  ok "面板端口已更新，请访问: http://${ip}:${new_port}"
}

cmd_service() {
  local action="$1"
  local target="${2:-all}"
  case "$target" in
    dashboard)
      info "正在对 ${DASHBOARD_SERVICE} 执行 ${action}..."
      systemctl "$action" "$DASHBOARD_SERVICE"
      ;;
    caddy)
      info "正在对 ${CADDY_SERVICE} 执行 ${action}..."
      systemctl "$action" "$CADDY_SERVICE"
      ;;
    all)
      info "正在对 Caddy 与面板服务执行 ${action}..."
      if [[ "$action" == "stop" ]]; then
        systemctl stop "$DASHBOARD_SERVICE" || true
        systemctl stop "$CADDY_SERVICE" || true
      else
        systemctl "$action" "$CADDY_SERVICE"
        systemctl "$action" "$DASHBOARD_SERVICE"
      fi
      ;;
    *)
      die "未知服务目标: ${target}（可选: all / dashboard / caddy）"
      ;;
  esac
  ok "操作完成"
}

cmd_logs() {
  local target="${1:-dashboard}"
  case "$target" in
    dashboard|panel)
      info "实时查看面板日志 (Ctrl+C 退出)..."
      journalctl -u "$DASHBOARD_SERVICE" -n 80 -f
      ;;
    caddy)
      info "实时查看 Caddy 日志 (Ctrl+C 退出)..."
      journalctl -u "$CADDY_SERVICE" -n 80 -f
      ;;
    *)
      die "未知日志目标: ${target}（可选: dashboard / caddy）"
      ;;
  esac
}

cmd_backup() {
  local out_dir="${1:-/var/backups/caddydeck}"
  mkdir -p "$out_dir"
  chmod 700 "$out_dir"
  local ts archive
  ts="$(date +%Y%m%d-%H%M%S)"
  archive="${out_dir}/caddydeck-backup-${ts}.tar.gz"

  info "正在备份数据目录 (${DATA_DIR}) 与配置 (${ETC_DIR})..."
  tar -czf "$archive" "$DATA_DIR" "$ETC_DIR" 2>/dev/null || tar -czf "$archive" "$DATA_DIR"
  chmod 600 "$archive"
  ok "备份完成: ${archive} (权限 0600)"
}

cmd_upgrade() {
  local install_url="https://raw.githubusercontent.com/${GITHUB_REPO}/main/deploy/install.sh"
  if [[ -n "${GH_PROXY:-}" ]]; then
    install_url="${GH_PROXY%/}/${install_url}"
  fi
  info "正在拉取最新安装脚本执行平滑升级..."
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --proto '=https' --tlsv1.2 "$install_url" | bash
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- --https-only "$install_url" | bash
  else
    die "缺少 curl 或 wget，无法执行在线升级"
  fi
}

cmd_uninstall() {
  warn "即将卸载 CaddyDeck 面板与 Caddy 服务（数据目录 ${DATA_DIR} 与配置 ${ETC_DIR} 将保留）。"
  read -rp "确认卸载？请输入 yes 继续: " confirm
  if [[ "$confirm" != "yes" ]]; then
    info "已取消卸载"
    return
  fi

  info "停止并移除 systemd 服务..."
  systemctl disable --now "$DASHBOARD_SERVICE" 2>/dev/null || true
  systemctl disable --now "$CADDY_SERVICE" 2>/dev/null || true
  rm -f "/etc/systemd/system/${DASHBOARD_SERVICE}" "/etc/systemd/system/${CADDY_SERVICE}"
  systemctl daemon-reload

  info "清理程序与命令行工具..."
  rm -rf "$APP_DIR"
  rm -f /usr/local/bin/caddy /usr/local/bin/caddydeck

  ok "卸载完成。数据目录 ${DATA_DIR} 与配置目录 ${ETC_DIR} 已保留。"
  echo "如需彻底删除数据，请手动执行: rm -rf ${DATA_DIR} ${ETC_DIR}"
}

cmd_help() {
  cat <<'EOF'
CaddyDeck 命令行管理工具 (caddydeck)

用法:
  caddydeck                             打开交互式管理菜单
  caddydeck status                      查看面板与 Caddy 运行状态、端口与业务统计
  caddydeck user-info                   查看管理员用户名、活跃会话数与面板地址
  caddydeck reset-password [--random]   重置管理员密码并吊销历史会话
  caddydeck update password [--random]  同 reset-password
  caddydeck update username [新用户名]  修改管理员用户名
  caddydeck update port [新端口]        修改面板监听端口并重启服务
  caddydeck start [all|dashboard|caddy] 启动服务
  caddydeck stop [all|dashboard|caddy]  停止服务
  caddydeck restart [all|dashboard|caddy] 重启服务
  caddydeck logs [dashboard|caddy]      查看实时日志 (journalctl)
  caddydeck backup [输出目录]           备份数据目录与配置文件 (默认 /var/backups/caddydeck)
  caddydeck upgrade                     一键平滑升级至最新版本
  caddydeck version                     查看当前版本
  caddydeck uninstall                   卸载 CaddyDeck
  caddydeck help                        显示本帮助信息
EOF
}

show_menu() {
  while true; do
    echo ""
    echo -e "${BOLD}${CYAN}================ CaddyDeck 控制台管理菜单 ================${NC}"
    echo "  1. 查看服务状态与访问地址 (status)"
    echo "  2. 查看管理员账号信息     (user-info)"
    echo "  3. 重置管理员密码         (reset-password)"
    echo "  4. 修改管理员用户名       (update username)"
    echo "  5. 修改面板监听端口       (update port)"
    echo "  6. 启动服务               (start)"
    echo "  7. 停止服务               (stop)"
    echo "  8. 重启服务               (restart)"
    echo "  9. 查看面板实时日志       (logs dashboard)"
    echo " 10. 查看 Caddy 实时日志    (logs caddy)"
    echo " 11. 备份数据与配置         (backup)"
    echo " 12. 一键平滑升级           (upgrade)"
    echo " 13. 卸载 CaddyDeck         (uninstall)"
    echo "  0. 退出"
    echo -e "${BOLD}${CYAN}==========================================================${NC}"
    read -rp "请输入操作编号 [0-13]: " choice
    echo ""
    case "$choice" in
      1)  cmd_status || true ;;
      2)  cmd_user_info || true ;;
      3)  cmd_reset_password || true ;;
      4)  cmd_update_username || true ;;
      5)  cmd_update_port || true ;;
      6)  cmd_service start all || true ;;
      7)  cmd_service stop all || true ;;
      8)  cmd_service restart all || true ;;
      9)  cmd_logs dashboard || true ;;
      10) cmd_logs caddy || true ;;
      11) cmd_backup || true ;;
      12) cmd_upgrade || true ;;
      13) cmd_uninstall; break ;;
      0)  exit 0 ;;
      *)  warn "无效选项，请输入 0-13" ;;
    esac
  done
}

main() {
  local subcmd="${1:-}"
  case "$subcmd" in
    help|--help|-h)
      cmd_help
      exit 0
      ;;
    version|--version|-v)
      cmd_version
      exit 0
      ;;
  esac

  require_root "$@"

  if [[ -z "$subcmd" ]]; then
    show_menu
    exit 0
  fi

  shift || true
  case "$subcmd" in
    status)         cmd_status ;;
    user-info)      cmd_user_info ;;
    reset-password) cmd_reset_password "${1:-}" ;;
    update)
      local field="${1:-}"
      shift || true
      case "$field" in
        password) cmd_reset_password "${1:-}" ;;
        username) cmd_update_username "${1:-}" ;;
        port)     cmd_update_port "${1:-}" ;;
        "")       cmd_upgrade ;;
        *)        die "未知 update 目标: ${field}（可选: password / username / port，或留空执行升级）" ;;
      esac
      ;;
    start|stop|restart) cmd_service "$subcmd" "${1:-all}" ;;
    logs)           cmd_logs "${1:-dashboard}" ;;
    backup)         cmd_backup "${1:-}" ;;
    upgrade)        cmd_upgrade ;;
    uninstall)      cmd_uninstall ;;
    *)
      error "未知命令: ${subcmd}"
      echo ""
      cmd_help
      exit 1
      ;;
  esac
}

main "$@"
