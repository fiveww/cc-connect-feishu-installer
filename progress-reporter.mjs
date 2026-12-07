// Persistent status bar for cc-connect (Feishu): ONE pinned card per chat, edited in place.
//   ⏳ 任务中 · 1m20s · 8 次工具   (header shows in the pinned bar; body has details)
//   🟢 空闲 · 上次任务 3m21s       (after each task)
// Body always shows: work directory, model + effort, context usage; during a task also the
// task, per-task tokens (out/in/cw/cr), latest tool call and the model's latest sentence.
// Commands: start (message.received hook), stop [done|cancel|error] (other hooks), refresh.
// Sources: Claude Code transcript entries (cwd, effort, message.model, message.usage),
// ~/.claude/settings.json for the context window ("glm-5.4[1M]" -> 1,000,000).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sendCardGetChat, patchCard, compact } from "./feishu-api.mjs";

const ROOT = path.join(os.homedir(), ".cc-connect");
const STATE_DIR = path.join(ROOT, "data", "progress");
const LOG = path.join(ROOT, "logs", "progress.log");
const PROJECTS_DIR = path.join(os.homedir(), ".claude", "projects"); // one subdir per cwd slug; /dir may move the session anywhere
const PROJECT = process.env.CC_HOOK_PROJECT || "home";
const dirOverride = () => { try { return readJson(path.join(ROOT, "data", "projects", `${PROJECT}.state.json`))?.work_dir_override || ""; } catch { return ""; } };
const settings = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, "progress.settings.json"), "utf8")); } catch { return {}; } })();
const INTERVAL_SEC = Number(settings.intervalSec || 60);
const HEARTBEAT_SEC = Number(settings.heartbeatSec || 2);
const MAX_MIN = Number(settings.maxMinutes || 120);
const CHUNK = 3_000_000;
const claudeSettings = (() => { try { return JSON.parse(fs.readFileSync(path.join(os.homedir(), ".claude", "settings.json"), "utf8")); } catch { return {}; } })();
const MODEL_SETTING = claudeSettings?.env?.ANTHROPIC_MODEL || "";
const CONTEXT_WINDOW = (() => { const m = /\[(\d+)M\]/i.exec(MODEL_SETTING); return m ? Number(m[1]) * 1_000_000 : 200_000; })();
const DEFAULT_WORK_DIR = (() => { try { return fs.readFileSync(path.join(ROOT, "config.toml"), "utf8").match(/^work_dir\s*=\s*'([^']+)'/m)?.[1] || ""; } catch { return ""; } })();

const log = (...a) => { try { fs.appendFileSync(LOG, `${new Date().toISOString()} ${a.join(" ")}\n`); } catch {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = (s) => s.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
const fmt = (ms) => { const s = Math.floor(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`; };
const hhmm = (ts) => new Date(ts).toTimeString().slice(0, 5);
const kfmt = (n) => n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "")}k` : String(n ?? 0);
const statePath = (k) => path.join(STATE_DIR, key(k) + ".json");
const stopPath = (k) => path.join(STATE_DIR, key(k) + ".stop");
const statusPath = (k) => path.join(STATE_DIR, key(k) + ".status.json");
fs.mkdirSync(STATE_DIR, { recursive: true });
fs.mkdirSync(path.dirname(LOG), { recursive: true });
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, "utf8")); } catch { return null; } };
const writeJson = (p, o) => fs.writeFileSync(p, JSON.stringify(o));

function summarizeTool(name, input) {
  input = input || {};
  if (name === "Bash") return `Bash · ${input.description || String(input.command || "").slice(0, 70)}`;
  if (["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"].includes(name)) return `${name} · ${path.basename(String(input.file_path || input.notebook_path || ""))}`;
  if (["Glob", "Grep"].includes(name)) return `${name} · ${input.pattern || ""}`;
  if (name === "WebSearch") return `WebSearch · ${input.query || ""}`;
  if (name === "Task" || name === "Agent") return `Task · ${input.description || ""}`;
  return `${name} · ${JSON.stringify(input).slice(0, 60)}`;
}

// The active transcript is the one whose USER message text contains the Feishu message.
// Searched across every project dir (~/.claude/projects/*/): a /dir change moves the session.
function findTranscript(content, sinceMs) {
  const needle = (content || "").trim().slice(0, 30);
  if (!needle || !fs.existsSync(PROJECTS_DIR)) return null;
  const files = [];
  for (const d of fs.readdirSync(PROJECTS_DIR)) {
    const dir = path.join(PROJECTS_DIR, d);
    let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (!ent.isFile() || !ent.name.endsWith(".jsonl")) continue;
      const p = path.join(dir, ent.name);
      let m; try { m = fs.statSync(p).mtimeMs; } catch { continue; }
      if (m >= sinceMs - 30_000) files.push({ p, m });
    }
  }
  files.sort((a, b) => b.m - a.m);
  const candidates = files;
  for (const x of candidates) {
    const p = x.p;
    let raw; try { raw = fs.readFileSync(p, "utf8"); } catch { continue; }
    if (!raw.includes(needle)) continue;
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if (e.type !== "user" || !e.message) continue;
      const c = e.message.content;
      const text = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b && b.type === "text").map((b) => b.text || "").join("\n") : "";
      if (text.includes(needle)) return p;
    }
  }
  return null;
}

function newProgress() {
  return { toolCount: 0, lastTool: "", lastText: "", inTok: 0, outTok: 0, cw: 0, cr: 0, lastEventAt: 0, turnEndedAt: 0, cwd: "", model: "", effort: "", ctxTokens: 0 };
}
// Incremental transcript reader: parses only bytes appended since the previous call.
function readProgress(state) {
  const p = state.progress ||= newProgress();
  if (!state.transcript || !fs.existsSync(state.transcript)) return p;
  const size = fs.statSync(state.transcript).size;
  let offset = state.offset ?? 0;
  if (size <= offset) return p;
  if (size - offset > CHUNK) offset = size - CHUNK;
  const len = size - offset; const buf = Buffer.alloc(len);
  const fd = fs.openSync(state.transcript, "r"); fs.readSync(fd, buf, 0, len, offset); fs.closeSync(fd);
  const text = buf.toString("utf8"); const cut = text.lastIndexOf("\n");
  if (cut < 0) return p;
  state.offset = offset + Buffer.byteLength(text.slice(0, cut + 1));
  for (const line of text.slice(0, cut).split("\n")) {
    if (!line.trim()) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    const ts = Date.parse(e.timestamp || ""); if (ts && ts < state.startedAt - 2000) continue;
    if (ts) p.lastEventAt = Math.max(p.lastEventAt, ts);
    if (e.cwd) p.cwd = e.cwd;
    if (e.effort) p.effort = e.effort;
    const msg = e.message; if (!msg) continue;
    if (e.type === "assistant" && Array.isArray(msg.content)) {
      if (msg.model) p.model = msg.model;
      const u = msg.usage;
      if (u) {
        p.inTok += u.input_tokens || 0; p.outTok += u.output_tokens || 0;
        p.cw += u.cache_creation_input_tokens || 0; p.cr += u.cache_read_input_tokens || 0;
        p.ctxTokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0); // prompt size of the latest call
      }
      let hasToolUse = false;
      for (const b of msg.content) {
        if (b.type === "tool_use") { hasToolUse = true; p.toolCount++; p.lastTool = summarizeTool(b.name, b.input); }
        else if (b.type === "text" && b.text && b.text.trim()) p.lastText = b.text.trim().replace(/\s+/g, " ");
      }
      p.turnEndedAt = (!hasToolUse && msg.stop_reason === "end_turn" && ts) ? ts : 0;
    }
  }
  return p;
}

// ── card shapes (compact: no header block, one narrow text element, few short lines) ───
const modelLabel = (p) => `${p.model || MODEL_SETTING.replace(/\[.*\]/, "") || "?"}${/\[\d+M\]/i.test(MODEL_SETTING) ? " " + MODEL_SETTING.match(/\[\d+M\]/i)[0].toUpperCase() : ""}${p.effort ? ` · effort:${p.effort}` : ""}`;
const ctxPct = (p) => p.ctxTokens ? Math.max(1, Math.round((p.ctxTokens / CONTEXT_WINDOW) * 100)) : 0;
const envLine = (p) => `${modelLabel(p)} · ctx ${ctxPct(p)}%`;
// Directory shown on the card: cc-connect's /dir override wins (/dir starts the next session
// there anyway), else the session's own cwd, else the configured work_dir.
const dirLine = (p) => `目录 ${dirOverride() || p.cwd || DEFAULT_WORK_DIR || "-"}`;
const runningCard = (state, prog) => {
  const el = Date.now() - state.startedAt;
  const lines = [`**⏳ ${fmt(el)} · ${prog.toolCount} 次工具**  ${envLine(prog)}`, dirLine(prog)];
  if (prog.lastTool) lines.push(`最近：${prog.lastTool}`);
  if (prog.lastText) lines.push(`> ${prog.lastText.slice(0, 60)}${prog.lastText.length > 60 ? "…" : ""}`);
  if (!prog.toolCount && !prog.lastText) lines.push("正在启动…");
  return compact(lines);
};
const idleCard = (last, why = "done") => {
  const prog = { ...newProgress(), ...(last?.env || {}) };
  const head = !last?.content ? "🟢 空闲 · 等待任务"
    : why === "error" ? `🔴 上次任务出错 · ${fmt(last.elapsedMs || 0)} · ${last.toolCount ?? 0} 次工具`
    : why === "cancel" ? `⏹ 上次任务已取消 · ${fmt(last.elapsedMs || 0)} · ${last.toolCount ?? 0} 次工具`
    : `🟢 空闲 · 上次任务 ${fmt(last.elapsedMs || 0)} · ${last.toolCount ?? 0} 次工具 · ${last.finishedAt ? hhmm(last.finishedAt) : ""}`;
  return compact([head, envLine(prog), dirLine(prog)]);
};
const envOf = (p) => ({ cwd: dirOverride() || p.cwd, model: p.model, effort: p.effort, ctxTokens: p.ctxTokens });

// ── cards per task (option B, revised): ─────────────────────────────────────────────
// start : shrink the previous bottom 🟢 card to one line (history), then send a NEW ⏳ card
//         below the user's message and patch that one live.
// end   : ⏳ card -> one-line ✅ history; send a fresh full 🟢 card at the bottom.
async function startCards(sessionKey, userId, running) {
  const sp = statusPath(sessionKey);
  const st = readJson(sp) || {};
  if (st.messageId && st.last) {
    try { await patchCard(st.messageId, compact([idleCard(st.last, st.last.why || "done").elements[0].text.content.split("\n")[0]])); } catch (e) { log("old bottom card shrink skipped:", e.message); }
  }
  const sent = await sendCardGetChat(userId, running);
  log("running card sent", sent.messageId);
  return sent; // { messageId, chatId } of the running card
}
async function recreateRunning(state, sessionKey, userId, running) {
  const sent = await sendCardGetChat(userId, running);
  state.runningMessageId = sent.messageId; state.chatId = sent.chatId; writeJson(statePath(sessionKey), state);
  log("running card recreated", sent.messageId);
  return sent;
}
const historyCard = (state, prog, why) => {
  const el = Date.now() - state.startedAt;
  const mark = why === "error" ? "⚠ 出错" : why === "cancel" ? "⏹ 已取消" : "✅ 完成";
  return compact([`${mark} · ${fmt(el)} · ${prog.toolCount} 次工具`]);
};
function saveLast(sessionKey, state, prog, why) {
  const sp = statusPath(sessionKey); const st = readJson(sp) || {};
  st.last = { content: state.content, elapsedMs: Date.now() - state.startedAt, toolCount: prog.toolCount, finishedAt: Date.now(), why, env: envOf(prog) };
  writeJson(sp, st);
}

// A slash command is answered by cc-connect itself (no agent turn, no message.sent hook).
// Keep the status bar at the bottom: shrink the previous bottom card and send a fresh one
// below the command's reply, reflecting any state the command changed (e.g. /dir).
async function commandRefresh(sessionKey, userId, content) {
  const st = readJson(statePath(sessionKey));
  if (st && !st.done && Date.now() - st.startedAt < MAX_MIN * 60_000) { log(`command ${content}: a turn is active, left to the stop hook`); return; }
  await sleep(2500); // let cc-connect process the command and deliver its reply first
  const status = readJson(statusPath(sessionKey)) || {};
  const last = status.last || null;
  const cardObj = idleCard(last, last?.why || "done"); // dirLine() re-reads the /dir override
  if (status.messageId && last) { try { await patchCard(status.messageId, compact([idleCard(last, last.why || "done").elements[0].text.content.split("\n")[0]])); } catch (e) { log(`command ${content}: shrink skipped`, e.message); } }
  try {
    const sent = await sendCardGetChat(userId, cardObj);
    status.messageId = sent.messageId; status.chatId = sent.chatId; writeJson(statusPath(sessionKey), status);
    log(`command ${content}: bottom card refreshed`, sent.messageId);
  } catch (e) { log(`command ${content}: refresh failed`, e.message); }
}

async function start() {
  const userId = process.env.CC_HOOK_USER_ID, sessionKey = process.env.CC_HOOK_SESSION_KEY || userId;
  const content = (process.env.CC_HOOK_CONTENT || "").trim().replace(/\s+/g, " ").slice(0, 60);
  log("start", JSON.stringify({ userId, sessionKey, content, intervalSec: INTERVAL_SEC }));
  if (!userId || !content) { log("start: missing user/content, exit"); return; }
  if (content.startsWith("/")) { await commandRefresh(sessionKey, userId, content); return; }
  const sp = statePath(sessionKey), xp = stopPath(sessionKey);
  try { if (fs.existsSync(xp)) fs.unlinkSync(xp); } catch {}
  const state = { startedAt: Date.now(), userId, sessionKey, content, transcript: null };
  const prog0 = readProgress(state); Object.assign(prog0, readJson(statusPath(sessionKey))?.last?.env || {}); // keep last known dir/model until the transcript speaks
  try { const sent = await startCards(sessionKey, userId, runningCard(state, prog0)); state.runningMessageId = sent.messageId; state.chatId = sent.chatId; }
  catch (e) { log("start: running card failed", e.message); return; }
  writeJson(sp, state);
  let ticks = 0, lastSig = "", lastPatch = 0;
  while (Date.now() - state.startedAt < MAX_MIN * 60_000) {
    await sleep(INTERVAL_SEC * 1000);
    if (fs.existsSync(xp)) { log("loop: stop flag, exit"); return; }
    ticks++;
    if (!state.transcript) { state.transcript = findTranscript(content, state.startedAt); if (state.transcript) writeJson(sp, state); }
    if (!state.transcript && ticks * INTERVAL_SEC > 90) { log("loop: no transcript after 90s, finalize as done"); await finalize(sessionKey, "done"); return; }
    const prog = readProgress(state);
    if (prog.turnEndedAt && Date.now() - prog.turnEndedAt > 15_000 && Date.now() - prog.lastEventAt > 15_000) {
      log("loop: reply finished and idle, self-finalize"); await finalize(sessionKey, "done"); return;
    }
    const c = runningCard(state, prog);
    const sig = JSON.stringify(c.elements);
    const now = Date.now();
    if (sig === lastSig && now - lastPatch < HEARTBEAT_SEC * 1000) continue;
    try {
      const changed = sig !== lastSig;
      await patchCard(state.runningMessageId, c); lastSig = sig; lastPatch = now;
      if (changed || ticks % 12 === 0) log(`tick ${ticks}: tools=${prog.toolCount} ctx=${kfmt(prog.ctxTokens)} last=${prog.lastTool.slice(0, 40)}`);
    } catch (e) { log(`tick ${ticks}: patch failed`, e.message); if (/not found|2300|2301|2340|withdrawn/i.test(e.message)) await recreateRunning(state, sessionKey, userId, c); }
  }
  log("loop: max duration reached, finalize"); await finalize(sessionKey, "done");
}

async function finalize(sessionKey, why) {
  const sp = statePath(sessionKey), xp = stopPath(sessionKey);
  fs.writeFileSync(xp, String(Date.now()));
  const state = readJson(sp); if (!state) { log(`finalize ${why}: no state`); return; }
  if (state.done) return;
  // Short no-tool turns may only be flushed to disk when the turn/session ends: retry briefly.
  if (!state.transcript && state.content) {
    for (let i = 0; i < 6 && !state.transcript; i++) { state.transcript = findTranscript(state.content, state.startedAt); if (!state.transcript) await sleep(1000); }
    if (state.transcript) log(`finalize ${why}: transcript found on retry`);
  }
  const prog = readProgress(state); Object.assign(prog, Object.fromEntries(Object.entries(readJson(statusPath(sessionKey))?.last?.env || {}).filter(([, v]) => v)));
  // The work directory is authoritative from cc-connect: the session was spawned in the /dir override.
  const ov = dirOverride(); if (ov) prog.cwd = ov;
  const st = readJson(statusPath(sessionKey)) || {};
  const runningId = state.runningMessageId || st.messageId; if (!runningId) { log(`finalize ${why}: no running card`); return; }
  const last = { content: state.content, elapsedMs: Date.now() - state.startedAt, toolCount: prog.toolCount, finishedAt: Date.now(), why, env: envOf(prog) };
  try {
    // 1) the running card (sent below the user's message) becomes a one-line history entry
    try { await patchCard(runningId, historyCard(state, prog, why)); } catch (e) { log(`finalize ${why}: history patch failed`, e.message); }
    // 2) a fresh full status card goes to the bottom of the chat (after the answer)
    const sent = await sendCardGetChat(state.userId, idleCard(last, why));
    st.messageId = sent.messageId; st.chatId = sent.chatId; writeJson(statusPath(sessionKey), st);
    state.done = true; writeJson(sp, state); saveLast(sessionKey, state, prog, why); log(`finalize ${why}: ok tools=${prog.toolCount} ctx=${kfmt(prog.ctxTokens)} bottom=${sent.messageId}`);
  } catch (e) { log(`finalize ${why}: failed`, e.message); }
}
async function refresh(sessionKey) {
  const st = readJson(statusPath(sessionKey));
  if (!st?.messageId) { log("refresh: no status card yet"); return; }
  const last = st.last; const prog = { ...newProgress(), ...(last?.env || {}) };
  try { await patchCard(st.messageId, last ? idleCard(last, last.why || "done") : runningCard({ startedAt: Date.now() - 1, content: "" }, { ...prog, cwd: DEFAULT_WORK_DIR })); log("refresh: ok"); }
  catch (e) { log("refresh: patch failed", e.message); }
}

const [cmd, why] = process.argv.slice(2);
const sessionKey = process.env.CC_HOOK_SESSION_KEY || process.env.CC_HOOK_USER_ID;
// `start` stays alive in its tick loop; the one-shot commands exit explicitly so a hook runner
// waiting on them (and an inherited open stdin) can never keep the process around.
if (cmd === "start") start().catch((e) => { log("start: crashed", e.message); process.exit(1); }).finally(() => process.exit(0));
else if (cmd === "stop") finalize(sessionKey, why || "done").catch((e) => log("stop: crashed", e.message)).finally(() => process.exit(0));
else if (cmd === "refresh") refresh(process.argv[3] || sessionKey).catch((e) => log("refresh: crashed", e.message)).finally(() => process.exit(0));
else process.exit(0);
