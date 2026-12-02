# 回声书台 · 世界书 MCP 服务（适配手机 Termux & ChatGPT）

这是一个零第三方依赖的本地 Node.js MCP 服务，直接读写酒馆（SillyTavern）的 `worlds/` 世界书目录，并与「回声书台」的多级文件夹结构完全互通。

你可以在 ChatGPT 网页端或手机端与 AI 自由讨论世界观、地点、人物设定；聊定并同意后，由 AI 直接调用工具写入对应的世界书文件夹、标题、蓝/绿灯、关键词与正文，免去复制粘贴。

## 手机 Termux 一键使用（推荐，零基础友好）

### 首次运行（只需粘贴这一条命令）
打开 Termux，直接粘贴并回车：

```bash
bash "$(find "$HOME" -maxdepth 10 -path '*/mcp-worldbook/start-termux.sh' 2>/dev/null | head -n 1)"
```

脚本会自动帮你完成全部步骤：
1. 自动检查并安装 `cloudflared`（无需手动输安装命令）。
2. 自动扫描并定位你手机上酒馆的 `worlds` 世界书目录（多账号时会让你按数字选择），并记住路径。
3. 自动注册快捷命令 **`echo-mcp`**，并开启唤醒锁防后台断连。
4. 同时启动本地世界书 MCP 和 Cloudflare 隧道，**自动拼好完整的 HTTPS 地址**并打印在屏幕上（装了 Termux:API 时还会自动复制到剪贴板）。

### 以后每次启动（只需 1 个词）
打开 Termux，输入：

```bash
echo-mcp
```

如需重新选择酒馆目录，运行 `echo-mcp --reset`。

---

## 电脑端手动启动（Windows / macOS / Linux）

### 1. 启动本地 MCP 服务
把下面命令中的路径换成你本机酒馆的 `worlds` 目录（通常在 `SillyTavern\data\default-user\worlds`）：

```powershell
node mcp-worldbook/server.mjs --worlds "D:\SillyTavern\data\default-user\worlds"
```

首次启动会自动生成一个随机访问密钥并保存在 `mcp-worldbook/.mcp-secret`（已加入 `.gitignore`，不会提交到 Git）。

### 2. 启动 Cloudflare 隧道
```powershell
cloudflared tunnel --url http://127.0.0.1:3789
```

把 Cloudflare 打印的 `https://xxxx.trycloudflare.com` 拼上 `/mcp/<你的密钥>` 即可。

---

## 在 ChatGPT 中添加自定义 MCP
1. 打开 ChatGPT 网页端，进入 **Plugins / 插件（或设置中的自定义 MCP 连接器）** → 点击 **添加自定义 MCP 服务器（Add custom MCP server）**。
2. 名称填写 `回声世界书`（或任意名称）。
3. **Server URL** 粘贴脚本输出的完整 `https://xxxx.trycloudflare.com/mcp/<你的密钥>`。
4. **Authentication（认证方式）** 选择 **No authentication（无认证）**（已通过高强度随机密钥路径保护）。
5. 勾选确认并创建/安装后，在新对话里 `@回声世界书` 即可边聊边写。

## 内置工具一览（共 18 个：世界书 + 角色卡 + 整书整理）

### 世界书工具（9 个）
- `list_worldbooks`：列出全部世界书与条目/文件夹数量
- `get_worldbook_tree`：读取某本世界书的多级文件夹树与条目大纲（不含正文，省上下文）
- `search_entries`：按关键词或目录路径搜索条目
- `read_entries`：按 UID 读取指定条目的完整正文
- `create_worldbook`：新建空白世界书
- `create_folder`：新建一级或多级子文件夹
- `create_entry`：在指定多级目录（如 `世界观/地理与城邦`）下新建条目，自动分配安全 UID 并设置蓝/绿灯与关键词
- `update_entry`：更新已有条目的标题、正文、灯色、关键词或移动所属文件夹
- `delete_entry`：删除条目（每次写入/删除前都会在 `worlds/.echo-mcp-backups/` 自动备份原文件）

### 角色卡工具（6 个，自动定位同级 `characters/` 目录）
- `list_characters`：列出全部 PNG 角色卡、标签、绑定世界书与备选开场白数量
- `read_character`：读取角色卡完整设定（人设、性格、场景、主/备选开场白、系统提示、标签、绑定世界书等）
- `create_character`：从零新建合规的 SillyTavern V2/V3 PNG 角色卡（自带默认渐变封面，支持同时绑定世界书）
- `update_character`：原地更新已有角色卡的任意字段或绑定世界书，原封不动保留角色立绘像素（修改前自动备份原 PNG）
- `manage_greetings`：专门设置主开场白，或按编号增/改/删备选开场白
- `embed_worldbook`：将指定世界书直接打包写进角色卡的 `character_book`（保留回声书台多级文件夹信息），方便一键发卡分享

### 世界书智能整理工具（3 个，专为整理第三方杂乱世界书设计）
- `prepare_organization`：自动为目标世界书建立调度副本（`<书名>_回声调度版`）与备份，不改动原书，并按批返回条目正文与拆分/关键词约束
- `apply_organization_batch`：用与调度器完全一致的严格校验规则（原文锚点切分、零改写、绿灯关键词校验）将整理好的批次写入调度副本，自动生成调度目录索引
- `restore_organization_backup`：一键从备份还原调度副本

## 同步回酒馆
AI 写入完成后，在酒馆的「回声书台」世界书列表点击 **刷新书库**，新目录与新条目就会立刻出现在沉浸创作界面中。