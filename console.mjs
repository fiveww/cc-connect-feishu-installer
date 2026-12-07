#!/usr/bin/env node
// console.mjs — 让 Claude Code 替你查看飞书开放平台里已有的机器人，并自动取用它的凭证（不用手动复制 Secret）。
//
//   node console.mjs list            打开开放平台的应用列表（首次需在弹出的浏览器窗口里用手机飞书扫码登录，之后免登录），
//                                    输出你账号下"已启用"的应用 JSON：[{ app_id, name, owner, status, latest }]
//   node console.mjs use <app_id>    打开该应用的凭证页，读出 App ID / App Secret，写入 ~/.cc-connect/pending-app.json
//                                    （Secret 不打印、不经过聊天），然后 Claude Code 运行：node install.mjs --app-pending
//   node console.mjs logout          删除登录态（就是删掉专用浏览器 profile ~/.cc-connect/console-profile）
//
// 退出码：0 成功 · 1 一般错误 · 2 登录超时 · 3 环境不支持（没有 Chrome/Edge，或 Node < 22）· 4 页面结构变了/没权限
// 需要 Node.js ≥ 22（用到全局 WebSocket）；退出码 3 时由 Claude Code 改走"让用户提供 App ID/Secret"的备用路径。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

const HOME = os.homedir();
const ROOT = path.join(HOME, ".cc-connect");
const PROFILE = process.env.CC_CONSOLE_PROFILE || path.join(ROOT, "console-profile");   // dedicated browser profile (keeps the login)
const PENDING = path.join(ROOT, "pending-app.json");
const LIST_URL = "https://open.feishu.cn/app?lang=zh-CN";
const MARK = "--cc-connect-console-";          // marker on our browser's command line: only these processes are ever killed
const TAG = MARK + process.pid;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [cmd, arg] = process.argv.slice(2);

function cleanup() {
  if (process.platform !== "win32") return;
  spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
    `Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'chrome.exe' -or $_.Name -eq 'msedge.exe') -and $_.CommandLine -like '*${MARK}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`], { stdio: "ignore" });
}
function die(msg, code = 1) { console.error(`\n❌ ${msg}`); process.exit(code); }
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => process.exit(130));
process.on("exit", cleanup);

function findBrowser() {
  const cands = [
    [process.env.PROGRAMFILES, "Google", "Chrome", "Application", "chrome.exe"],
    [process.env["PROGRAMFILES(X86)"], "Google", "Chrome", "Application", "chrome.exe"],
    [process.env.LOCALAPPDATA, "Google", "Chrome", "Application", "chrome.exe"],
    [process.env["PROGRAMFILES(X86)"], "Microsoft", "Edge", "Application", "msedge.exe"],
    [process.env.PROGRAMFILES, "Microsoft", "Edge", "Application", "msedge.exe"],
  ].filter((c) => c[0]).map((c) => path.join(...c));
  return cands.find((p) => fs.existsSync(p));
}

// ── minimal CDP client ──────────────────────────────────────────────────────────────────────
let cdp = null;
async function connect(port) {
  for (const host of ["127.0.0.1", "[::1]"]) {          // Chrome binds the DevTools port on IPv4 OR IPv6 loopback, varies by mode
    try {
      const list = await (await fetch(`http://${host}:${port}/json`)).json();
      const page = list.find((t) => t.type === "page" && /feishu\.cn/.test(t.url)) || list.find((t) => t.type === "page");
      if (!page) continue;
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("ws error")); });
      let seq = 0; const pending = new Map();
      ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result); } };
      const send = (method, params = {}) => new Promise((res, rej) => { const id = ++seq; pending.set(id, { res, rej }); ws.send(JSON.stringify({ id, method, params })); });
      return { host, send, close: () => ws.close() };
    } catch { /* next host */ }
  }
  return null;
}
async function evaluate(expression) {
  const r = await cdp.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description || r.exceptionDetails.text || "").slice(0, 300));
  return r.result?.value;
}
const nav = (url) => cdp.send("Page.navigate", { url });

async function launch(url) {
  cleanup();                                             // leftovers from a previous run
  const browser = findBrowser();
  if (!browser) die("没有找到 Chrome 或 Edge 浏览器，无法自动读取开放平台。", 3);
  fs.mkdirSync(PROFILE, { recursive: true });
  const port = 9400 + Math.floor(Math.random() * 400);
  spawn(browser, [`--remote-debugging-port=${port}`, `--user-data-dir=${PROFILE}`, "--window-size=1200,900", "--new-window",
    "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-component-update", "--disable-background-networking",
    TAG, url], { detached: true, stdio: "ignore" }).unref();
  for (let i = 0; i < 80 && !cdp; i++) { cdp = await connect(port).catch(() => null); if (!cdp) await sleep(250); }
  if (!cdp) die("浏览器启动失败（DevTools 端口没有就绪）。", 3);
  await cdp.send("Page.enable"); await cdp.send("Runtime.enable");
}

async function waitForLogin(maxSec = 300) {
  const t0 = Date.now();
  console.log("   如果弹出的浏览器窗口显示登录页，请用【手机飞书】扫码登录开放平台（登录态会保留，下次免扫）…");
  while (Date.now() - t0 < maxSec * 1000) {
    const st = await evaluate("JSON.stringify({host: location.hostname, path: location.pathname, ok: !!document.querySelector('tr.app-table__row, .data-test__create-app-button, .auth-info__secret')})").catch(() => null);
    if (st) { const s = JSON.parse(st); if (s.host === "open.feishu.cn" && s.path.startsWith("/app") && s.ok) return; }
    await sleep(1500);
  }
  die("等待登录超时，请重新运行。", 2);
}

// The app list is a table: tr.app-table__row[data-row-key=<app_id>], cells = 图标 | 名称 | 所有者 | 我的角色 | 状态 | 最新动态
async function listApps() {
  await nav(LIST_URL); await sleep(3000); await waitForLogin();
  const raw = await evaluate(`(() => JSON.stringify([...document.querySelectorAll('tr.app-table__row')].map((tr) => {
    const c = [...tr.querySelectorAll('td')].map((td) => (td.innerText || '').replace(/\\s+/g, ' ').trim());
    return { app_id: tr.getAttribute('data-row-key') || '', name: c[1] || '', owner: c[2] || '', role: c[3] || '', status: c[4] || '', latest: c[5] || '' };
  })))()`);
  return JSON.parse(raw).filter((a) => a.app_id);
}

// The App Secret field (.auth-info__secret) shows ∗∗∗∗ with icons: CopyOutlined, VisibleOutlined (reveal) and
// RefreshOutlined (RESET — must never be clicked). Clicking the eye puts the secret into span.secret-code__code.
const REVEAL = `(() => {
  const box = document.querySelector('.auth-info__secret');
  if (!box) return JSON.stringify({ error: 'no .auth-info__secret' });
  const eye = box.querySelector('svg[data-icon="VisibleOutlined"]');
  if (eye) { const t = eye.closest('button') || eye.closest('span') || eye; t.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); t.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); t.click(); }
  return new Promise((resolve) => setTimeout(() => {
    const code = ((box.querySelector('.secret-code__code') || {}).textContent || '').trim();
    const id = (location.pathname.match(/cli_[a-z0-9]+/i) || [])[0] || '';
    const name = (document.title.split(' - ')[1] || '').trim();   // title = "凭证与基础信息 - <应用名> - 开发者后台"
    resolve(JSON.stringify({ app_id: id, app_secret: code, name }));
  }, 1200));
})()`;

async function main() {
  if (typeof WebSocket === "undefined") die(`需要 Node.js ≥ 22（当前 ${process.version}）才能自动读取开放平台。`, 3);
  if (cmd === "logout") { cleanup(); fs.rmSync(PROFILE, { recursive: true, force: true }); console.log("已删除开放平台登录态。"); return; }
  if (cmd === "list") {
    await launch(LIST_URL);
    const apps = await listApps();
    const usable = apps.filter((a) => a.status === "已启用");
    console.log(JSON.stringify(usable, null, 2));
    if (!usable.length) console.error("   （你的账号下没有“已启用”的应用）");
    return;
  }
  if (cmd === "use" && /^cli_[a-z0-9]+$/i.test(arg || "")) {
    await launch(`https://open.feishu.cn/app/${arg}/baseinfo`);
    await waitForLogin();
    const cred = JSON.parse(await evaluate(REVEAL));
    if (!cred.app_secret || !/^[A-Za-z0-9]{20,40}$/.test(cred.app_secret)) die(`没有读到应用 ${arg} 的 App Secret（页面结构可能变了，或你没有该应用的权限）。`, 4);
    if (cred.app_id.toLowerCase() !== arg.toLowerCase()) die(`页面打开的是 ${cred.app_id || "(未知)"}，不是 ${arg}。`, 4);
    fs.mkdirSync(ROOT, { recursive: true });
    fs.writeFileSync(PENDING, JSON.stringify({ app_id: cred.app_id, app_secret: cred.app_secret, name: cred.name, obtained_at: new Date().toISOString() }));
    console.log(`已取得机器人「${cred.name || arg}」的凭证，写入 ${PENDING}（Secret 不显示）。下一步：node install.mjs --app-pending`);
    return;
  }
  console.log("用法: node console.mjs list | use <app_id> | logout");
}
main().then(() => { cdp?.close(); process.exit(0); }).catch((e) => die(e?.message || String(e)));   // exit explicitly: the CDP socket would keep Node alive
