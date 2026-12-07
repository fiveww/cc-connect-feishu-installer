# cc-connect-feishu-installer

[中文](#中文) · [English](#english)

基于开源 [cc-connect](https://github.com/chenhg5/cc-connect) 的「飞书遥控 Claude Code」**一键安装 + 适配层**：在飞书里跟自己的机器人说话，它驱动你电脑上的 Claude Code 干活，回答实时回到飞书。

> **非官方项目**，与 cc-connect 作者无关。核心桥接能力全部来自上游 cc-connect；本仓库**不修改其源码**，只提供安装器、开放平台助手、状态卡组件、配置模板和中文文档。

---

## 中文

### 为什么有这个项目

[cc-connect](https://github.com/chenhg5/cc-connect) 是一个 Go 编写的「聊天平台 ↔ 本地 AI 编程 Agent」网关，功能完整。但第一次配置要手动做不少事：建飞书应用、开权限、订阅事件、发布版本、写配置、装常驻服务、拿自己的 open_id 填白名单……本项目把这些收成**一条命令 / 一句提示词**，让不熟悉开放平台的人也能装：

- **不预装 Node.js**：内置 Node 22 便携版，安装到 `~/.cc-connect/node`，与系统已有的 Node 共存，不改 PATH
- **扫码即建飞书「智能体应用」**：权限、事件订阅、发布全部自动完成，免审核，可用范围只有创建者本人
- **自动检测并复用已有机器人**：列出你飞书账号下已启用的应用，报名字问你要不要用；复用时自动读取凭证，**不用手动复制 Secret**
- **自动锁定只响应你本人**：装好后让你发一条 `/whoami`，安装器自动把 open_id 写进白名单
- **状态卡**：每轮任务一张原地刷新的"⏳ 任务中"卡片，结束后留一张"🟢 空闲"垫底
- **让 Claude Code 替你装**：一段提示词，中间只需扫码、发一条消息

### 快速开始

**方式一：下载 Release 包（推荐）**

1. 到 [Releases](../../releases) 下载 `cc-connect-feishu.zip` 并解压
2. **在解压后的目录里**打开 Claude Code（PowerShell 里 `cd` 进去再输入 `claude`）
3. 打开 `安装提示词.md`，把里面那段话复制给 Claude Code

需要：Windows 10/11 · 已登录的 Claude Code · Chrome 或 Edge · 手机飞书。详细说明见 [`说明.md`](说明.md)，飞书里的全部命令见 [`命令.md`](命令.md)。

**方式二：git clone**

```powershell
git clone https://github.com/fiveww/cc-connect-feishu-installer.git
cd cc-connect-feishu-installer
.\setup.cmd --dry-run     # 只读自检，不改动机器
.\setup.cmd               # 安装；或直接在 Claude Code 里按 INSTALL.custom.md 走
```

仓库里**不含二进制**：`setup.cmd` 和安装器会在需要时从 cc-connect 官方发布页和 nodejs.org 下载，并逐一校验 sha256。

### 安装器做了什么

| 步骤 | 动作 |
|---|---|
| 1 | 环境检查：`claude` 命令存在；Node 由 `setup.cmd` 自动解决（内置 / 下载 / 系统） |
| 2 | 安装 `cc-connect.exe`（官方 v1.5.4，sha256 校验）到 `%USERPROFILE%\.local\bin` |
| 3 | 部署状态卡组件；解压内置 Node 22（sha256 校验） |
| 4 | 取得机器人：`--app` 绑定已有 → 本机已有凭证沿用 → 弹窗确认后扫码新建（**绝不会重复创建**） |
| 5 | `cc-connect daemon install`（Windows 计划任务，开机自启） |
| 6 | 等你发 `/whoami` → 从日志取 open_id → 写 `allow_from` / `admin_from` → 重启 → 自检 |

幂等、可断点续装；不碰 Claude Code 自身的配置和登录。

### 仓库结构

| 文件 | 说明 |
|---|---|
| `setup.cmd` / `setup-node.ps1` | 统一入口：自动解决 Node（内置 zip → 官方下载 → 系统 Node ≥ 22）后运行安装器或开放平台助手 |
| `install.mjs` | 安装器（幂等、断点续装；`--dry-run` 只读自检） |
| `console.mjs` | 开放平台助手：`list` 列出账号下已启用的机器人；`use <app_id>` 自动读出该应用凭证；`logout` 清除登录态 |
| `config.template.toml` | cc-connect 配置模板 |
| `progress-reporter.mjs` `feishu-api.mjs` `progress-hook.ps1` `progress.settings.json` | 状态卡组件（cc-connect `[[hooks]]` 驱动） |
| `说明.md` `安装提示词.md` `命令.md` `INSTALL.custom.md` | 面向使用者的文档 / 给 Claude Code 的安装说明 |
| `build-release.ps1` | 构建发布包：下载并校验官方二进制，打包成 `dist/cc-connect-feishu.zip` |
| `LICENSE` `THIRD-PARTY.md` | 本仓库 MIT；第三方组件许可 |

### 构建发布包

```powershell
powershell -ExecutionPolicy Bypass -File build-release.ps1
```

产物 `dist/cc-connect-feishu.zip`（约 52 MB）：脚本 + 文档 + `bin/cc-connect.exe`（v1.5.4）+ `bin/node-v22.23.5-win-x64.zip`，全部按固定 sha256 校验。若本仓库 `bin/` 下已有同名文件且哈希一致则直接使用，否则从官方源下载。

### 配置

安装后配置在 `%USERPROFILE%\.cc-connect\config.toml`，由 `config.template.toml` 渲染而来。常用项：

- `mode`：`"yolo"`（工具调用自动放行，默认）或 `"default"`（每次工具调用在飞书里询问）
- `work_dir`：Claude Code 的默认工作目录（飞书里 `/dir <路径>` 可随时切换）
- `enable_feishu_card`：流式卡片回复（关闭则全部纯文本）
- `[[hooks]]`：状态卡组件的五个事件钩子

改完运行 `cc-connect daemon restart`。

### 安全说明

- 机器人只响应白名单里的 open_id（安装器写的就是你本人）；扫码创建的应用可用范围默认只有创建者
- App Secret 只存在本机 `config.toml`；复用已有机器人时凭证由 `console.mjs` 直接写入本机文件，不经过聊天
- 开放平台登录态保存在 `~/.cc-connect/console-profile`，只用于读取你自己的应用列表和凭证，`setup.cmd logout` 可清除
- 默认 `yolo` 模式会自动放行 Claude Code 的所有工具调用，请按需改为 `default`

### 常见问题

见 [`说明.md`](说明.md)。几个高频项：机器人标签显示"智能体"属正常（扫码创建的是飞书「智能体应用」类型）；绑定手动建的经典机器人没反应时，检查它是否订阅了「接收消息」事件并已发布；已启用的应用在部分企业租户下创建者不能自行删除。

### 贡献

- 对 cc-connect **本体**的改进请向上游 [chenhg5/cc-connect](https://github.com/chenhg5/cc-connect) 提 PR；本仓库只维护安装器与适配脚本。
- 已知可向上游反馈的两点：多个项目共享同一飞书应用时，私聊里的非授权用户会收到重复的"无权"回复；agent 进程拿不到发送者的 open_id（环境变量），导致无法在一个项目内按用户路由。

### 许可证

本仓库脚本以 MIT 发布（见 [LICENSE](LICENSE)）。再分发的 cc-connect 为 MIT（见 [THIRD-PARTY.md](THIRD-PARTY.md)），Node.js 为 MIT。

---

## English

Unofficial **installer + Feishu adaptation layer** for [cc-connect](https://github.com/chenhg5/cc-connect) (Windows). It does not modify cc-connect; it packages the official v1.5.4 binary with:

- a one-command, resumable installer (`setup.cmd` → `install.mjs`) that needs no pre-installed Node.js (bundled Node 22 portable build, coexisting with any system Node)
- QR onboarding that creates a pre-configured Feishu *agent app* (permissions, events and publishing handled automatically)
- automatic detection and reuse of bots you already own (`console.mjs list` / `use <app_id>`), with credentials fetched for you instead of copied by hand
- per-user lock-down via `/whoami`, a status-card hook set, Chinese docs, and a prompt you can hand to Claude Code to do the whole install

Download `cc-connect-feishu.zip` from Releases, open Claude Code inside the extracted folder and paste the prompt from `安装提示词.md`; or `git clone` and run `setup.cmd` (binaries are fetched from the official sources and sha256-verified). Documentation is in Chinese; see `说明.md` (usage), `命令.md` (bot commands) and `INSTALL.custom.md` (agent instructions). MIT licensed; cc-connect and Node.js are MIT, see `THIRD-PARTY.md`.
