#!/usr/bin/env node
// install.mjs — "飞书遥控 Claude Code" 一键安装器（Windows，幂等，可断点续装）
//
//   推荐入口是 setup.cmd（不需要预装 Node：自动使用/解压 bin\ 里的内置 Node 22 到 ~/.cc-connect/node，与系统 Node 共存）：
//     setup.cmd            安装      setup.cmd --dry-run 自检      setup.cmd list / use APP_ID / logout  开放平台助手
//   直接运行：
//   node install.mjs --app <id>:<secret>    绑定一个已有的飞书机器人（不扫码、不新建）
//   node install.mjs --app-pending          同上，凭证来自 console.mjs use 写的 pending-app.json（Secret 不经过命令行）
//   node install.mjs --new-bot              跳过"是否已有机器人"的询问，直接扫码新建
//   node install.mjs --dry-run              只做环境检查并渲染示例配置到临时目录，不改动机器
//   选项：--mode yolo|default（agent 审批模式，默认 yolo）  --no-popup（不弹 Windows 提示框，此时无法询问，按"没有"处理）
//         --timeout <秒>（扫码 / 等待发消息各自的最长等待，默认 600）
//   退出码：0 成功 · 1 失败 · 2 用户表示已有机器人、等待用 --app 绑定（不是错误）
//
// 流程：环境检查 → 安装 cc-connect.exe（分发包内含，否则下载并校验 sha256）→ 部署状态卡组件
//      → 写 config.toml（暂无平台块）→ 机器人：--app 绑定已有 / 本机已有凭证沿用 / 弹窗确认后 `cc-connect feishu setup` 扫码新建
//      → 安装常驻服务 → 等你在飞书里发 /whoami → 从日志取你的 open_id 写入 allow_from/admin_from → 重启。
// 已完成的步骤自动跳过；被中断后再跑一次即可。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const BUNDLE = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const HOME_FWD = HOME.replace(/\\/g, "/");
const ROOT = path.join(HOME, ".cc-connect");
const BIN_DIR = path.join(HOME, ".local", "bin");
const EXE = path.join(BIN_DIR, "cc-connect.exe");
const CONFIG = path.join(ROOT, "config.toml");
const CC_LOG = path.join(ROOT, "logs", "cc-connect.log");
const PROG_LOG = path.join(ROOT, "logs", "progress.log");
const QR_PNG = path.join(ROOT, "feishu-setup-qr.png");
const VERSION = "v1.5.4";
// cc-connect v1.5.4 windows-amd64: the .exe inside the release zip (also the binary shipped in bin/)
const EXE_SHA256 = "0663e259b0f2b03610bb64862ef11cb783e1604d649e804a9692a8059da8915a";
const ZIP_SHA256 = "9a9ccb8ccc71539b298b10e22eb1f3b2965ab1ddc8c41eb7bea93137601166e0";
const ZIP_NAME = `cc-connect-${VERSION}-windows-amd64.zip`;
const ZIP_URLS = [
  `https://github.com/chenhg5/cc-connect/releases/download/${VERSION}/${ZIP_NAME}`,
  `https://gitee.com/cg33/cc-connect/releases/download/${VERSION}/${ZIP_NAME}`, // mirror used by the npm package too
];
const REPORTER_FILES = ["progress-reporter.mjs", "feishu-api.mjs", "progress-hook.ps1", "progress.settings.json"];
// Private Node.js for the status-card hooks (coexists with any system Node; nothing on PATH is touched).
// bin/node-v22.23.5-win-x64.zip = official Node 22 LTS build, sha256 from nodejs.org/dist/latest-v22.x/SHASUMS256.txt
const NODE_ZIP_RE = /^node-v22\.\d+\.\d+-win-x64\.zip$/;
const NODE_ZIP_SHA256 = { "node-v22.23.5-win-x64.zip": "4a191082e9706866830379d577d2cc8a50c776fcd9436a8d061b063ed0d9a0e3" };
const NODE_DL = "https://nodejs.org/dist/v22.23.5/node-v22.23.5-win-x64.zip";   // used only when bin/ has no zip (e.g. a git checkout)
const PRIV_NODE = path.join(ROOT, "node", "node.exe");

// ── args ──────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const DRY = argv.includes("--dry-run");
const NO_POPUP = argv.includes("--no-popup");
const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const MODE = flag("--mode") || "yolo";
const TIMEOUT = Number(flag("--timeout") || 600);
if (!["yolo", "default"].includes(MODE)) die(`--mode 只能是 yolo 或 default（当前 ${MODE}）`);
// Bind an EXISTING bot instead of scanning a QR (which always creates a new app):
//   --app <app_id>:<app_secret>     or     --app-id <app_id> --app-secret <app_secret>
const APP_ID_ARG = flag("--app-id"), APP_SECRET_ARG = flag("--app-secret");
let APP_ARG = flag("--app") || (APP_ID_ARG && APP_SECRET_ARG ? `${APP_ID_ARG}:${APP_SECRET_ARG}` : "");
if ((APP_ID_ARG || APP_SECRET_ARG) && !APP_ARG) die("--app-id 和 --app-secret 必须一起给");
// --app-pending: credentials fetched by `console.mjs use <app_id>`; the secret never appears on a command line or in chat.
if (argv.includes("--app-pending")) {
  const p = path.join(ROOT, "pending-app.json");
  let j; try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch { die(`--app-pending：没有找到 ${p}，请先运行 node console.mjs use <app_id>`); }
  if (!j.app_id || !j.app_secret) die("--app-pending：pending-app.json 里没有 app_id/app_secret");
  APP_ARG = `${j.app_id}:${j.app_secret}`;
  fs.unlinkSync(p);                                     // after the bind the secret lives only in config.toml
}
const NEW_BOT = argv.includes("--new-bot");   // skip the "do you already have a bot?" question and scan right away

// ── helpers ───────────────────────────────────────────────────────────────
const log = (s = "") => console.log(s);
const step = (n, s) => log(`\n== [${n}] ${s} ${"=".repeat(Math.max(4, 60 - s.length))}`);
function die(msg, code = 1) { console.error(`\n❌ ${msg}`); process.exit(code); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exists = (p) => fs.existsSync(p);
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, ...opts });
  return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim(), error: r.error };
}
const readCfg = () => { try { return fs.readFileSync(CONFIG, "utf8"); } catch { return ""; } };
const cfgValue = (cfg, k) => cfg.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, "m"))?.[1] ?? null;
const logSize = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };
function logTail(p, offset) {
  try {
    const fd = fs.openSync(p, "r"); const size = fs.fstatSync(fd).size;
    if (size <= offset) { fs.closeSync(fd); return ""; }
    const buf = Buffer.alloc(size - offset); fs.readSync(fd, buf, 0, buf.length, offset); fs.closeSync(fd);
    return buf.toString("utf8");
  } catch { return ""; }
}
function notify(title, text) {
  if (NO_POPUP) return;
  const esc = (s) => s.replace(/'/g, "''");
  const ps = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('${esc(text)}', '${esc(title)}', 'OK', 'Information') | Out-Null`;
  spawn("powershell", ["-NoProfile", "-STA", "-Command", ps], { detached: true, stdio: "ignore", windowsHide: true }).unref();
}
// Blocking Yes/No dialog (works even when run from another program's shell): true / false, or null when unavailable.
function askYesNo(title, text) {
  if (NO_POPUP) return null;
  const esc = (s) => s.replace(/'/g, "''");
  const ps = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show('${esc(text)}', '${esc(title)}', 'YesNo', 'Question')`;
  const r = run("powershell", ["-NoProfile", "-STA", "-Command", ps]);
  const m = (r.out + r.err).match(/\b(Yes|No)\b/i);
  return m ? /^yes$/i.test(m[1]) : null;
}
function openFile(p) { spawn("cmd", ["/c", "start", "", p], { detached: true, stdio: "ignore", windowsHide: true }).unref(); }
const exitWith = (msg, code = 2) => { console.log(`\n${msg}`); process.exit(code); };

// ── config rendering ──────────────────────────────────────────────────────
// Without app_id the platform block is stripped so that `cc-connect feishu setup` adds it itself.
function renderConfig({ appId = "", appSecret = "", owner = "", dataDir = path.join(ROOT, "data") } = {}) {
  let t = fs.readFileSync(path.join(BUNDLE, "config.template.toml"), "utf8");
  if (!appId) t = t.replace(/# >>> feishu platform[\s\S]*?# <<< feishu platform\r?\n?/, "");
  return t.replaceAll("{{DATA_DIR}}", dataDir).replaceAll("{{HOME}}", HOME).replaceAll("{{HOME_FWD}}", HOME_FWD)
    .replaceAll("{{MODE}}", MODE).replaceAll("{{APP_ID}}", appId).replaceAll("{{APP_SECRET}}", appSecret).replaceAll("{{OWNER_OPEN_ID}}", owner);
}
function writeConfig(cfg) {
  fs.mkdirSync(ROOT, { recursive: true });
  if (exists(CONFIG)) fs.copyFileSync(CONFIG, `${CONFIG}.bak-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  fs.writeFileSync(CONFIG, cfg);
}

// ── steps ─────────────────────────────────────────────────────────────────
function prechecks() {
  if (process.platform !== "win32") die("此安装器只支持 Windows。macOS/Linux 请按 https://github.com/chenhg5/cc-connect 手动安装。");
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 18) die(`运行安装器需要 Node.js ≥ 18（当前 ${process.version}）。请改用 setup.cmd 运行，它会自动使用/解压内置的 Node 22。`);
  if (major < 22) log(`   注意：当前 Node ${process.version} 低于 22，console.mjs（自动查已有机器人）不可用；建议改用 setup.cmd 运行。`);
  // `claude` is usually a .cmd shim on Windows; Node refuses to spawn .cmd without a shell, so go through cmd.
  const where = run("cmd", ["/c", "where", "claude"]);
  if (where.code !== 0) die("没有找到 claude 命令。请先安装并登录 Claude Code（npm install -g @anthropic-ai/claude-code，然后运行 claude 完成登录），再重新运行本安装器。");
  const v = run("cmd", ["/c", "claude", "--version"]);
  log(`   Node ${process.version} · Claude Code ${v.out || v.err || "(版本未知)"} · 用户目录 ${HOME}`);
}

function ensurePath(dir) {
  const ps = `$d='${dir.replace(/'/g, "''")}'; $p=[Environment]::GetEnvironmentVariable('Path','User'); if (($p -split ';') -notcontains $d) { [Environment]::SetEnvironmentVariable('Path', (($p.TrimEnd(';')) + ';' + $d), 'User'); 'added' } else { 'present' }`;
  const r = run("powershell", ["-NoProfile", "-Command", ps]);
  log(`   用户 PATH ${r.out === "added" ? "已添加" : "已包含"} ${dir}`);
}

async function downloadBinary() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-connect-dl-"));
  const zip = path.join(tmp, ZIP_NAME);
  let done = false;
  for (const url of ZIP_URLS) {
    try {
      log(`   下载 ${url}`);
      const res = await fetch(url); if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const h = sha256(buf); if (h !== ZIP_SHA256) throw new Error(`sha256 不匹配 ${h}`);
      fs.writeFileSync(zip, buf); done = true; break;
    } catch (e) { log(`   失败：${e.message}`); }
  }
  if (!done) die(`下载失败。请手动下载 ${ZIP_URLS[0]}，解压出 cc-connect.exe 放到 ${EXE} 后重新运行。`);
  // Windows' own tar.exe handles zip but Git's GNU tar does not; Expand-Archive is always there on Windows 10+.
  const outDir = path.join(tmp, "x");
  const t = run("powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${outDir.replace(/'/g, "''")}' -Force`]);
  if (t.code !== 0) die("解压失败：" + (t.err || t.out));
  const inner = fs.readdirSync(outDir, { recursive: true }).find((f) => /^cc-connect.*\.exe$/i.test(path.basename(String(f)))); // zip names it cc-connect-v1.5.4-windows-amd64.exe
  if (!inner) die("压缩包里没有 cc-connect.exe");
  const buf = fs.readFileSync(path.join(tmp, String(inner)));
  if (sha256(buf) !== EXE_SHA256) die("解压出的 cc-connect.exe 校验失败");
  fs.writeFileSync(EXE, buf);
  log("   下载并校验完成");
}

async function ensureBinary() {
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const bundled = path.join(BUNDLE, "bin", "cc-connect.exe");
  if (exists(EXE) && sha256(fs.readFileSync(EXE)) === EXE_SHA256) {
    log(`   已存在且校验一致：${EXE}`);
  } else if (exists(bundled)) {
    const buf = fs.readFileSync(bundled);
    if (sha256(buf) !== EXE_SHA256) die("分发包内的 cc-connect.exe 校验失败，请重新获取分发包。");
    if (exists(EXE)) fs.copyFileSync(EXE, `${EXE}.bak`);
    fs.writeFileSync(EXE, buf);
    log(`   已从分发包安装：${EXE}`);
  } else {
    log("   分发包内没有二进制，改为在线下载");
    await downloadBinary();
  }
  const v = run(EXE, ["--version"]);
  if (v.code !== 0) die(`cc-connect 无法运行：${v.err || v.error || "未知错误"}`);
  log(`   ${v.out.split("\n")[0]}`);
  ensurePath(BIN_DIR);
}

function deployReporter() {
  fs.mkdirSync(path.join(ROOT, "logs"), { recursive: true });
  for (const f of REPORTER_FILES) {
    const src = path.join(BUNDLE, f), dst = path.join(ROOT, f);
    if (!exists(src)) die(`分发包缺少 ${f}`);
    if (exists(dst) && fs.readFileSync(src).equals(fs.readFileSync(dst))) { log(`   已是最新 ${f}`); continue; }
    fs.copyFileSync(src, dst); log(`   已部署 ${f}`);
  }
}

function findNodeZip() {
  const dir = path.join(BUNDLE, "bin");
  try { return fs.readdirSync(dir).map((f) => path.join(dir, f)).find((p) => NODE_ZIP_RE.test(path.basename(p))) || null; } catch { return null; }
}
// The status-card hooks (progress-hook.ps1) prefer ~/.cc-connect/node/node.exe over whatever "node" is on PATH,
// so they keep working on machines without a system Node. Use the bundled zip, else download the official build
// (sha256-verified); extract once; never touches PATH.
async function ensureNode() {
  if (exists(PRIV_NODE)) { log(`   内置 Node 已就绪：${PRIV_NODE}（${run(PRIV_NODE, ["-v"]).out}）`); return; }
  let zip = findNodeZip();
  if (!zip) {
    log("   分发包内没有 Node 压缩包，从 nodejs.org 下载官方构建 …");
    zip = await downloadNode();
    if (!zip) { log("   下载失败：状态卡将使用系统 PATH 里的 node（没有的话状态卡不显示，不影响对话）"); return; }
  }
  const h = sha256(fs.readFileSync(zip));
  if (NODE_ZIP_SHA256[path.basename(zip)] && NODE_ZIP_SHA256[path.basename(zip)] !== h) die(`内置 Node 压缩包校验失败（${path.basename(zip)}），请重新获取分发包。`);
  const tmp = path.join(os.tmpdir(), "cc-node-" + Date.now());
  const dest = path.join(ROOT, "node");
  const ps = `$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${tmp.replace(/'/g, "''")}' -Force; $d = Get-ChildItem -LiteralPath '${tmp.replace(/'/g, "''")}' -Directory | Select-Object -First 1; if (Test-Path -LiteralPath '${dest.replace(/'/g, "''")}') { Remove-Item -LiteralPath '${dest.replace(/'/g, "''")}' -Recurse -Force }; Move-Item -LiteralPath $d.FullName -Destination '${dest.replace(/'/g, "''")}'; Remove-Item -LiteralPath '${tmp.replace(/'/g, "''")}' -Recurse -Force`;
  const r = run("powershell", ["-NoProfile", "-Command", ps]);
  if (r.code !== 0 || !exists(PRIV_NODE)) die(`解压内置 Node 失败：${(r.err || r.out).split("\n").slice(-2).join(" | ")}`);
  log(`   已安装内置 Node ${run(PRIV_NODE, ["-v"]).out} → ${PRIV_NODE}（不影响系统里已有的 Node）`);
}
// Download the official Node 22 zip (nodejs.org, then the npmmirror mirror) into ~/.cc-connect/downloads; sha256 must match.
async function downloadNode() {
  const name = path.basename(NODE_DL);
  const urls = [NODE_DL, `https://npmmirror.com/mirrors/node/v22.23.5/${name}`];
  const dir = path.join(ROOT, "downloads");
  const dst = path.join(dir, name);
  if (exists(dst) && sha256(fs.readFileSync(dst)) === NODE_ZIP_SHA256[name]) return dst;
  fs.mkdirSync(dir, { recursive: true });
  for (const u of urls) {
    try {
      log(`   下载 ${u}`);
      const res = await fetch(u); if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (sha256(buf) !== NODE_ZIP_SHA256[name]) throw new Error("sha256 不匹配");
      fs.writeFileSync(dst, buf); return dst;
    } catch (e) { log(`   失败：${e.message}`); }
  }
  return null;
}

// Before creating a NEW bot, make sure the user does not already have one they could reuse.
// Feishu offers no API to list a user's apps (and never returns App Secret via API), so the user has to look at
// their own app list in the developer console — we open it in their browser and ask Yes/No in a dialog.
function confirmCreateNewBot() {
  step("4a", "检查你的飞书账号里是否已有可用的机器人");
  openFile("https://open.feishu.cn/app?lang=zh-CN");
  log("   已在浏览器打开飞书开放平台「应用列表」。请看一眼：里面有没有可以直接给 cc-connect 用的机器人？");
  log("   （之前装过 cc-connect 的话，那个机器人就在列表里，直接复用即可，不必再建）");
  const ans = askYesNo("cc-connect 安装",
    "你的飞书账号里是否已经有可以用的机器人？\n\n浏览器里已打开你的应用列表，不确定就先看一眼。\n\n「是」→ 复制那个应用的 App ID 和 App Secret（凭证与基础信息），交给 Claude Code 用 --app 绑定，不会新建\n「否」→ 扫码新建一个只属于你的机器人");
  if (ans === true) {
    exitWith("检测到你已经有可用的机器人，安装器停在这里，不会新建。\n\n" +
      "请打开 开放平台 → 该应用 → 凭证与基础信息，复制 App ID 和 App Secret，交给 Claude Code，然后运行：\n\n" +
      "    node install.mjs --app <app_id>:<app_secret>\n\n" +
      "（如果那个机器人是手动建的经典应用，请确认它已启用机器人能力、订阅了「接收消息」事件并已发布版本）", 2);
  }
  if (ans === null) log("   （无法弹窗询问，按“没有”处理，继续扫码；如需绑定已有机器人请用 --app）");
  else log("   你选择了“没有”，继续扫码新建");
}

async function runSetup() {
  log("   马上会弹出二维码图片，请用【手机飞书】扫一扫，确认创建你自己的机器人。");
  notify("cc-connect 安装", `请用手机飞书扫描弹出的二维码图片，创建你自己的机器人。\n没看到图片就打开：${QR_PNG}`);
  if (exists(QR_PNG)) fs.unlinkSync(QR_PNG);
  const child = spawn(EXE, ["feishu", "setup", "--project", "home", "--qr-image", QR_PNG, "--timeout", String(TIMEOUT)], { cwd: HOME, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  let out = "", err = "";
  child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (err += d));
  const onSig = () => { try { child.kill(); } catch {} die("已中断。重新运行 node install.mjs 会从断点继续。", 130); };
  process.on("SIGINT", onSig); process.on("SIGTERM", onSig);
  for (let i = 0; i < 60 && child.exitCode === null; i++) { // open the QR as soon as cc-connect has written it
    if (exists(QR_PNG) && fs.statSync(QR_PNG).size > 0) { openFile(QR_PNG); log(`   二维码已打开：${QR_PNG}`); break; }
    await sleep(500);
  }
  const code = await new Promise((r) => child.on("exit", r));
  process.off("SIGINT", onSig); process.off("SIGTERM", onSig);
  const text = out.split("\n").filter((l) => !/^\s*[█▀▄\s]*\s*$/.test(l) || !/[█▀▄]/.test(l)).join("\n");
  if (code !== 0) {
    log(text.split("\n").slice(-12).join("\n"));
    die(`创建应用失败：${err || text.slice(-400)}\n备选：到 https://open.feishu.cn/app 手动创建企业自建应用（启用机器人能力，事件订阅选"使用长连接接收事件"），\n      然后运行  ${EXE} feishu bind --app <app_id>:<app_secret>  再重新运行本安装器。`);
  }
  const cfg = readCfg(); const appId = cfgValue(cfg, "app_id"), appSecret = cfgValue(cfg, "app_secret");
  if (!appId || !appSecret) die("扫码流程结束了，但配置里没有 app_id/app_secret。请查看上面的输出。");
  log(`   ✅ 应用已创建：${appId}`);
  return { appId, appSecret };
}

// Which bot do these credentials belong to? (tenant token + bot/v3/info; never prints the secret)
async function botInfo(appId, appSecret) {
  try {
    const base = "https://open.feishu.cn/open-apis";
    const t = await (await fetch(`${base}/auth/v3/tenant_access_token/internal`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ app_id: appId, app_secret: appSecret }) })).json();
    if (t.code !== 0) return { error: `${t.code} ${t.msg}` };
    const b = await (await fetch(`${base}/bot/v3/info`, { headers: { authorization: `Bearer ${t.tenant_access_token}` } })).json();
    if (b.code !== 0) return { error: `${b.code} ${b.msg}` };
    return { name: b.bot?.app_name || "?", openId: b.bot?.open_id || "?" };
  } catch (e) { return { error: e.message }; }
}
function describeBot(appId, appSecret) {
  return botInfo(appId, appSecret).then((i) => {
    if (i.error) { log(`   ⚠️ 凭证校验未通过（${i.error}）：这个机器人现在不可用，后面飞书连接可能失败`); return false; }
    log(`   机器人「${i.name}」（${appId}）`); return true;
  });
}

// Bind an existing bot: no QR, no new app. cc-connect verifies the credentials against Feishu before writing them.
function bindExisting(appArg) {
  const m = appArg.match(/^([^:\s]+):([^:\s]+)$/);
  if (!m) die("--app 格式应为 app_id:app_secret（开放平台 → 该应用 → 凭证与基础信息）");
  const r = run(EXE, ["feishu", "bind", "--project", "home", "--app", appArg], { cwd: HOME });
  const text = (r.out + "\n" + r.err).split(m[1]).join(m[1].slice(0, 8) + "…").split(m[2]).join("***");
  if (r.code !== 0) die(`绑定失败：${text.split("\n").filter((l) => l.trim()).slice(-3).join(" | ")}\n请核对 App ID / App Secret 后重新运行；想新建机器人就去掉 --app 运行（扫码）。`);
  const cfg = readCfg(); const appId = cfgValue(cfg, "app_id"), appSecret = cfgValue(cfg, "app_secret");
  if (!appId || !appSecret) die("绑定流程结束了，但配置里没有 app_id/app_secret。");
  log(`   ✅ 凭证有效，已绑定 ${appId.slice(0, 8)}…`);
  return { appId, appSecret };
}

function ensureDaemon() {
  const st = run(EXE, ["daemon", "status"]);
  if (!/Installed\s*:/i.test(st.out + st.err)) {
    const r = run(EXE, ["daemon", "install"]);
    log("   " + (r.out || r.err || "已安装").split("\n").slice(-2).join("\n   "));
  } else log("   计划任务已存在");
  const r = run(EXE, ["daemon", "restart"]);
  log("   " + (r.out || r.err).split("\n").slice(-1).join(""));
}

async function waitReady(offset, ms = 60000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const tail = logTail(CC_LOG, offset);
    if (/platform ready/.test(tail)) return true;
    await sleep(1000);
  }
  return false;
}
function printLogProblems(offset) {
  const lines = logTail(CC_LOG, offset).split("\n").filter((l) => /level=(ERROR|WARN)/.test(l) && !/allow_from is not set|partial readiness|slow agent send/.test(l));
  if (lines.length) log("   日志里的错误/警告：\n   " + lines.slice(-6).map((l) => l.replace(/^time=\S+\s+/, "").slice(0, 220)).join("\n   "));
}

async function captureOwner(offsetCc, offsetPr) {
  log("");
  log("   ┌─────────────────────────────────────────────────────────────┐");
  log("   │  请现在打开飞书，找到刚创建的机器人，给它发送：                │");
  log("   │      /whoami                                                 │");
  log("   │  找不到机器人时：在飞书搜索应用名，或开放平台 → 机器人 → 发消息  │");
  log("   └─────────────────────────────────────────────────────────────┘");
  notify("cc-connect 安装", `请在飞书里向你的机器人发送：/whoami\n安装器正在等待（最多 ${Math.round(TIMEOUT / 60)} 分钟）。`);
  const t0 = Date.now();
  while (Date.now() - t0 < TIMEOUT * 1000) {
    const cc = logTail(CC_LOG, offsetCc), pr = logTail(PROG_LOG, offsetPr);
    // progress-reporter.mjs logs userId before any API call (also for slash commands); cc-connect's own log has the
    // audit line `audit: command_executed user_id=ou_… command=whoami` (INFO) and the session key (DEBUG)
    const m = pr.match(/"userId":"(ou_[a-z0-9]+)"/i) || cc.match(/\buser_id=(ou_[a-z0-9]+)/i) || cc.match(/session=feishu:oc_[a-z0-9]+:(ou_[a-z0-9]+)/i) || cc.match(/\buser=(ou_[a-z0-9]+)/i);
    if (m) return m[1];
    await sleep(1000);
  }
  return null;
}

async function finalize({ appId, appSecret, owner }) {
  writeConfig(renderConfig({ appId, appSecret, owner }));
  const off = logSize(CC_LOG);
  run(EXE, ["daemon", "restart"]);
  const ready = await waitReady(off);
  if (!ready) printLogProblems(off);
  step(7, "完成");
  const st = run(EXE, ["daemon", "status"]);
  log(`   服务状态：${st.code === 0 ? st.out.replace(/\s+/g, " ") : "未知（运行 cc-connect daemon status 查看）"}`);
  log(`   允许使用：${owner}（只有这个人发给机器人的消息会被处理）`);
  log(`   工作目录：${HOME}    审批模式：${MODE}${MODE === "yolo" ? "（工具调用自动放行）" : "（每次工具调用在飞书里询问）"}`);
  log(ready ? "   ✅ 飞书连接已就绪，现在可以直接在飞书里对机器人说话了。" : "   ⚠️ 还没在日志里看到 platform ready，稍后运行 cc-connect daemon status 检查。");
  log("");
  log("   飞书里常用命令：/dir <路径> 切换工作目录 · /new 新会话 · /mode 切换审批模式 · /help 全部命令");
  log("   以后改配置：编辑 " + CONFIG + " 然后 cc-connect daemon restart");
}

function dryRun() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-connect-feishu-dryrun-"));
  const a = path.join(dir, "config.phaseA.toml"), b = path.join(dir, "config.phaseB.toml");
  const cfgA = renderConfig({ dataDir: path.join(dir, "data") });
  const cfgB = renderConfig({ appId: "cli_example", appSecret: "secret_example", owner: "ou_example", dataDir: path.join(dir, "data") });
  fs.writeFileSync(a, cfgA); fs.writeFileSync(b, cfgB);
  const leftovers = (cfgA + cfgB).match(/\{\{[A-Z_]+\}\}/g) || [];
  const need = ["[[projects]]", "[projects.agent.options]", "work_dir = '", "[[hooks]]", "enable_feishu_card = true"];
  const missing = need.filter((k) => !cfgB.includes(k));
  const bundled = exists(path.join(BUNDLE, "bin", "cc-connect.exe"));
  const missingFiles = REPORTER_FILES.concat("config.template.toml").filter((f) => !exists(path.join(BUNDLE, f)));
  log("");
  const cur = readCfg(); const curId = cfgValue(cur, "app_id");
  const route = APP_ARG ? "绑定已有机器人（--app）" : curId ? `沿用本机已有机器人凭证 ${curId}（不重复创建）` : NEW_BOT ? "扫码新建机器人（--new-bot，跳过“是否已有”询问）" : "先弹窗确认你是否已有可用机器人（有 → 打开控制台复制凭证用 --app）→ 否则扫码新建";
  log(`   将安装 ${EXE}（分发包${bundled ? "内含" : "未含，会在线下载"}）→ 部署 ${REPORTER_FILES.join(" / ")} 到 ${ROOT}`);
  log(`   → 机器人来源：${route} → daemon install/restart → 等你发 /whoami → 写 allow_from → daemon restart`);
  const zip = findNodeZip();
  log(`   内置 Node：${exists(PRIV_NODE) ? `已就绪 ${run(PRIV_NODE, ["-v"]).out}` : zip ? `将解压 ${path.basename(zip)} 到 ${path.join(ROOT, "node")}（不影响系统 Node）` : `分发包内没有，将从 nodejs.org 下载官方 v22.23.5（sha256 校验）到 ${path.join(ROOT, "node")}`}`);
  log(`   已渲染示例配置：${a}`);
  log(`                   ${b}`);
  log(`   自检：占位符残留 ${leftovers.length} · 关键段落缺失 ${missing.length} · 分发包缺文件 ${missingFiles.length}`);
  if (leftovers.length || missing.length || missingFiles.length) log(`   ${[...leftovers, ...missing, ...missingFiles].join(", ")}`);
  // Real parse check through cc-connect's own config loader: bind mode with fake credentials loads the config and
  // resolves project "home" first, then fails at the Feishu credential check — before anything is written.
  if (exists(EXE)) {
    const r = run(EXE, ["feishu", "setup", "--config", b, "--project", "home", "--app", "cli_example:secret_example"]);
    const ok = r.code !== 0 && /validation failed/.test(r.err + r.out);
    log(`   TOML 解析（用 cc-connect 自己的加载器）：${ok ? "OK（假凭证在飞书校验处按预期失败，未写任何文件）" : "未能确认：" + (r.err || r.out).split("\n")[0]}`);
  }
}

async function main() {
  log("cc-connect 飞书遥控 Claude Code — 安装器");
  log(`分发包：${BUNDLE}`);
  step(1, "环境检查"); prechecks();
  if (DRY) { dryRun(); return; }
  step(2, "安装 cc-connect"); await ensureBinary();
  step(3, "部署状态卡组件"); deployReporter();
  log("   内置 Node："); await ensureNode();
  let cfg = readCfg();
  let appId = cfgValue(cfg, "app_id"), appSecret = cfgValue(cfg, "app_secret"), owner = cfgValue(cfg, "allow_from");
  if (APP_ARG) {
    writeConfig(renderConfig());
    step(4, "绑定已有飞书机器人（不新建）");
    ({ appId, appSecret } = bindExisting(APP_ARG));
    await describeBot(appId, appSecret);
  } else if (!appId || !appSecret) {
    writeConfig(renderConfig());
    if (!NEW_BOT) confirmCreateNewBot();
    step(4, "创建飞书应用（扫码）");
    ({ appId, appSecret } = await runSetup());
    await describeBot(appId, appSecret);
  } else {
    step(4, "检测到本机已有机器人凭证，沿用（不会重复创建）");
    await describeBot(appId, appSecret);
  }
  if (!owner || !/^ou_/.test(owner)) {
    writeConfig(renderConfig({ appId, appSecret })); // allow_from still empty here: only until your /whoami arrives
    step(5, "安装常驻服务"); ensureDaemon();
    const o1 = logSize(CC_LOG), o2 = logSize(PROG_LOG);
    if (!(await waitReady(o1, 45000))) { log("   ⚠️ 服务还没就绪，仍继续等待消息…"); printLogProblems(o1); }
    step(6, "锁定只有你能使用（取你的 open_id）");
    owner = await captureOwner(o1, o2);
    if (!owner) die("没有等到你的消息。请重新运行 node install.mjs（已完成的步骤会自动跳过）。");
    log(`   ✅ 你的 open_id：${owner}`);
  } else log(`\n   已锁定使用者 ${owner}`);
  await finalize({ appId, appSecret, owner });
}

main().catch((e) => die(e?.stack || String(e)));
