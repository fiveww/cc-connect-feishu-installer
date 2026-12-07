# INSTALL.custom.md — 给 Claude Code 看的安装说明

你要帮用户在本机安装「飞书遥控 Claude Code」：飞书里跟自己的机器人说话 → 本机 cc-connect 驱动本机 Claude Code 干活 → 结果流式回到飞书。
本分发包 = 官方 [cc-connect](https://github.com/chenhg5/cc-connect) v1.5.4（Windows amd64）+ 内置 Node.js 22 + 一套定制的配置和状态卡组件 + 安装器 + 开放平台助手。**不要去 GitHub 重新下载别的东西，不要改写分发包里的文件。** 除 cc-connect 外不会安装任何别的工具。

## 统一入口：`setup.cmd`

所有操作都通过分发包里的 `setup.cmd`，**用户不需要预装 Node.js**——它会自动使用/解压包里内置的 Node 22 到 `%USERPROFILE%\.cc-connect\node`（与系统已有的 Node 共存，不改 PATH，不需要管理员）。

| 你要做的 | 命令 |
|---|---|
| 列出用户飞书账号里已有的机器人 | `setup.cmd list` |
| 取选定机器人的凭证 | `setup.cmd use <app_id>` |
| 安装（只读自检加 `--dry-run`） | `setup.cmd --app-pending` / `setup.cmd --app id:secret` / `setup.cmd --new-bot` |
| 清除开放平台登录态 | `setup.cmd logout` |

调用方式：PowerShell 里 `& "C:\…\cc-connect-feishu\setup.cmd" list`；Git Bash 里先 `cd` 到分发包目录再 `./setup.cmd list`；cmd 里直接 `setup.cmd list`。

## 你要做的（按顺序）

1. **确认分发包目录**。按《安装提示词.md》的用法，用户已经解压好并**在这个目录里**打开了你，所以当前工作目录应当就是分发包目录（里面有 `setup.cmd`、`install.mjs`）。用 `ls` 核对一下；若不是，请用户告诉你解压后的目录，下文所有 `setup.cmd …` 都要带上该目录的路径。
2. **查用户飞书账号里有没有现成能用的机器人**：`setup.cmd list`
   - 它会自动用 Chrome/Edge（独立 profile）打开飞书开放平台的应用列表。首次需要用户**用手机飞书扫码登录**——告诉用户"浏览器里弹出了开放平台登录页，请用手机飞书扫一下"；登录态会保留，以后免登录。脚本自己会等（最多 5 分钟）。
   - 成功后输出 JSON 数组：用户账号下**已启用**的应用（`app_id` / `name` / `owner` / `status`）。
   - 失败时看退出码：**3** = 没有 Chrome/Edge 或 Node 问题 → 跳到第 3 步的"手动询问"分支；**2** = 登录超时 → 让用户重新运行；其它 → 把错误告诉用户，同样走手动询问分支。
3. **决定机器人来源**（这是用户的决定，你只负责把名字报清楚）：
   - 列表非空 → 把应用名字列给用户：「检测到你飞书账号里已经有这些机器人：A、B、C。能给 cc-connect 用哪一个？」（提示：选专门拿来做这个的或之前 cc-connect 建的；选中的机器人之后只会响应用户本人。）
     - 用户选中了 X → `setup.cmd use <X 的 app_id>`，它会打开 X 的凭证页自动读出 App ID/Secret 写入 `~/.cc-connect/pending-app.json`（**Secret 不会打印，也不要去 cat 这个文件**），然后 `setup.cmd --app-pending`。
     - 用户说都不能用 → `setup.cmd --new-bot`。
   - 列表为空 → `setup.cmd --new-bot`。
   - 手动询问分支（第 2 步失败时）：直接问用户「有没有已经建好的飞书机器人可以用？」有 → 请用户提供 App ID 和 App Secret（开放平台 → 该应用 → 凭证与基础信息），用 `setup.cmd --app <app_id>:<app_secret>`；没有 → `setup.cmd --new-bot`。
4. **先跑一次只读检查**：`setup.cmd --dry-run`（加上第 3 步决定的参数）。只做环境检查并渲染示例配置到临时目录，不改动机器。缺 `claude` 命令就先按下面表格处理。
5. **正式安装**：`setup.cmd --app-pending`（或 `--app …` / `--new-bot`）
   - 这是**会等待人**的交互式安装器，可能跑好几分钟。用足够的超时时间去跑，**不要因为它"卡住"就杀掉**。
   - 它会停下来等用户：扫码模式会弹出二维码图片，让用户用**手机飞书**扫码；然后提示用户在飞书里给机器人发 `/whoami`。每次看到这类提示，**原样转述给用户，然后继续等待**（安装器自己在轮询）。用户说"扫了/发了"之后再确认输出。
   - 不带任何参数直接运行时，安装器会先弹窗问"是否已有可用的机器人"并打开开放平台——那是兜底；按本流程走时请始终带上 `--app-pending`/`--app`/`--new-bot` 之一。
   - 如果你的工具超时把它打断了：**直接再运行一次**，已完成的步骤会跳过，从断点继续；本机已有凭证时不会再扫码、不会再新建机器人。
6. **完成后核对**：`cc-connect daemon status` 应为 `Running`；`~/.cc-connect/config.toml` 里 `allow_from` 应是一个 `ou_` 开头的 ID。让用户在飞书里随便发一句话，看机器人是否回复。
7. 把结果告诉用户：机器人已绑定只有他能用；怎么改工作目录（飞书里 `/dir <路径>`）、新开会话（`/new`）。

## 安装器做了什么（供你解释给用户）

| 步骤 | 动作 | 落在哪 |
|---|---|---|
| 1 | 检查 `claude` 命令存在 | — |
| 2 | 安装 `cc-connect.exe`（分发包 `bin/` 内含，sha256 校验；缺失时才从 GitHub/Gitee 下载） | `%USERPROFILE%\.local\bin\`，并加入用户 PATH |
| 3 | 部署状态卡组件（4 个文件）；解压内置 Node 22（sha256 校验） | `%USERPROFILE%\.cc-connect\`，`%USERPROFILE%\.cc-connect\node\` |
| 4 | 写配置（此时尚无飞书应用） | `%USERPROFILE%\.cc-connect\config.toml` |
| 5 | 取得机器人：`--app`/`--app-pending` 绑定已有 / 本机已有凭证沿用 / 弹窗确认后 `cc-connect feishu setup` 扫码新建并回填凭证 | 同上 |
| 6 | `cc-connect daemon install`（Windows 计划任务，开机自启）+ restart | 计划任务 `cc-connect` |
| 7 | 等用户发 `/whoami` → 从日志取 open_id → 写 `allow_from`/`admin_from` → restart | `config.toml` |

幂等：任何一步已完成都会跳过；重写配置前会备份为 `config.toml.bak-<时间>`。不碰 Claude Code 自身的配置和登录，不改系统 Node 和 PATH（只把 `.local\bin` 加入用户 PATH）。

## 出问题时

| 现象 | 处理 |
|---|---|
| `setup.cmd` 报 `Node.js 22 or newer is required and no bundled copy is available` | 分发包里的 `bin\node-v22-*-win-x64.zip` 丢了。让用户装 Node.js 22 LTS（https://nodejs.org/ ）后重新运行，或重新拿一份完整分发包 |
| `没有找到 claude 命令` | 用户没装 Claude Code，或装了但没在 PATH。先装并登录（官方原生安装器，或 `npm install -g @anthropic-ai/claude-code` 后运行 `claude` 登录），再跑安装器。**登录是用户自己的事，不要替他改 `~/.claude/settings.json`** |
| `setup.cmd list` 退出码 3 | 没有 Chrome/Edge 浏览器。改走手动询问分支 |
| `setup.cmd use` 报没读到 Secret（退出码 4） | 开放平台页面结构变了或用户对该应用无权限。改为请用户手动复制 App ID / App Secret，用 `--app` |
| `--app` 绑定失败 | 凭证不对或已被重置。回开放平台「凭证与基础信息」核对，或改用 `--new-bot` 扫码新建 |
| 扫码超时 / 用户没来得及扫 | 再跑一次 `setup.cmd --new-bot`，会重新出二维码 |
| `创建应用失败`（企业租户限制扫码建应用） | 让用户到 https://open.feishu.cn/app 手动创建**企业自建应用**：启用「机器人」能力；「事件与回调」选**长连接**并订阅 `im.message.receive_v1`；发布一个只给自己的版本。然后 `setup.cmd use <app_id>` + `--app-pending` |
| 机器人标签显示"智能体"而不是"机器人" | 正常。扫码创建的是飞书「智能体应用」类型，功能与机器人应用一致，不用处理 |
| 用户说机器人没反应 | 看 `%USERPROFILE%\.cc-connect\logs\cc-connect.log` 末尾。常见：① 日志里 `claude CLI not found in PATH` → Claude Code 不在 daemon 的 PATH 里，重开终端/重新登录后再 `cc-connect daemon restart`；② 飞书侧应用可用范围不含自己，或绑定的是经典机器人但没订阅「接收消息」事件 → 去开放平台核对并发一个只含自己的版本；③ 卡片发送报权限错误 → 在开放平台「事件与回调」补订阅卡片回调事件，或把 `enable_feishu_card` 改为 `false` 后 `cc-connect daemon restart` |
| 状态卡不出现 | 不影响对话。看 `logs\progress.log` / `logs\progress-hook.err.log` |
| 想关掉"自动放行工具" | 把 `config.toml` 里 `mode = "yolo"` 改成 `"default"`，`cc-connect daemon restart` |

## 禁止事项

- 不修改用户 `~/.claude/` 下任何东西（登录、settings、skills）。
- 不在输出里显示 `app_secret`（`pending-app.json` 和配置文件里都有，别 cat 给用户看；`--app` 参数里带的 secret 也别回显）。
- 不删除 `~/.cc-connect`、不停用别人的计划任务；本机已有机器人凭证时不要擅自加参数去新建另一个。
- 不联网找"替代方案"，本分发包自足。
