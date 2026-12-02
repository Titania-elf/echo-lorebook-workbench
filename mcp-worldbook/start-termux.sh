#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SERVER_JS="$SCRIPT_DIR/server.mjs"
CONFIG_FILE="$SCRIPT_DIR/.worlds-dir"
SECRET_FILE="$SCRIPT_DIR/.mcp-secret"
PORT="${PORT:-3789}"
RESET_CONFIG=0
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
ensure_pkg cloudflared cloudflared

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

echo "[4/4] 正在建立 Cloudflare HTTPS 隧道，请稍候几秒…"
cloudflared tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate >"$LOG_FILE" 2>&1 &
CF_PID=$!

TUNNEL_URL=""
for _ in $(seq 1 60); do
    if ! kill -0 "$CF_PID" 2>/dev/null; then
        echo "错误：Cloudflare 隧道启动失败，日志如下："
        cat "$LOG_FILE"
        exit 1
    fi
    TUNNEL_URL="$(grep -oE 'https://[a-zA-Z0-9-]+\.trycloudflare\.com' "$LOG_FILE" | head -n 1 || true)"
    if [[ -n "$TUNNEL_URL" ]]; then
        break
    fi
    sleep 0.5
done

if [[ -z "$TUNNEL_URL" ]]; then
    echo "错误：未能获取到隧道地址，请检查网络后重试。日志如下："
    cat "$LOG_FILE"
    exit 1
fi

FULL_URL="${TUNNEL_URL}/mcp/${SECRET}"

if command -v termux-clipboard-set >/dev/null 2>&1; then
    printf '%s' "$FULL_URL" | termux-clipboard-set 2>/dev/null || true
    COPIED_TIP="（已自动复制到手机剪贴板）"
else
    COPIED_TIP="（长按上方链接复制即可）"
fi

echo ""
echo "============================================"
echo "  ✓ 启动成功！复制下面完整地址填到 ChatGPT："
echo ""
echo "  $FULL_URL"
echo ""
echo "  $COPIED_TIP"
echo "  ChatGPT 认证方式选择：No authentication（无认证）"
echo "--------------------------------------------"
if [[ "$SHORTCUT_INSTALLED" -eq 1 ]]; then
    echo "  ★ 下次启动只需在 Termux 输入：echo-mcp"
fi
echo "  ★ 保持此窗口运行；按 Ctrl+C 可随时停止"
echo "============================================"
echo ""

wait "$CF_PID"