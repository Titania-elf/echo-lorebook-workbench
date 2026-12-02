#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_JS="$SCRIPT_DIR/server.mjs"
CONFIG_FILE="$SCRIPT_DIR/.worlds-dir"
SECRET_FILE="$SCRIPT_DIR/.mcp-secret"
TUNNEL_CONFIG_FILE="$SCRIPT_DIR/.mcp-tunnel.env"
PORT="${PORT:-3789}"
RESET_CONFIG=0
RECONFIG_TUNNEL=0
CLI_WORLDS=""

while [[ $# -gt 0 ]]; do
    case "$1" in
        --worlds)
            CLI_WORLDS="${2:-}"
            shift 2
            ;;
        --port)
            PORT="${2:-3789}"
            shift 2
            ;;
        --reset)
            RESET_CONFIG=1
            RECONFIG_TUNNEL=1
            shift
            ;;
        --tunnel|--config)
            RECONFIG_TUNNEL=1
            shift
            ;;
        *)
            shift
            ;;
    esac
done

echo ""
echo "============================================"
echo "   回声书台 · 世界书 MCP 一键启动 (Termux)"
echo "============================================"
echo ""

# 1. 自动检查并安装依赖（Node.js / cloudflared）
ensure_pkg() {
    local cmd="$1"
    local pkg_name="$2"
    if command -v "$cmd" >/dev/null 2>&1; then
        return 0
    fi
    if command -v pkg >/dev/null 2>&1; then
        echo "[1/4] 正在自动安装 $pkg_name …"
        pkg install -y "$pkg_name"
    else
        echo "错误：未找到命令 '$cmd'，请先手动安装 $pkg_name 后重试。"
        exit 1
    fi
}

ensure_pkg node nodejs

# 读取或引导配置三档隧道模式（保存在 .mcp-tunnel.env）
TUNNEL_MODE=""
NGROK_AUTHTOKEN=""
NGROK_DOMAIN=""
CF_TUNNEL_TOKEN=""
CF_PUBLIC_URL=""

if [[ "$RECONFIG_TUNNEL" -eq 0 && -f "$TUNNEL_CONFIG_FILE" ]]; then
    # shellcheck disable=SC1090
    source "$TUNNEL_CONFIG_FILE"
fi

if [[ -z "$TUNNEL_MODE" ]]; then
    echo "请选择公网隧道模式（只需选一次，以后可用 echo-mcp --config 修改）："
    echo "  1. Cloudflare 临时隧道（免注册即用，但重启会换网址）"
    echo "  2. ngrok 免费静态域名（推荐无域名用户：免费送 1 个永久不变网址）"
    echo "  3. Cloudflare 固定隧道（自有域名用户：永久不变网址 + 无限流量）"
    while true; do
        read -r -p "请输入编号 [1-3]（默认 1）：" t_choice
        t_choice="${t_choice:-1}"
        case "$t_choice" in
            1)
                TUNNEL_MODE="cf-quick"
                break
                ;;
            2)
                TUNNEL_MODE="ngrok"
                echo "  提示：登录 dashboard.ngrok.com 免费获取 Authtoken 和 1 个静态域名（如 xxx.ngrok-free.app）"
                read -r -p "  请粘贴 NGROK_AUTHTOKEN：" NGROK_AUTHTOKEN
                NGROK_AUTHTOKEN="$(printf '%s' "$NGROK_AUTHTOKEN" | tr -d '[:space:]')"
                read -r -p "  请粘贴你的静态域名（不含 https://）：" NGROK_DOMAIN
                NGROK_DOMAIN="$(printf '%s' "$NGROK_DOMAIN" | tr -d '[:space:]')"
                NGROK_DOMAIN="${NGROK_DOMAIN#https://}"; NGROK_DOMAIN="${NGROK_DOMAIN#http://}"; NGROK_DOMAIN="${NGROK_DOMAIN%/}"
                break
                ;;
            3)
                TUNNEL_MODE="cf-named"
                echo "  提示：在 Cloudflare Zero Trust -> Tunnels 创建固定隧道并指向 http://127.0.0.1:$PORT"
                read -r -p "  请粘贴 Cloudflare Tunnel Token：" CF_TUNNEL_TOKEN
                CF_TUNNEL_TOKEN="$(printf '%s' "$CF_TUNNEL_TOKEN" | tr -d '[:space:]')"
                read -r -p "  请粘贴绑定的固定域名（如 https://mcp.example.com）：" CF_PUBLIC_URL
                CF_PUBLIC_URL="$(printf '%s' "$CF_PUBLIC_URL" | tr -d '[:space:]')"
                CF_PUBLIC_URL="${CF_PUBLIC_URL%/}"
                [[ "$CF_PUBLIC_URL" != http* ]] && CF_PUBLIC_URL="https://$CF_PUBLIC_URL"
                break
                ;;
            *)
                echo "输入无效，请输入 1、2 或 3。"
                ;;
        esac
    done
    cat > "$TUNNEL_CONFIG_FILE" <<EOF
TUNNEL_MODE='$TUNNEL_MODE'
NGROK_AUTHTOKEN='$NGROK_AUTHTOKEN'
NGROK_DOMAIN='$NGROK_DOMAIN'
CF_TUNNEL_TOKEN='$CF_TUNNEL_TOKEN'
CF_PUBLIC_URL='$CF_PUBLIC_URL'
EOF
    chmod 600 "$TUNNEL_CONFIG_FILE" 2>/dev/null || true
fi

if [[ "$TUNNEL_MODE" == "ngrok" ]]; then
    if ! command -v ngrok >/dev/null 2>&1; then
        echo "错误：未检测到 ngrok 命令。请先安装 ngrok（或运行 echo-mcp --config 切换回 Cloudflare 隧道）。"
        exit 1
    fi
    # Android Termux 没有 /etc/resolv.conf，Linux 版 ngrok 校验证书 CRL 会连 [::1]:53 失败，需要 proot 挂载 resolv.conf
    if [[ ! -f /etc/resolv.conf && -f "${PREFIX:-}/etc/resolv.conf" ]]; then
        ensure_pkg proot proot
    fi
    if [[ -n "$NGROK_AUTHTOKEN" ]]; then
        ngrok config add-authtoken "$NGROK_AUTHTOKEN" >/dev/null 2>&1 || true
    fi
    # 修复 Android Termux 下 Go 二进制找不到 /etc/resolv.conf 导致连 [::1]:53 失败的问题（兼容 v2/v3 ngrok.yml）
    NGROK_CFG="$HOME/.config/ngrok/ngrok.yml"
    if [[ -f "$NGROK_CFG" ]]; then
        node -e '
            const fs = require("fs");
            const p = process.argv[1];
            let s = fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n");
            s = s.replace(/\n?[ \t]*dns_resolver_ips:\n(?:[ \t]+-[^\n]*\n?)*/g, "\n");
            if (/^agent:\s*$/m.test(s)) {
                s = s.replace(/^agent:\s*$/m, "agent:\n    dns_resolver_ips:\n        - 1.1.1.1\n        - 8.8.8.8");
            } else {
                s = s.trimEnd() + "\ndns_resolver_ips:\n  - 1.1.1.1\n  - 8.8.8.8\n";
            }
            fs.writeFileSync(p, s.trimEnd() + "\n", "utf8");
        ' "$NGROK_CFG" 2>/dev/null || true
    fi
else
    ensure_pkg cloudflared cloudflared
fi

# 2. 自动注册快捷命令 echo-mcp（下次直接输 echo-mcp 即可启动）
SHORTCUT_INSTALLED=0
if [[ -n "${PREFIX:-}" && -d "$PREFIX/bin" && -w "$PREFIX/bin" ]]; then
    WRAPPER="$PREFIX/bin/echo-mcp"
    cat > "$WRAPPER" <<EOF
#!/usr/bin/env bash
exec bash "$SCRIPT_DIR/start-termux.sh" "\$@"
EOF
    chmod +x "$WRAPPER"
    SHORTCUT_INSTALLED=1
fi

# 3. 自动查找酒馆 worlds 世界书目录
WORLDS_DIR=""
if [[ -n "$CLI_WORLDS" ]]; then
    WORLDS_DIR="$CLI_WORLDS"
elif [[ -n "${WORLDS_DIR:-}" ]]; then
    :
elif [[ "$RESET_CONFIG" -eq 0 && -f "$CONFIG_FILE" ]]; then
    SAVED_DIR="$(tr -d '\r\n' < "$CONFIG_FILE")"
    if [[ -n "$SAVED_DIR" && -d "$SAVED_DIR" ]]; then
        WORLDS_DIR="$SAVED_DIR"
    fi
fi

if [[ -z "$WORLDS_DIR" ]]; then
    echo "[2/4] 正在自动查找手机上的酒馆世界书目录…"
    CANDIDATES=()
    add_candidate() {
        local dir="$1"
        [[ -d "$dir" ]] || return 0
        local real
        real="$(cd "$dir" 2>/dev/null && pwd)" || return 0
        for existing in "${CANDIDATES[@]:-}"; do
            [[ "$existing" == "$real" ]] && return 0
        done
        CANDIDATES+=("$real")
    }

    # 优先从当前插件位置向上推算酒馆根目录
    ST_CANDIDATE="$(cd "$SCRIPT_DIR/../../../../../.." 2>/dev/null && pwd || true)"
    if [[ -n "$ST_CANDIDATE" && -d "$ST_CANDIDATE/data" ]]; then
        add_candidate "$ST_CANDIDATE/data/default-user/worlds"
        for d in "$ST_CANDIDATE"/data/*/worlds; do
            add_candidate "$d"
        done
    fi

    # 常见 Termux 酒馆目录
    for base in "$HOME/SillyTavern" "$HOME/sillytavern" "$HOME/st" "$HOME/storage/shared/SillyTavern" "/sdcard/SillyTavern"; do
        add_candidate "$base/data/default-user/worlds"
        for d in "$base"/data/*/worlds; do
            add_candidate "$d"
        done
    done

    # 兜底：在 $HOME 下有限深度搜索 data/*/worlds
    if [[ ${#CANDIDATES[@]} -eq 0 ]]; then
        while IFS= read -r found; do
            [[ -n "$found" ]] && add_candidate "$found"
        done < <(find "$HOME" -maxdepth 8 -type d -path "*/data/*/worlds" 2>/dev/null | head -n 10)
    fi

    if [[ ${#CANDIDATES[@]} -eq 1 ]]; then
        WORLDS_DIR="${CANDIDATES[0]}"
        echo "  ✓ 已自动找到：$WORLDS_DIR"
    elif [[ ${#CANDIDATES[@]} -gt 1 ]]; then
        echo "  找到多个酒馆世界书目录，请输入编号选择："
        for i in "${!CANDIDATES[@]}"; do
            echo "    $((i + 1)). ${CANDIDATES[$i]}"
        done
        while true; do
            read -r -p "请输入编号 [1-${#CANDIDATES[@]}]（默认 1）：" choice
            choice="${choice:-1}"
            if [[ "$choice" =~ ^[0-9]+$ ]] && (( choice >= 1 && choice <= ${#CANDIDATES[@]} )); then
                WORLDS_DIR="${CANDIDATES[$((choice - 1))]}"
                break
            fi
            echo "输入无效，请重新输入。"
        done
    else
        echo "  未自动检测到酒馆 worlds 目录。"
        read -r -p "请粘贴你酒馆的 worlds 文件夹完整路径：" WORLDS_DIR
        WORLDS_DIR="${WORLDS_DIR%\"}"; WORLDS_DIR="${WORLDS_DIR#\"}"
    fi

    if [[ -z "$WORLDS_DIR" || ! -d "$WORLDS_DIR" ]]; then
        echo "错误：目录不存在 -> $WORLDS_DIR"
        exit 1
    fi
    printf '%s\n' "$WORLDS_DIR" > "$CONFIG_FILE"
else
    echo "[2/4] 使用世界书目录：$WORLDS_DIR"
    echo "      （如需切换目录，下次可运行：echo-mcp --reset）"
fi

# 自动开启 Termux 唤醒锁防止切后台断连
if command -v termux-wake-lock >/dev/null 2>&1; then
    termux-wake-lock || true
fi

# 4. 启动本地 MCP 服务 + Cloudflare 公网隧道
MCP_PID=""
CF_PID=""
LOG_FILE="$(mktemp "${TMPDIR:-/tmp}/echo-mcp-cf.XXXXXX.log")"

cleanup() {
    echo ""
    echo "正在停止回声世界书 MCP 服务与隧道…"
    [[ -n "$CF_PID" ]] && kill "$CF_PID" 2>/dev/null || true
    [[ -n "$MCP_PID" ]] && kill "$MCP_PID" 2>/dev/null || true
    rm -f "$LOG_FILE" 2>/dev/null || true
    if command -v termux-wake-unlock >/dev/null 2>&1; then
        termux-wake-unlock || true
    fi
}
trap cleanup INT TERM EXIT

echo "[3/4] 正在启动本地世界书 MCP 服务（端口 $PORT）…"
node "$SERVER_JS" --worlds "$WORLDS_DIR" --port "$PORT" >/dev/null 2>&1 &
MCP_PID=$!

# 等待本地服务就绪
READY=0
for _ in $(seq 1 30); do
    if ! kill -0 "$MCP_PID" 2>/dev/null; then
        echo "错误：本地 MCP 服务启动失败，请检查端口 $PORT 是否被占用。"
        exit 1
    fi
    if [[ -f "$SECRET_FILE" ]]; then
        READY=1
        break
    fi
    sleep 0.3
done

if [[ "$READY" -ne 1 ]]; then
    echo "错误：等待 MCP 服务初始化超时。"
    exit 1
fi

SECRET="$(tr -d '\r\n' < "$SECRET_FILE")"

print_ready_banner() {
    local url="$1"
    local full="${url}/mcp/${SECRET}"
    if command -v termux-clipboard-set >/dev/null 2>&1; then
        printf '%s' "$full" | termux-clipboard-set 2>/dev/null || true
        COPIED_TIP="（已自动复制到手机剪贴板）"
    else
        COPIED_TIP="（长按上方链接复制即可）"
    fi
    echo ""
    echo "============================================"
    echo "  ✓ 启动成功！复制下面完整地址填到 AI 客户端："
    echo ""
    echo "  $full"
    echo ""
    echo "  $COPIED_TIP"
    echo "  认证方式选择：No authentication（无认证）"
    if [[ "$TUNNEL_MODE" == "cf-quick" ]]; then
        echo "  提示：当前为临时隧道，重启会换地址；运行 echo-mcp --config 可改用永久固定网址"
    else
        echo "  ✓ 当前为永久固定网址，断网自动重连且无需重新导入"
    fi
    echo "--------------------------------------------"
    if [[ "$SHORTCUT_INSTALLED" -eq 1 ]]; then
        echo "  ★ 下次启动只需输入：echo-mcp（切换隧道：echo-mcp --config）"
    fi
    echo "  ★ 保持此窗口运行；按 Ctrl+C 可随时停止"
    echo "============================================"
    echo ""
}

echo "[4/4] 正在建立公网 HTTPS 隧道（模式：$TUNNEL_MODE），已启用断线自动重连…"

while true; do
    : > "$LOG_FILE"
    if [[ "$TUNNEL_MODE" == "cf-named" ]]; then
        cloudflared tunnel --no-autoupdate run --token "$CF_TUNNEL_TOKEN" >"$LOG_FILE" 2>&1 &
        CF_PID=$!
        sleep 2
        if kill -0 "$CF_PID" 2>/dev/null; then
            print_ready_banner "$CF_PUBLIC_URL"
            wait "$CF_PID" || true
        else
            echo "Cloudflare 固定隧道启动失败，日志如下："
            cat "$LOG_FILE"
        fi
    elif [[ "$TUNNEL_MODE" == "ngrok" ]]; then
        if [[ ! -f /etc/resolv.conf && -f "${PREFIX:-}/etc/resolv.conf" ]] && command -v proot >/dev/null 2>&1; then
            proot -b "$PREFIX/etc/resolv.conf:/etc/resolv.conf" ngrok http "http://127.0.0.1:$PORT" --url="https://${NGROK_DOMAIN}" --log=stdout >"$LOG_FILE" 2>&1 &
        else
            ngrok http "http://127.0.0.1:$PORT" --url="https://${NGROK_DOMAIN}" --log=stdout >"$LOG_FILE" 2>&1 &
        fi
        CF_PID=$!
        NGROK_READY=0
        for _ in $(seq 1 40); do
            if ! kill -0 "$CF_PID" 2>/dev/null; then
                break
            fi
            if grep -q "started tunnel" "$LOG_FILE" 2>/dev/null; then
                NGROK_READY=1
                break
            fi
            sleep 0.5
        done
        if [[ "$NGROK_READY" -eq 1 ]]; then
            print_ready_banner "https://${NGROK_DOMAIN}"
            wait "$CF_PID" || true
        else
            echo "ngrok 静态域名隧道连接失败，日志如下："
            tail -n 20 "$LOG_FILE"
            kill "$CF_PID" 2>/dev/null || true
        fi
    else
        cloudflared tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate >"$LOG_FILE" 2>&1 &
        CF_PID=$!
        TUNNEL_URL=""
        for _ in $(seq 1 60); do
            if ! kill -0 "$CF_PID" 2>/dev/null; then
                break
            fi
            TUNNEL_URL="$(grep -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "$LOG_FILE" | head -n 1 || true)"
            [[ -n "$TUNNEL_URL" ]] && break
            sleep 0.5
        done
        if [[ -n "$TUNNEL_URL" ]]; then
            print_ready_banner "$TUNNEL_URL"
            wait "$CF_PID" || true
        else
            echo "未能获取到临时隧道地址，日志如下："
            cat "$LOG_FILE"
        fi
    fi

    if ! kill -0 "$MCP_PID" 2>/dev/null; then
        echo "错误：本地 MCP 服务已退出，停止重连。"
        exit 1
    fi
    echo "[重连守护] 检测到隧道断开，3 秒后自动重新拉起…"
    sleep 3
done